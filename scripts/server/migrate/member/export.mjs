// 把多人服务器上的一个成员导出成一个包。在原来的服务器上跑，只读，源数据一个字节都不动：
//   node scripts/server/migrate/member/export.mjs --user <账号ID或用户名> --out <目录> --target <新服务器的目标说明.json>
//        [--check 只看不打包] [--live 打包期间有改动也接受] [--data-root …] [--users-root …] [--system-dir …] [--codex-home …]
// 目标说明由新服务器生成（import.mjs target）：对话里的路径要按那边的目录改写，而原路径的大小写只有这边的磁盘说得清，所以在这边改。
// 包里是对话与文件原文，按敏感材料保管，导入确认后删掉。不带任何凭据：密码、登录会话、模型 Key、设备登记都不进包。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { closeSync, createWriteStream, existsSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { finished } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import { createGzip, zstdDecompressSync } from 'node:zlib';
import { server } from './layouts.mjs';
import { member, places, readJson, roots, there } from './locate.mjs';
import { problem } from './pack.mjs';
import { fitName, mapper } from './paths.mjs';
import { plan } from './rules.mjs';
import { report } from './report.mjs';
import { archiveEnd, entryHead, entryTail } from './tar.mjs';

const FORMAT = 1;
const CHUNK = 1024 * 1024, WHOLE = 16 * 1024 * 1024;
const sha = (s, n = 64) => createHash('sha256').update(s).digest('hex').slice(0, n);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// .bridge 里由程序自己写的那些位置。成员的工作文件夹里有链接很平常，这些位置上有链接就少了一整类数据
const OURS = /^[^./][^/]*$|^(claude|dimensio)\/[^/]+$|^claude\/projects\/[^/]+$|^(dimensio\/sessions|media|codex-history|agy)\//;
// 记忆目录有人会特意链接到别处，官方也允许：不跟，算没搬全，在清单里提醒
const SHARED = /^(claude\/projects|dimensio\/(memory|project-memory)|project-memory)\//;
const refuse = file => { throw new Error(file + ' 是链接。请确认它指向的确实是该成员的数据，把内容移回原处后再导出'); };
// 链接一律不跟：成员目录里要是有指到外面的，会把别人的东西带走。记下来写进报告
function walker(M, links, unreadable) {
  const sizes = new Map(), done = new Map(), bare = [];
  function* go(dir, base, skip) {
    let list; try { list = readdirSync(dir, { withFileTypes: true }).sort((a, b) => cmp(a.name, b.name)); } catch (e) { if (e.code !== 'ENOENT') unreadable.push({ file: dir, why: e.code }); return; }
    if (!list.some(e => e.isFile() || e.isDirectory())) bare.push(dir);
    for (const e of list) {
      const file = path.join(dir, e.name), rel = base + e.name;
      if (skip.includes(rel)) continue;
      if (e.isSymbolicLink()) { const at = path.relative(path.join(M, '.bridge'), file).replace(/\\/g, '/'); if (OURS.test(at)) refuse(file); if (SHARED.test(at)) unreadable.push({ file, why: '是链接，没有跟过去' }); else links.push(file); } else if (e.isDirectory()) yield* go(file, rel + '/', skip); else if (e.isFile()) yield { rel, file }; else unreadable.push({ file, why: '不是普通文件' });
    }
  }
  // 起点自己、以及它到成员目录之间的每一级也不能是链接。悄悄跳过会少一整类数据，跟过去可能是别人的，所以停下来让人看
  function solid(dir) {
    for (let d = dir; d.length > M.length && d.startsWith(M + path.sep); d = path.dirname(d)) { let s; try { s = lstatSync(d); } catch { continue; } if (s.isSymbolicLink()) refuse(d); }
  }
  const walk = (dir, skip = []) => { const key = dir + '|' + skip; if (!done.has(key)) { solid(dir); done.set(key, [...go(dir, '', skip)]); } return done.get(key); };
  /** dir 里面（含它自己）没有东西的文件夹，walk 过才有 */
  walk.bare = dir => bare.filter(d => d === dir || d.startsWith(dir + path.sep)).map(d => path.relative(dir, d).split(path.sep).join('/')).filter(Boolean);
  walk.size = file => { if (!sizes.has(file)) { try { sizes.set(file, statSync(file).size); } catch { sizes.set(file, 0); } } return sizes.get(file); };
  return walk;
}

/** 正好读这么多。读的时候文件变长了只取开头这一段，变短了就是对不上 */
function* raw(file, size) {
  const fd = typeof file === 'number' ? file : openSync(file, 'r');
  try { for (let at = 0; at < size;) { const b = Buffer.allocUnsafe(Math.min(CHUNK, size - at)), n = readSync(fd, b, 0, b.length, at); if (!n) throw Object.assign(new Error('读取期间文件变短了：' + (file === fd ? '' : file)), { code: 'SHRUNK' }); at += n; yield n === b.length ? b : b.subarray(0, n); } } finally { closeSync(fd); }
}
const whole = (file, size) => Buffer.concat([...raw(file, size)]);
function* lines(chunks) {
  let rest = [];
  for (const b of chunks) {
    let from = 0;
    for (let i; (i = b.indexOf(10, from)) >= 0; from = i + 1) { rest.push(b.subarray(from, i)); yield [Buffer.concat(rest), true]; rest = []; }
    if (from < b.length) rest.push(b.subarray(from));
  }
  const tail = Buffer.concat(rest); if (tail.length) yield [tail, false];
}
const NL = Buffer.from('\n');
/** 没改的行写回原来的字节：不是 UTF-8 的内容转成字符串再转回来就坏了 */
function* edited(it, chunks, m) {
  let out = [], held = 0;
  for (const [line, nl] of lines(chunks)) {
    const s = line.toString('utf8'), n = it.lines(s, m); if (n === null) continue;
    const b = n === s || !isUtf8(line) ? line : Buffer.from(n + (s.endsWith('\r') && !n.endsWith('\r') ? '\r' : '')); out.push(b); held += b.length; if (nl) { out.push(NL); held++; }
    if (held > CHUNK) { yield Buffer.concat(out); out = []; held = 0; }
  }
  if (held) yield Buffer.concat(out);
}
const ready = b => ({ size: b.length, sha256: sha(b), chunks: () => [b] });
/** 要写进包里的样子：{ size, sha256, chunks }。改写过的大文件先算一遍大小再写一遍，不在磁盘上留中间文件 */
function render(it, size, m) {
  if (it.data) return ready(it.data);
  if (size > WHOLE && !it.edit && !it.unzip) {
    if (!it.lines) { const fd = openSync(it.from, 'r'); return { size, sha256: null, chunks: () => raw(fd, size) }; }   // 先打开再写头，打不开的还来得及跳过；不先读一遍，边写边算
    const h = createHash('sha256'); let n = 0; for (const b of edited(it, raw(it.from, size), m)) { h.update(b); n += b.length; }
    return { size: n, sha256: h.digest('hex'), chunks: () => edited(it, raw(it.from, size), m) };
  }
  let body = whole(it.from, size);
  if (it.unzip) try { body = zstdDecompressSync(body); } catch { it.broken = true; it.to += '.zst'; return ready(body); }   // 压缩包坏了就原样带走，名字也留着 .zst，不冒充能读的
  if (it.lines) return ready(Buffer.concat([...edited(it, [body], m)]));
  if (it.edit) try { const text = UTF8.decode(body), n = it.edit(text, m); return ready(n === text ? body : Buffer.from(n)); } catch {
    // 只换路径的，读不懂就原样带走；负责去掉凭据、停用任务的，做不成就不能带
    if (it.strict) throw Object.assign(new Error('读不懂'), { code: '内容读不懂，无法去掉其中的凭据或停用任务' }); it.broken = true; }
  return ready(body);
}
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
// 按目标位置认出它在数量表里算哪一项。没放进去的要从那一项里扣掉，否则一个坏文件就让整个成员永远导不进去
const COUNTED = [['Claude 对话', /^home\/\.claude\/projects\/[^/]+\/[0-9a-f-]{36}\.jsonl$/i], ['dimensio 对话', /^dimensio\/sessions\/[A-Za-z0-9-]{1,64}\.json$/], ['Codex 对话', /^codex-history\/[0-9a-f-]{8,}\.json$/i], ['Codex 可续聊的对话', /^home\/\.codex\/sessions\/.*\/rollout-[^/]+\.jsonl(\.zst)?$/], ['作品', /^media\/[^/]+\.json$/]];
const LISTS = { 'routines.json': '定时任务', 'extensions/registry.json': '自建技能', 'claude-projects.json': 'Claude 工作文件夹', 'agy/sessions-meta.json': 'Antigravity 对话' };

/** 源头这边数一遍，和搬过去数出来的逐项对。数的是原件，不看打包清单 */
function countSource(P, facts) {
  const list = (dir, re) => { try { return readdirSync(dir).filter(n => re.test(n)).length; } catch { return 0; } }, json = (file, fn, d = 0) => { try { return fn(readJson(file)); } catch { return d; } };
  let claude = 0; try { for (const d of readdirSync(path.join(P.B, 'claude/projects'))) claude += list(path.join(P.B, 'claude/projects', d), /^[0-9a-f-]{36}\.jsonl$/i); } catch {}
  const agents = path.join(P.B, 'dimensio');
  return {
    'Claude 对话': claude, 'dimensio 对话': list(path.join(agents, 'sessions'), /^[A-Za-z0-9-]{1,64}\.json$/), 'Codex 对话': list(path.join(P.B, 'codex-history'), /^[0-9a-f-]{8,}\.json$/i),
    'Codex 可续聊的对话': list(path.join(P.B, 'codex-history'), /^[0-9a-f-]{8,}\.json$/i) - facts.codexLost.length,
    'Antigravity 对话': json(path.join(P.B, 'agy/sessions-meta.json'), v => Object.keys(v.sessions || {}).length), 'Claude 工作文件夹': json(path.join(P.B, 'claude-projects.json'), v => v.projects?.length || 0),
    '作品': list(path.join(P.B, 'media'), /\.json$/), '定时任务': json(path.join(P.B, 'routines.json'), v => (Array.isArray(v) ? v.length : 0)), '自建技能': json(path.join(P.skills, 'registry.json'), v => v.items?.filter(x => x?.type === 'skill').length || 0),
  };
}

export async function exportMember({ user, out, target, check = false, live = false, log = () => {}, win = process.platform === 'win32', ...where }) {
  const R = roots(where), who = member(R, user), P = places(R, who.id), to = target.place ? target : server(target, who.id), pairs = to.pairs(P);
  if (!existsSync(P.M)) throw new Error('成员目录不存在：' + P.M);
  const links = [], unreadable = [], walk = walker(P.M, links, unreadable), renames = new Map();
  const draw = m => { const p = plan(P, m, walk, { win, to }); const fit = to => to.split('/').map(n => { const s = fitName(n, sha(n)); if (s !== n) renames.set(n, s); return s; }).join('/'); for (const it of p.items) it.to = fit(it.to); p.folders = p.folders.map(fit); return p; };
  // 名字到 Linux 上放不下的要改短，对话里提到它的地方、按路径算出来的目录名都得跟着，所以先走一遍找出这些名字，再正式定去处
  let m = mapper(pairs, { win }), planned = draw(m);
  if (renames.size) { m = mapper(pairs, { win, renames: [...renames] }); planned = draw(m); }
  const { items, drops, notes, facts, folders } = planned;
  // 头像、额度、管理员可见性存在全体共用的文件里，只取他这一条
  const mineIn = (file, pick) => { if (!there(file)) return null; let v; try { v = readJson(file); } catch (e) { throw problem('UNREADABLE', file + ' 读取失败（' + (e.code || '内容损坏') + '），请先修好再导出'); } return pick(v) || null; };
  const profile = mineIn(P.profiles, v => v['u:' + who.id]), consents = mineIn(path.join(R.system, 'admin-access.json'), v => v.consents?.[who.id]);
  if (profile && !to.shared) items.push({ from: '', to: 'users/_system/profiles.json', at: '', kind: '个人设置与列表', data: Buffer.from(JSON.stringify({ admin: profile })) });
  const account = { profile, quota: who.quota, consents, codex: facts.codexOwned };

  const seen = new Map(), clash = [];
  for (const it of items) { const had = seen.get(it.to); if (had) clash.push([had.from, it.from, it.to]); else seen.set(it.to, it); }
  if (clash.length) throw new Error('有 ' + clash.length + ' 处两个文件要放到同一个位置，已中止。例如 ' + clash[0].join(' / '));
  const lost = [], skip = (it, why) => { it.gone = true; lost.push({ to: it.to, at: it.at, why }); }, stats = new Map(); let bytes = 0;
  for (const it of items) if (it.from) try { const s = statSync(it.from); stats.set(it.from, { size: s.size, mtimeMs: s.mtimeMs, exec: !win && !!(s.mode & 0o100) }); bytes += s.size; } catch (e) { skip(it, e.code); }

  const source = sha('bridge-member/' + R.data.toLowerCase() + '/' + os.hostname().toLowerCase() + '/' + who.id, 32), counts = countSource(P, facts);
  const pack = { format: FORMAT, source, account: { id: who.id, name: who.name, tier: who.tier, agents: who.agents }, target: to.target, exportedAt: Date.now(), files: items.filter(i => !i.gone).length, bytes, counts };
  // 共用目录里别人的链接、读不了的文件和这个成员无关，也不该写进交给他的清单
  const own = [P.M, P.skills, P.claudeApi, P.studio, P.agy], mine = f => own.some(d => f === d || f.startsWith(d + path.sep));
  const blind = unreadable.filter(u => !mine(u.file) && /^E[A-Z]+$/.test(u.why)); for (const u of blind) log('读不了（各成员共用的目录）：' + u.file + '（' + u.why + '）');
  // 里面有没有他的，看不出来。不能写成「找不到正文」就算了：换一个读得了的账号，或修好磁盘，本来是搬得走的
  if (blind.length) lost.push({ to: '各成员共用的目录有 ' + blind.length + ' 处读不了，其中可能有该成员的 Codex 会话或插件设置', at: '', why: [...new Set(blind.map(u => u.why))].join('、') });
  const shut = [...new Map(unreadable.filter(u => mine(u.file)).map(u => [u.file, u])).values()];   // 同一处可能走到两遍
  for (const u of shut) lost.push({ to: u.file, at: '', why: u.why });   // 整个目录列不出来时，两边数出来的数会一起变少，只有这里看得见
  const info = { pack, lost, account, shared: to.shared, items, drops, notes, facts: { ...facts, outside: [...facts.outside].slice(0, 200) }, links: links.filter(mine), unreadable: shut, renames: [...renames], broken: [], changed: [], disabled: who.disabled };
  if (check) return { info, text: report(info) };

  const dir = path.resolve(out), name = 'bridge-member-' + who.id + '-' + new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '') + '.tar.gz', packed = path.join(dir, name), part = packed + '.part';
  // 放进成员目录里会把自己也打进去，放进程序目录可能被当成网页发出去
  for (const bad of [R.users, path.join(import.meta.dirname, '../../../..')]) if (!path.relative(path.resolve(bad), dir).startsWith('..') && !path.isAbsolute(path.relative(path.resolve(bad), dir))) throw new Error('导出目录不能放在 ' + bad + ' 里面');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (existsSync(packed)) throw new Error(packed + ' 已存在');
  writeFileSync(part, '', { flag: 'wx', mode: 0o600 });
  if (process.platform === 'win32') try { execFileSync('icacls', [part, '/inheritance:r', '/grant:r', os.userInfo().username + ':F'], { stdio: 'ignore', windowsHide: true }); } catch { log('未能收紧导出文件的访问权限，请自行确认'); }
  const gz = createGzip({ level: 5 }), file = createWriteStream(part, { flags: 'r+' }), done = finished(gz.pipe(file)); done.catch(() => {});
  const put = b => (gz.write(b) ? null : Promise.race([new Promise(r => gz.once('drain', r)), done]));
  const manifest = [], sizes = new Map();
  const add = async (name, r, extra) => {
    await put(entryHead({ name, size: r.size, mtime: extra.mtimeMs, ...(extra.exec ? { mode: 0o755 } : {}) }));
    let h = r.sha256 ? null : createHash('sha256');
    let n = 0; for (const b of r.chunks()) { h?.update(b); n += b.length; await put(b); }
    if (n !== r.size) throw new Error(name + ' 在打包期间被改写，请稍后重新导出');   // 头里已经写了大小，对不上后面的全部错位
    await put(entryTail(r.size));
    return r.sha256 || h.digest('hex');
  };
  try {
    const head = Buffer.from(JSON.stringify(pack)); await add('move-in/package.json', { size: head.length, sha256: sha(head), chunks: () => [head] }, { mtimeMs: Date.now() });
    items.sort((a, b) => !!a.activity - !!b.activity);
    let n = 0, sum = 0, told = Date.now();
    for (const it of items) {
      if (it.gone) continue;
      let st = stats.get(it.from) || { size: 0, mtimeMs: Date.now() };
      if (it.activity) it.edit = (t => { const v = JSON.parse(t); v.sizes = Object.fromEntries(Object.entries(v.sizes || {}).filter(([id, s]) => sizes.get(id)?.[0] === s).map(([id]) => [id, sizes.get(id)[1]])); return JSON.stringify(v); });
      let r = null;
      for (let tries = 0; !r && !it.gone; tries++) try { r = render(it, st.size, m); } catch (e) {
        if (e.code !== 'SHRUNK') { if (!e.code) throw e; skip(it, e.code); } else if (!live || tries > 4) throw new Error(it.from + ' 正在被改写，未能完整读取');
        else st = { ...st, size: statSync(it.from).size };
      }
      if (!r) continue;
      const sha256 = await add(it.to, r, st);
      if (it.broken) info.broken.push(it.to);
      if (it.lines && it.kind === 'Claude 对话') sizes.set(path.basename(it.from, '.jsonl'), [st.size, r.size]);
      manifest.push([it.to, r.size, sha256, it.kind, !!(it.edit || it.lines) && (r.size !== st.size || undefined)]);
      n++; sum += st.size;
      if (Date.now() - told > 3000) { told = Date.now(); log(`已打包 ${n} / ${pack.files} 个文件，${Math.round(sum / Math.max(1, bytes) * 100)}%`); }
    }
    // 打完再看一眼：打包期间被改过的，包里可能是半新半旧
    for (const [f, s] of stats) try { const now = statSync(f); if (now.size !== s.size || now.mtimeMs !== s.mtimeMs) info.changed.push(f); } catch { info.changed.push(f); }
    if (info.changed.length && !live) throw new Error('打包期间有 ' + info.changed.length + ' 个文件被改动，例如 ' + info.changed[0] + '。请先停用该账号、等任务结束后重新导出');
    info.manifest = manifest;
    // 到了那边应该数得出这么多。没放进来的逐个列在 lost 里
    const expect = { ...counts }; for (const { at } of [...lost, ...items.filter(i => i.broken && i.unzip)]) { const k = COUNTED.find(([, re]) => re.test(at))?.[0]; if (k) expect[k]--; else if (LISTS[at]) expect[LISTS[at]] = 0; }
    const text = report(info), json = { expect, lost, secretive: facts.secretive, drops: tally(drops), links: info.links.length, unreadable: info.unreadable, renames: info.renames, broken: info.broken, changed: info.changed, codexLost: facts.codexLost, folders, outside: info.facts.outside, hooks: facts.hooks, routinesOn: facts.routinesOn };
    for (const [name, body] of [['move-in/report.md', text], ...(to.shared ? [['move-in/account.json', JSON.stringify(account)]] : []), ['move-in/report.json', JSON.stringify(json)], ['move-in/manifest.jsonl', manifest.map(r => JSON.stringify(r) + '\n').join('')]]) { const b = Buffer.from(body); await add(name, { size: b.length, sha256: sha(b), chunks: () => [b] }, { mtimeMs: Date.now() }); }
    await put(archiveEnd()); gz.end(); await done;
    renameSync(part, packed);
    writeFileSync(packed.replace(/\.tar\.gz$/, '.md'), text, { flag: 'wx', mode: 0o600 });
    return { info, text, target: packed, bytes: statSync(packed).size };
  } catch (e) { gz.destroy(); file.destroy(); await new Promise(r => (file.closed ? r() : file.once('close', r))); try { unlinkSync(part); } catch {} throw e; }
}
const tally = drops => Object.entries(Object.groupBy(drops, d => d.why)).map(([why, l]) => ({ why, files: l.length }));


/** 命令行。target：目标已经定死的，由调用方给 */
export async function cli(target) {
  const { values: v } = parseArgs({ options: { user: { type: 'string' }, target: { type: 'string' }, out: { type: 'string' }, check: { type: 'boolean' }, live: { type: 'boolean' }, 'data-root': { type: 'string' }, 'users-root': { type: 'string' }, 'system-dir': { type: 'string' }, 'codex-home': { type: 'string' } } });
  if (!v.user || !(v.out || v.check) || !(v.target || target)) { console.error('用法：node scripts/server/migrate/member/export.mjs --user <账号ID或用户名> --out <目录> --target <目标说明.json> [--check 只看不打包] [--live 打包期间有改动也接受]\n目标说明在新服务器上用 import.mjs target 生成'); process.exit(2); }
  try {
    const r = await exportMember({ user: v.user, target: target || readJson(v.target), out: v.out, check: v.check, live: v.live, dataRoot: v['data-root'], usersRoot: v['users-root'], systemDir: v['system-dir'], codexHome: v['codex-home'], log: s => console.error(s) });
    console.log(r.text);
    if (r.info.lost.length) { console.error('注意：有 ' + r.info.lost.length + ' 个文件没能放进包，清单里逐个列出了。'); process.exitCode = 3; }
    if (r.info.disabled === false) console.error('提示：该账号仍可登录。正式迁移前请先停用，避免打包期间有新的改动。');
    if (r.target) console.log('\n导出包：' + r.target + '（' + (r.bytes / 2 ** 20).toFixed(1) + ' MB）\n包内是对话与文件原文，请按敏感材料保管，导入确认后删除。');
  } catch (e) { console.error('导出未完成：' + e.message); process.exit(1); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) await cli();
