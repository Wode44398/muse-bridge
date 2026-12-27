#!/usr/bin/env node
// 旧设置文件的指纹：设置页搬到 web/src/settings/ 期间，旧文件还有人在改。这里记着每个旧文件从哪个提交起清点、
// 内容搬到了哪一页；已经搬走的又被改了，就判失败并说清该把同样的改动写到哪。
//
//   node web/scripts/settings-parity.mjs                        检查已搬走的旧文件有没有又被改，新加的旧文件登记了没有（check.mjs 的「设置清单」一项）
//        [--staged | --at <提交>] [文件…]                       看暂存区 / 某个提交里的内容，缺省看工作区；给了文件只看这些。这两种只看搬走的
//        --changed [文件…]                                      只有这些文件的问题算失败，别的文件只提醒：主目录里常有别的会话没提交的改动
//   node web/scripts/settings-parity.mjs diff <批次> [--stat]   这批的旧文件从清点到现在改了什么，开工前先补进对照表
//   node web/scripts/settings-parity.mjs take <旧文件…> --page <页> [--what <搬走的是哪几段>]
//   node web/scripts/settings-parity.mjs accept <旧文件…> [--page <页>]   同样的改动已经写进新页了，记下现在的内容
//        --staged                                               记暂存区里那一份，记录也直接写进暂存区：主目录是几条会话共用的，
//                                                               同一个旧文件、同一份记录里常混着别人没提交的改动，不能一起带上
//   node web/scripts/settings-parity.mjs rebase <旧文件…> --to <提交>     自己人改的（拆分、加入口），把清点的起点挪过来
//   node web/scripts/settings-parity.mjs add <旧文件…> --to <清单名> --batch <批次> [--from <提交>]   登记漏掉的、新加的旧文件
//   node web/scripts/settings-parity.mjs mv <旧路径> <新路径>              旧文件改名了，记录跟过去
//   node web/scripts/settings-parity.mjs drop <旧文件…> [--page <页>]      旧文件删掉了：这一页已经处理好；不写页就是整条记录不要了
//   node web/scripts/settings-parity.mjs hook                              提交钩子用：只看这次暂存的文件，文件和记录都读暂存区
//
// 摘要用 git 的 blob id：本机 core.autocrlf=true，同一个文件在工作区和 git 里换行不同，自己对内容算会对不上。
// 记录按清单分文件（web/src/settings/parity/<清单名>.json，shell 是外壳自己的），谁的清单谁改。
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIR = 'web/src/settings/parity';
/** 对照表清点时的提交 */
const START = '558f7c71';
/** 旧设置页的目录：里面的源码都要登记。散在别处的共用面板逐个登记，不在这里认 */
const OLD_DIRS = ['web/src/components/settings', 'web/src/components/admin', 'web/src/desktop/settings', 'web/src/lib/settings'];

export class UsageError extends Error {}

const git = (root, args, input) => execFileSync('git', ['--no-optional-locks', '-c', 'core.quotepath=false', ...args], { cwd: root, input, encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });

/** 几条线都在改记录，合并、拣选时它自己也会冲突：说清是哪一份，别抛一段解析错误 @param {string} file @param {() => string} read */
function parseRecord(file, read) {
  try { return JSON.parse(read()); }
  catch { throw new UsageError(`${file} 读不出来，多半是有冲突还没解决：冲突的那几行取任意一边，git add 它，再运行一次刚才的命令`); }
}

/** 全部记录：{ 清单名: { 旧文件: { from, batch: [], what?, taken?: { 页: { blob, what? } } } } }。缺省读工作区，也能读暂存区或某个提交里的 */
export function load(root = ROOT, { staged = false, at = '' } = {}) {
  const dir = path.join(root, DIR);
  const out = {};
  if (staged || at) {
    const list = git(root, at ? ['ls-tree', '--name-only', at, '--', DIR + '/'] : ['ls-files', '--', DIR]).split('\n').filter((f) => f.endsWith('.json'));
    for (const f of list) out[path.posix.basename(f, '.json')] = parseRecord(f, () => git(root, ['show', `${at}:${f}`]));
    return out;
  }
  for (const f of existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.json')).sort() : []) out[f.slice(0, -5)] = parseRecord(`${DIR}/${f}`, () => readFileSync(path.join(dir, f), 'utf8'));
  return out;
}
/** 一个旧文件一行，几条线同时登记时合并不打架 */
function print(files) {
  const lines = Object.keys(files).sort().map((f) => `  ${JSON.stringify(f)}: ${JSON.stringify(files[f])}`);
  return lines.length ? `{\n${lines.join(',\n')}\n}\n` : '{}\n';
}
export function save(root, name, files) { writeFileSync(path.join(root, DIR, `${name}.json`), print(files)); }
/** 直接写进暂存区，工作区那份不动 */
function saveStaged(root, name, files) {
  const id = git(root, ['hash-object', '-w', '--stdin'], print(files)).trim();
  git(root, ['update-index', '--add', '--cacheinfo', `100644,${id},${DIR}/${name}.json`]);
}

/** 这些文件此刻的 blob id。没有的不在结果里 */
export function blobs(root, files, { staged = false, at = '' } = {}) {
  const out = new Map();
  if (!files.length) return out;
  if (at) {
    for (const l of git(root, ['ls-tree', '-r', at, '--', ...files]).split('\n')) { const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(l); if (m) out.set(m[2], m[1]); }
  } else if (staged) {
    for (const l of git(root, ['ls-files', '-s', '--', ...files]).split('\n')) { const m = /^\d+ ([0-9a-f]+) 0\t(.+)$/.exec(l); if (m) out.set(m[2], m[1]); }
  } else {
    const have = files.filter((f) => existsSync(path.join(root, f)));
    if (!have.length) return out;
    // 没改动的直接取暂存区的：仓库里本来就存成 CRLF 的文件，hash-object 会先换行再算，和 git 里那份对不上
    const indexed = blobs(root, have, { staged: true });
    const dirty = new Set(git(root, ['diff', '--name-only', '--no-renames', '--no-ext-diff', '--no-relative', '--', ...have]).split('\n'));
    for (const f of have) if (indexed.has(f) && !dirty.has(f)) out.set(f, indexed.get(f));
    const rest = have.filter((f) => !out.has(f));
    if (rest.length) git(root, ['hash-object', '--stdin-paths'], rest.join('\n') + '\n').trim().split('\n').forEach((id, i) => out.set(rest[i], id));
  }
  return out;
}

/** 已搬走又被改了的：[{ file, name, page, what, blob }] */
export function stale(root, all, { only = null, ...where } = {}) {
  const took = Object.entries(all).flatMap(([name, files]) => Object.entries(files).flatMap(([file, r]) => Object.entries(r.taken || {}).map(([page, x]) => ({ file, name, page, ...x }))))
    .filter((x) => !only || only.includes(x.file));
  const now = blobs(root, [...new Set(took.map((x) => x.file))], where);
  return took.filter((x) => now.get(x.file) !== x.blob).map((x) => ({ ...x, gone: !now.has(x.file) }));
}

/** 某个提交里，搬走的旧文件有没有和同一个提交里的记录对不上的，各是哪次提交改的。登记发版时提醒用 */
export function driftAt(root, at) {
  return stale(root, load(root, { at }), { at }).map((x) => ({ ...x, by: git(root, ['log', '-1', '--format=%h %s', at, '--', x.file]).trim() }));
}

/**
 * 这次提交改到的文件，别人带来的不算：并冲突后的那次提交只算和两边都不一样的；拣选冲突后的那次，被拣的提交自己改过的都不算
 *（两边隔得远，自动合出来的那份和哪边都不一样，按并的办法会把没碰过的也算进来）。漏下的由 check.mjs 和登记发版时提醒
 */
export function stagedFiles(root) {
  const names = (...args) => git(root, [...args, '--name-only', '--no-renames']).split('\n').filter(Boolean);
  const head = (ref) => { try { return git(root, ['rev-parse', '--verify', '--quiet', ref]).trim(); } catch { return ''; } };
  const mine = names('diff', '--cached');
  const merging = head('MERGE_HEAD'), picking = head('CHERRY_PICK_HEAD');
  if (merging) { const other = new Set(names('diff', '--cached', merging)); return mine.filter((f) => other.has(f)); }
  if (picking) { const theirs = new Set(names('diff-tree', '-r', '--no-commit-id', '--root', '-m', '--first-parent', picking)); return mine.filter((f) => !theirs.has(f)); }
  return mine;
}

/** staged：提交钩子拦下来的，提示里的命令只记暂存的那一份 */
export function explain(list, { staged = false } = {}) {
  const byFile = new Map();
  for (const x of list) byFile.set(x.file, [...(byFile.get(x.file) || []), x]);
  return [...byFile].map(([file, xs]) => xs[0].gone ? `${file} 的内容已经搬到新设置页，这个文件却没有了：\n`
    + `  改了名：node web/scripts/settings-parity.mjs mv ${file} <新路径>\n`
    + xs.map((x) => `  删掉了：${x.page}${x.what ? `（${x.what}）` : ''} 里对应的内容该去掉就去掉，再运行\n    node web/scripts/settings-parity.mjs drop ${file} --page ${x.page}`).join('\n')
    : `${file} 的内容已经搬到新设置页，它又被改了：\n` + xs.map((x) => `  ${x.page}${x.what ? `（${x.what}）` : ''}：把同样的改动写进 web/src/settings/ 里这一页，再运行\n    node web/scripts/settings-parity.mjs accept ${file} --page ${x.page}${staged ? ' --staged' : ''}`).join('\n')).join('\n');
}

/** 旧设置目录里还没登记的源码 */
export function unregistered(root, all) {
  const known = new Set(Object.values(all).flatMap((files) => Object.keys(files)));
  return git(root, ['ls-files', '-co', '--exclude-standard', '--', ...OLD_DIRS]).split('\n')
    .filter((f) => /\.(js|svelte)$/.test(f) && !/\.test\.js$/.test(f) && !known.has(f) && existsSync(path.join(root, f)));
}
const explainNew = (f) => `${f} 是旧设置目录里的新文件，还没登记归哪份清单、哪一批（新功能尽量直接写进 web/src/settings/）：\n`
  + `  node web/scripts/settings-parity.mjs add ${f} --to <清单名> --batch <批次>\n  由登记过的文件改名来的：node web/scripts/settings-parity.mjs mv <旧路径> ${f}`;

// B2 分两次合入，旧文件记在一起：B2a、B2b 都认
const batchOf = (s) => String(s || '').toUpperCase().replace(/^(B\d+)[A-Z]$/, '$1');
/** 一批的旧文件：[{ file, from, what }]，同一个文件在几份记录里的只列一次 */
export function ofBatch(all, batch) {
  const out = new Map();
  for (const files of Object.values(all)) for (const [file, r] of Object.entries(files)) if (r.batch.includes(batchOf(batch)) && !out.has(file)) out.set(file, { file, from: r.from, what: r.what || '', ...(r.was ? { was: r.was } : {}) });
  return [...out.values()].sort((a, b) => a.file.localeCompare(b.file));
}

const holders = (all, file) => Object.keys(all).filter((n) => all[n][file]);
const mustKnow = (all, file) => { const h = holders(all, file); if (!h.length) throw new UsageError(`${file} 没登记过，先 add`); return h; };

/** 页在哪份清单里（take 时记到那一份）；清单加载失败要原样抛出来 */
async function manifestOf(root, page) {
  const { FILES } = await import(pathToFileURL(path.join(root, 'web/src/settings/manifest/index.js')).href);
  const hit = Object.entries(FILES).find(([, pages]) => pages.some((p) => p.id === page));
  if (!hit) throw new UsageError(`清单里没有「${page}」这一页`);
  return hit[0];
}

export function take(root, all, files, { name, page, what }) {
  const now = blobs(root, files);
  for (const f of files) {
    if (!now.has(f)) throw new UsageError(`没有 ${f}`);
    // 归别的清单登记的文件，这一页也搬走了一部分：在自己这份里另记一条，起点照抄
    const from = holders(all, f)[0];
    if (!all[name]?.[f] && !from) throw new UsageError(`${f} 没登记过，先 add`);
    (all[name] ||= {})[f] ||= { from: all[from][f].from, batch: all[from][f].batch };
    (all[name][f].taken ||= {})[page] = { blob: now.get(f), ...(what ? { what } : {}) };
  }
  save(root, name, all[name]);
}

function commitOf(root, rev) {
  try { return git(root, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]).trim().slice(0, 12); } catch { throw new UsageError(`没有「${rev}」这个提交`); }
}

/** 只确认点名的那一页；几份记录都提到它又没点名时不替人做主。staged：文件和记录都用暂存区的，工作区那份记录里同一条也跟着改 */
export function accept(root, all, files, { page = '', staged = false } = {}) {
  if (staged) all = load(root, { staged: true });
  const now = blobs(root, files, { staged });
  // 暂存的和上次提交的一样，就是没有暂存这个文件的改动：记下的会是旧内容，说一声「已记下」反而让人以为做完了
  const head = staged ? blobs(root, files, { at: 'HEAD' }) : null;
  const touched = new Set();
  for (const f of files) {
    const hits = mustKnow(all, f).flatMap((n) => Object.keys(all[n][f].taken || {}).map((p) => [n, p])).filter(([, p]) => !page || p === page);
    if (!hits.length) throw new UsageError(page ? `${f} 没有搬到「${page}」的记录` : `${f} 还没有搬走的部分`);
    if (!now.has(f)) throw new UsageError(`没有 ${f}：改了名用 mv，删掉了用 drop`);
    if (head && head.get(f) === now.get(f)) throw new UsageError(`暂存区里没有 ${f} 的改动，什么都没记。先 git add ${f}，再运行一次这条命令，然后 git commit，不带 -a，也不带文件路径`);
    if (!page && hits.length > 1) throw new UsageError(`${f} 搬到了 ${hits.map((h) => h[1]).join('、')}，每一页都要确认过，用 --page 一页一页来`);
    for (const [n, p] of hits) { all[n][f].taken[p].blob = now.get(f); touched.add(n); }
  }
  if (!staged) { for (const n of touched) save(root, n, all[n]); return; }
  const work = load(root);
  for (const n of touched) {
    saveStaged(root, n, all[n]);
    for (const f of files) for (const [p, x] of Object.entries(work[n]?.[f]?.taken || {})) if (all[n][f]?.taken?.[p]?.blob === now.get(f)) x.blob = now.get(f);
    if (work[n]) save(root, n, work[n]);
  }
}

export function rebase(root, all, files, to) {
  const id = commitOf(root, to);
  const touched = new Set();
  const there = blobs(root, files, { at: id });
  for (const f of files) {
    if (!there.has(f)) throw new UsageError(`提交 ${to} 里没有 ${f}`);
    for (const n of mustKnow(all, f)) { all[n][f].from = id; delete all[n][f].was; touched.add(n); }
  }
  for (const n of touched) save(root, n, all[n]);
}

/**
 * 清点以后才新加的文件，起点仍记清点的那个提交：它整个都不在对照表里，开工前的 diff 要从头列出来。
 * 点名了 from（已经照那个提交补进对照表了），文件就必须在那个提交里。
 */
export function add(root, all, files, { name, batch, from = '', start = START, what }) {
  if (!name || !batch) throw new UsageError('add 要写 --to <清单名> 和 --batch <批次>');
  const id = commitOf(root, from || start);
  const there = blobs(root, files, { at: id });
  for (const f of files) {
    if (from && !there.has(f)) throw new UsageError(`提交 ${from} 里没有 ${f}`);
    if (!there.has(f) && !existsSync(path.join(root, f))) throw new UsageError(`没有 ${f}`);
    const r = (all[name] ||= {})[f] ||= { from: id, batch: [] };
    r.batch = [...new Set([...r.batch, ...batch.split(',').map(batchOf)])].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    if (what) r.what = what;
  }
  save(root, name, all[name]);
}

/** 旧文件改了名：几份记录一起跟过去。was 记着起点那个提交里的名字，diff 靠它接上改名前的内容 */
export function move(root, all, was, now) {
  if (existsSync(path.join(root, was))) throw new UsageError(`${was} 还在，没有改名`);
  if (!existsSync(path.join(root, now))) throw new UsageError(`没有 ${now}`);
  const names = mustKnow(all, was);
  for (const n of names) if (all[n][now]?.taken) throw new UsageError(`${now} 在 ${n}.json 里已经有搬走的记录，两条合不到一起，手工改`);
  for (const n of names) {
    const { [was]: r, ...files } = all[n];
    // 先照提示登记过新名字的，批次并过来
    all[n] = { ...files, [now]: { ...r, batch: [...new Set([...r.batch, ...(files[now]?.batch || [])])], was: r.was || was } };
    save(root, n, all[n]);
  }
}

/** 旧文件删掉了。带页：这一页处理好了，记录留着，没开工的批次还要从 diff 里看到它没了；不带页：整条不要了 */
export function drop(root, all, files, { page = '' } = {}) {
  const touched = new Set();
  for (const f of files) {
    const names = mustKnow(all, f);
    if (existsSync(path.join(root, f))) throw new UsageError(`${f} 还在，不能当成删掉了`);
    const hits = names.filter((n) => (page ? all[n][f].taken?.[page] : all[n][f].taken));
    if (page && !hits.length) throw new UsageError(`${f} 没有搬到「${page}」的记录`);
    if (!page && hits.length) throw new UsageError(`${f} 搬到了 ${hits.flatMap((n) => Object.keys(all[n][f].taken)).join('、')}，每一页都要确认过，用 --page 一页一页来`);
  }
  for (const f of files) {
    for (const n of holders(all, f)) {
      const r = all[n][f];
      if (!page) delete all[n][f];
      else if (r.taken?.[page]) { delete r.taken[page]; if (!Object.keys(r.taken).length) delete r.taken; }
      else continue;
      touched.add(n);
    }
  }
  for (const n of touched) save(root, n, all[n]);
}

function parse(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const m = /^--(staged|stat|changed|at|to|from|page|what|batch)$/.exec(argv[i]);
    if (!m) { if (argv[i].startsWith('-')) throw new UsageError(`不认识的选项 ${argv[i]}`); o._.push(argv[i]); continue; }
    if (['staged', 'stat', 'changed'].includes(m[1])) { o[m[1]] = true; continue; }
    if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new UsageError(`${argv[i]} 后面要跟一个值`);
    o[m[1]] = argv[++i];
  }
  return o;
}

export async function main(argv, { root = ROOT, log = console.log, start = START } = {}) {
  const o = parse(argv);
  if (o._[0] === 'hook') {
    const mine = stagedFiles(root);
    const old = mine.length ? stale(root, load(root, { staged: true }), { staged: true, only: mine }) : [];
    if (!old.length) return 0;
    log(explain(old, { staged: true }));
    log(old.every((x) => x.gone) ? `记录改好后一起加进这次提交：git add ${DIR}` : `次序：先 git add 改过的旧文件（暂存好的不用再加），运行上面的命令，最后 git commit，不带 -a，也不带文件路径。
命令只记你暂存的内容，记录会直接加进暂存区；带 -a 或文件路径的提交另用一份临时的暂存区，看不到它，会一直被拦`);
    return 1;
  }
  const all = load(root);
  const cmd = ['diff', 'take', 'accept', 'rebase', 'add', 'mv', 'drop', 'check'].includes(o._[0]) ? o._.shift() : 'check';
  const rel = (f) => path.relative(root, path.resolve(root, f)).split(path.sep).join('/');
  const files = cmd === 'diff' ? [] : o._.map(rel);
  if (['take', 'accept', 'rebase', 'add', 'mv', 'drop'].includes(cmd) && !files.length) throw new UsageError(`${cmd} 后面要写旧文件`);
  if (cmd === 'check') {
    const only = files.length && !o.changed ? files : null;
    const old = stale(root, all, { only, staged: o.staged, at: o.at });
    const fresh = o.staged || o.at ? [] : unregistered(root, all).filter((f) => !only || only.includes(f));
    const mine = (f) => !o.changed || files.includes(f);
    const bad = [...(old.some((x) => mine(x.file)) ? [explain(old.filter((x) => mine(x.file)))] : []), ...fresh.filter(mine).map(explainNew)];
    const others = [...new Set([...old.map((x) => x.file), ...fresh].filter((f) => !mine(f)))];
    const n = new Set(Object.values(all).flatMap((x) => Object.keys(x).filter((f) => x[f].taken))).size;
    if (bad.length) log(bad.join('\n'));
    else if (!others.length) log(`旧设置文件：已搬走 ${n} 个，和记录一致`);
    if (others.length) log(`提醒：另有 ${others.length} 个旧设置文件和记录对不上，不是这次改的：${others.slice(0, 3).join('、')}${others.length > 3 ? ' 等' : ''}`);
    return bad.length ? 1 : 0;
  }
  if (cmd === 'diff') {
    if (!o._[0]) throw new UsageError('diff 后面要写批次，如 B3');
    const list = ofBatch(all, o._[0]);
    if (!list.length) throw new UsageError(`没有「${o._[0]}」这一批的旧文件`);
    let changed = 0;
    const tracked = blobs(root, list.map((x) => x.file), { staged: true });
    for (const { file, from, what, was } of list) {
      const isNew = !tracked.has(file) && existsSync(path.join(root, file));
      const out = isNew ? '新文件，还没加进 git，整个都要补进对照表\n' : git(root, ['diff', '-M', ...(o.stat ? ['--stat'] : []), from, '--', ...(was ? [was] : []), file]);
      if (!out.trim()) continue;
      changed++;
      log(`# ${file}${what ? `（${what}）` : ''}，从 ${from} 起\n${out}`);
    }
    log(`${batchOf(o._[0])}：${list.length} 个旧文件，清点以后改过 ${changed} 个`);
    return 0;
  }
  if (cmd === 'take') {
    if (!o.page) throw new UsageError('take 要写 --page <搬到哪一页>');
    take(root, all, files, { name: await manifestOf(root, o.page), page: o.page, what: o.what });
  } else if (cmd === 'accept') accept(root, all, files, { page: o.page, staged: o.staged });
  else if (cmd === 'rebase') { if (!o.to) throw new UsageError('rebase 要写 --to <提交>'); rebase(root, all, files, o.to); }
  else if (cmd === 'mv') { if (files.length !== 2) throw new UsageError('mv 后面写旧路径和新路径'); move(root, all, files[0], files[1]); }
  else if (cmd === 'drop') drop(root, all, files, { page: o.page });
  else add(root, all, files, { name: o.to, batch: o.batch, what: o.what, from: o.from, start });
  log(`已记下 ${cmd === 'mv' ? 1 : files.length} 个文件`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await main(process.argv.slice(2)); }
  catch (e) { if (!(e instanceof UsageError)) throw e; console.error(e.message); process.exitCode = 2; }
}
