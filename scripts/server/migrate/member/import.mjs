// 把导出的成员装进这台多用户服务器。先停掉这台上的 Bridge，用跑它的那个系统账号、带着它的环境变量执行：
//   node scripts/server/migrate/member/import.mjs target > 目标说明.json          拿去给导出用
//   node scripts/server/migrate/member/import.mjs import <包> [--tier user|full] [--agents claude,studio] [--yes]
//   node scripts/server/migrate/member/import.mjs undo <账号ID或用户名> [--yes]      撤销导入。认不清时写 id:<账号ID>
//   公共参数：[--data-root …] [--users-root …] [--system-dir …] [--codex-home …] [--owner uid:gid]
//
// 必须停着：服务端在内存里留着账号表，边跑边改会被它写回去。已在监听的一律拒绝。
// 账号 ID 保持不变（对话、技能、额度都按它归属）。ID 或用户名已被占用、数据位置已有东西，都拒绝，不合并。
// 先解到 <usersRoot>/_incoming 里核对，全部对得上才挪到位；账号最后才登记。中途失败全部挪回。
import { randomBytes } from 'node:crypto';
import { closeSync, constants, cpSync, fchmodSync, lchownSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, rmdirSync, statSync, statfsSync, symlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { AGENT_BY_ID, AGENT_IDS, newAccountAgents, normAgentList } from '../../../../src/config/agents.mjs';
import { server } from './layouts.mjs';
import { listing, places, readJson, real, roots, there } from './locate.mjs';
import { peek, problem } from './pack.mjs';
import { aggregate, verify } from './verify.mjs';
import { unpack } from './unpack.mjs';

const SETUP_MS = 7 * 86400000, RESERVE = 512 * 2 ** 20;
export const targetOf = R => ({ kind: 'server', users: R.users, data: R.data, system: R.system, sep: path.sep });

// ── 账号数据：读坏了就停下，绝不当成空表写回去 ──
function table(file, blank = {}) { if (!there(file)) return blank; let v; try { v = readJson(file); } catch { throw problem('SYSTEM_UNREADABLE', file + ' 读取失败，未做任何改动'); } if (!v || typeof v !== 'object' || Array.isArray(v) !== Array.isArray(blank)) throw problem('SYSTEM_UNREADABLE', file + ' 内容不合要求，未做任何改动'); return v; }
/** 几张表一起改：先备好原文，任何一步失败都写回去。名字相对账号目录，也可以是绝对路径 */
class Tables {
  constructor(dir, owner) { Object.assign(this, { dir, owner, was: new Map() }); }
  file(name) { return path.resolve(this.dir, name); }
  read(name, blank) { return table(this.file(name), blank); }
  write(name, value) {
    const f = this.file(name); if (!this.was.has(name)) this.was.set(name, there(f) ? readFileSync(f) : null);
    this.owner.folder(path.dirname(f)); this.put(f, JSON.stringify(value, null, 2));
  }
  put(f, body) { const tmp = f + '.' + randomBytes(6).toString('hex') + '.tmp'; try { writeFileSync(tmp, body, { flag: 'wx', mode: 0o600 }); this.owner.own(tmp); renameSync(tmp, f); } catch (e) { try { rmSync(tmp, { force: true }); } catch {} throw e; } }
  /** 逐张写回原文，账号表最先。一张写不回去不耽误别的，返回没写回去的，由调用方写进报错 */
  restore() {
    const bad = [];
    for (const [name, body] of [...this.was].sort(([a], [b]) => (b === 'users.json') - (a === 'users.json'))) try { if (body) this.put(this.file(name), body); else rmSync(this.file(name), { force: true }); } catch (e) { bad.push(this.file(name) + '（' + (e.code || e.message) + '）'); }
    this.was.clear(); return bad;
  }
}

/**
 * 归属与权限只在这一处定。默认跟成员根目录的主人一致：用 root 跑也不会留下服务读不了的文件。
 * 以后每个成员有自己的系统用户时，改这里就够了。
 */
function ownership(R, want) {
  // 账号目录单独放、还没有过成员的服务器，成员根要等第一个人才建
  const st = statSync([R.users, R.system].find(f => there(f))), [uid, gid] = want ? String(want).split(':').map(Number) : [st.uid, st.gid];
  if (![uid, gid].every(n => Number.isSafeInteger(n) && n >= 0)) throw problem('OWNER', '--owner 要写成 uid:gid');
  const need = process.platform !== 'win32' && (uid !== process.getuid() || gid !== process.getgid());
  if (need && process.getuid() !== 0) throw problem('OWNER', '当前系统账号不能把文件交给 ' + uid + ':' + gid + '。请用跑 Bridge 的那个账号执行，或用 root');
  // 以 root 跑的时候，改归属和权限都不许顺着链接走：成员的目录里可能有指到外面的链接，跟过去改的就是系统文件
  const own = f => { if (need) lchownSync(f, uid, gid); };
  const lock = dir => { if (process.platform === 'win32') return; const fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); try { fchmodSync(fd, 0o700); } finally { closeSync(fd); } };
  // 先收紧、再改里面的、自己最后才交出去：改到一半时别的账号进不来
  const tree = dir => { lock(dir); for (const e of readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); if (e.isDirectory()) tree(f); else own(f); } own(dir); };
  const folder = dir => { if (there(dir)) return; folder(path.dirname(dir)); mkdirSync(dir, { mode: 0o700 }); own(dir); };
  return { own, tree, folder };
}

/**
 * 同一时间只许一个导入或撤销：几张表都是读出来改完再写回去，两边一起做会互相盖掉。
 * 锁由操作系统管着（SQLite 的文件锁），进程没了自然就放开，不会因为一次断电以后都进不来。
 */
function alone(R, O) {
  const f = path.join(R.system, 'moved-in.lock'), had = there(f); if (had && !had.isFile()) throw problem('SYSTEM_UNREADABLE', f + ' 不是普通文件');
  if (!had) closeSync(openSync(f, 'a', 0o600)); O.own(f);   // 每次都交：上次可能断在建好还没交出去的那一刻
  let db; try { db = new DatabaseSync(f); db.exec('PRAGMA busy_timeout=0; PRAGMA journal_mode=MEMORY; BEGIN IMMEDIATE'); } catch (e) { db?.close(); throw e?.errcode === 5 ? problem('BUSY', '这台上正有另一个导入或撤销在进行，请等它结束再执行') : e; }
  return () => db.close();
}
function ready(R) { if (!there(R.system)) throw problem('SYSTEM_UNREADABLE', '账号目录 ' + R.system + ' 不存在。请先把这台 Bridge 启动过一次，或检查磁盘是否挂上'); }
/** 挪动用的中转目录。必须是真的目录：是链接的话，root 会把东西写到别处去 */
function inbox(R, O) { const dir = path.join(R.users, '_incoming'), s = there(dir); if (s && !s.isDirectory()) throw problem('PLACE', dir + ' 不是普通目录，请先移走'); O.folder(dir); return dir; }
/** f 要在 bases 的某一个底下，中间每一层都得是真的目录 */
function within(bases, f) {
  const base = bases.filter(b => f.startsWith(b + path.sep)).sort((a, b) => b.length - a.length)[0]; if (!base) throw problem('PLACE', f + ' 不在这台 Bridge 的数据目录里，已停止');
  for (let d = path.dirname(f); d !== base; d = path.dirname(d)) if (there(d)?.isSymbolicLink()) throw problem('PLACE', d + ' 是链接，不跟过去。请把它换成真的目录（跨磁盘可以用挂载）再执行');
  return f;
}

/** 停没停：配置和环境里提到的每个地址都敲一下；Linux 上再看有没有进程正开着这个数据目录（换了端口也认得出） */
async function stopped(R, port, log) {
  const c = table(path.join(R.data, 'config.json')), said = [port, process.env.PORT, c.port].map(Number).filter(n => n > 0 && n < 65536), ports = said.length ? [...new Set(said)] : [8787];
  const any = h => !h || h === '0.0.0.0' || h === '::', hosts = [...new Set(['127.0.0.1', ...[process.env.BRIDGE_HOST, c.bindHost].filter(h => !any(h))])];
  const busy = (host, at) => new Promise(done => { const s = net.connect({ host, port: at }); s.setTimeout(2000); s.on('connect', () => { s.destroy(); done(true); }); for (const e of ['error', 'timeout']) s.on(e, () => { s.destroy(); done(false); }); });
  for (const h of hosts) for (const p of ports) if (await busy(h, p)) throw problem('RUNNING', `${h}:${p} 上还有服务在运行。请先停掉这台上的 Bridge 再执行`);
  if (process.platform === 'linux') for (const pid of readdirSync('/proc').filter(n => /^\d+$/.test(n) && Number(n) !== process.pid)) {
    const read = f => { try { return readFileSync('/proc/' + pid + '/' + f, 'latin1'); } catch { return ''; } };
    if (!/(^|\/)server\.mjs(\0|$)/m.test(read('cmdline').replace(/\0/g, '\0\n'))) continue;
    const env = /(^|\0)BRIDGE_DATA_ROOT=([^\0]*)/.exec(read('environ'))?.[2], follow = f => { try { return realpathSync(f); } catch { return ''; } }, at = env ? follow(Buffer.from(env, 'latin1').toString()) : follow('/proc/' + pid + '/cwd');
    if (!at) { log('进程 ' + pid + ' 看着像 Bridge，但当前系统账号看不到它用的是哪个数据目录，请自行确认不是这一台'); continue; }
    if (at === follow(R.data)) throw problem('RUNNING', '进程 ' + pid + ' 正在使用 ' + R.data + '。请先停掉它再执行');
  }
  log('已确认停止：' + hosts.map(h => ports.map(p => h + ':' + p).join('、')).join('、') + ' 均无响应');
}

/** 这个 ID 和用户名在这里能不能用。占用规则与 src/users.mjs 建号、src/users-migrate.mjs 整机搬家一致 */
function vacant(R, T, L, { id, name }) {
  if (!/^[a-z0-9][a-z0-9_-]{1,40}$/.test(id) || !/^[a-z0-9][a-z0-9_-]{1,31}$/.test(name)) throw problem('ACCOUNT', '账号 ID 或用户名不合要求：' + id + ' / ' + name);
  const users = T.read('users.json'), ids = new Set(Object.entries(users).map(([k, r]) => String(r?.id || r?.name || k)));
  if (Object.hasOwn(users, name) || ids.has(name)) throw problem('TAKEN', '用户名「' + name + '」在这台服务器上已被占用，未导入');
  if (ids.has(id) || Object.hasOwn(users, id)) throw problem('TAKEN', '账号 ID「' + id + '」在这台服务器上已被占用，未导入');
  if (T.read('retired-accounts.json', []).some(x => x?.id === id)) throw problem('TAKEN', '账号 ID「' + id + '」在这台服务器上删除过，不再复用，未导入');
}

const FULL = '「完全信任」等同于管理员权限，能执行命令并读到服务器上所有人的数据与凭据。确实要给，请追加 --ack-full-trust';
/** 档位和分页由管理员定，不沿用原来的：没写就给低的一档，分页和这台服务器上新建的成员一样 */
export function grants({ tier = 'user', agents, ackFull }, platform = process.platform) {
  if (!['user', 'full'].includes(tier)) throw problem('GRANT', '--tier 只能是 user 或 full');
  if (tier === 'full' && !ackFull) throw problem('GRANT', FULL);
  const list = agents === undefined ? newAccountAgents(platform) : normAgentList(agents);
  const odd = (agents || []).filter(a => !AGENT_IDS.includes(a)); if (odd.length) throw problem('GRANT', '没有这个分页：' + odd.join('、') + '。可选 ' + AGENT_IDS.join('、'));
  const high = agents === undefined ? [] : list.filter(a => AGENT_BY_ID[a].fullTrust); if (tier === 'user' && high.length) throw problem('GRANT', high.join('、') + ' 只能给完全信任的账号。新服务器开着成员沙箱、又放开了它的，普通档默认就有，不用写进 --agents');
  return { tier: tier === 'full' ? 'pro' : 'user', agents: list };
}

/** 这个 ID 在这台上可能占着的位置：整个目录的几处，和混在大家中间的那几类文件。导入只许往这里放，撤销也照着这里收 */
function spots(L, id) {
  const T = L.target, dirs = ['workspace/', 'extensions/', 'claude-providers/', 'studio-providers/', 'home/.gemini/antigravity-cli/', 'home/.codex/'].map(r => L.place(r).replace(/\/$/, '').replace(/\/antigravity-cli$/, '')), kv = path.basename(L.place('plugin-data/x/kv/host.json')), U = '[0-9a-f-]{8,64}';
  const loose = [new RegExp('^data/plugin-data/[\\w.-]+/kv/' + kv.replace(/[.]/g, '\\.') + '$'), new RegExp('^data/codex/memory-preferences/' + U + '\\.json$', 'i')];
  const at = rel => { const [top, ...rest] = rel.split('/'); return top === 'member' ? path.join(T.users, id, ...rest) : path.join(T[top], ...rest); }, whole = dirs.map(at);
  /** 导入往这里放过东西吗。owner(会话编号)：台账里记的是谁，已经是别人的就不算 */
  const known = (rel, owner) => typeof rel === 'string' && (dirs.includes(rel) || loose.some(re => re.test(rel))) && [undefined, 'u:' + id].includes(owner(/^data\/codex\/memory-preferences\/(.*)\.json$/.exec(rel)?.[1]));
  return { dirs, loose, at, whole, known, kv, orphan: L.place('home/.codex/').replace(/\/$/, '') };
}
/** 包里的东西分成几份，每份整个挪过去。不在上面那几处的一律不收 */
function units(stage, L, id) {
  const S = spots(L, id), out = [];
  const each = rel => {
    if (S.dirs.includes(rel) || S.loose.some(re => re.test(rel))) return out.push({ rel, from: path.join(stage, rel), to: S.at(rel) });
    if (!there(path.join(stage, rel)).isDirectory()) throw problem('ARCHIVE_FORMAT', '导出包里有不该在这里的文件：' + rel);
    for (const n of readdirSync(path.join(stage, rel)).sort()) each(rel + '/' + n);
  };
  for (const n of readdirSync(stage).sort()) if (n !== 'move-in') each(n);
  return out;
}
/**
 * 挪动。不在同一块盘上时先复制到目的地旁边、归属改好，再改名：中途断了只留下一个 .moving，不会让人把半份当成整份。
 * landed 在目的地已经是完整一份的那一刻调：从那以后就算挪到了，原件删不干净不能当成没挪——那样回滚会漏掉它。
 * 返回原件没删干净的原因，删干净了是 ''。要不要提醒去删由调用方等全部做完再说：中途一回滚，那个位置上放的就又是唯一完整的一份。
 */
function move(from, to, O, landed) {
  O.folder(path.dirname(to));
  try { renameSync(from, to); landed(); return ''; } catch (e) { if (e.code !== 'EXDEV') throw e; }
  const half = to + '.moving-' + randomBytes(4).toString('hex');
  // 链接照原样抄，不跟；套接字、管道这类抄不了的不带
  // Windows 上抄链接要特权，改成抄完再按目录联接重建，效果一样
  const links = [], plain = (f, dest) => { const s = lstatSync(f); if (s.isSymbolicLink() && process.platform === 'win32') { links.push([readlinkSync(f), dest]); return false; } return s.isDirectory() || s.isFile() || s.isSymbolicLink(); };
  try { cpSync(from, half, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true, verbatimSymlinks: true, filter: plain }); for (const [target, dest] of links) symlinkSync(target, dest, 'junction'); if (lstatSync(half).isDirectory()) O.tree(half); else O.own(half); renameSync(half, to); }
  catch (e) { rmSync(half, { recursive: true, force: true }); throw e; }
  landed();
  try { rmSync(from, { recursive: true }); return ''; } catch (e) { return e.code || e.message; }
}
const THREADS = R => path.join(R.data, 'codex/threads.json');

export async function importMember({ pack: file, tier, agents, ackFull, yes = false, owner, port, log = console.log, ...where }) {
  const R = roots(where), pack = await peek(file), { id } = pack.account, name = pack.account.name.toLowerCase();
  if (pack.target.kind !== 'server') throw problem('TARGET', '这个包不是导给多用户服务器的。请在这台上执行 target 得到目标说明，再重新导出');
  const mine = targetOf(R), off = ['users', 'data', 'system', 'sep'].filter(k => pack.target[k] !== mine[k]);
  if (off.length) throw problem('TARGET', '包是按别的目录导出的（' + off.map(k => k + '：' + pack.target[k] + ' ≠ ' + mine[k]).join('；') + '）。请用这台的目标说明重新导出');
  ready(R); const O = ownership(R, owner), free = yes ? alone(R, O) : () => {};
  try { return await install({ R, O, pack, file, mine, id, name, tier, agents, ackFull, yes, port, log }); } finally { free(); }
}
async function install({ R, O, pack, file, mine, id, name, tier, agents, ackFull, yes, port, log }) {
  await stopped(R, port, log);
  const T = new Tables(R.system, O), L = server(mine, id), g = grants({ tier, agents, ackFull });
  const ledger = T.read('moved-in.json');
  if (ledger[id] && Object.values(T.read('users.json')).some(u => u?.id === id)) throw problem('REPEAT', '这个成员已经导入过。要用新的包重来，先执行 undo ' + id);
  vacant(R, T, L, { id, name });
  log(`成员「${pack.account.name}」（${id}），导出于 ${new Date(pack.exportedAt).toLocaleString('zh-CN')}，${pack.files} 个文件，${(pack.bytes / 2 ** 20).toFixed(1)} MB`);
  log('数量：' + (Object.entries(pack.counts).filter(([, n]) => n).map(([k, n]) => k + ' ' + n).join('，') || '无'));
  log('档位：' + (g.tier === 'user' ? '普通' : '完全信任') + '（原来是' + (pack.account.tier === 'user' ? '普通' : '完全信任') + '）；可用分页：' + (g.agents.map(a => AGENT_BY_ID[a].label).join('、') || '无'));
  if (!yes) { log('以上无误后追加 --yes 执行'); return null; }
  // 几个根目录可能不在同一块盘上，每块都要放得下
  for (const dir of [R.users, R.data]) { let d = dir; while (!there(d)) d = path.dirname(d); const room = statfsSync(d); if (room.bavail * room.bsize < pack.bytes * 1.05 + RESERVE) throw problem('DISK', d + ' 所在磁盘余量不足，未导入'); }

  const incoming = inbox(R, O), stage = path.join(incoming, id + '-' + randomBytes(4).toString('hex')); mkdirSync(stage, { mode: 0o700 });
  const moved = []; let entry = null;
  try {
    await unpack(file, stage);
    const seen = verify(stage, { source: pack.source, place: L.place }), account = readJson(path.join(stage, 'move-in/account.json')); if (!Array.isArray(account.codex)) throw problem('INVALID_PACK', '导出包缺少会话归属名单，请用同一版本的工具重新导出');
    for (const rel of seen.folders) mkdirSync(path.join(stage, rel), { recursive: true, mode: 0o700 });
    // 迁移清单随数据交给成员
    const notes = path.join(stage, 'member/.bridge/move-in'); mkdirSync(notes, { recursive: true, mode: 0o700 }); renameSync(path.join(stage, 'move-in/report.md'), path.join(notes, 'report.md'));
    const list = units(stage, L, id); for (const u of list) within([R.users, R.data], u.to);
    const taken = list.find(u => there(u.to)); if (taken) throw problem('TAKEN', taken.to + ' 已经有东西，未导入。如果是上次导入中断留下的，请先执行 undo ' + id);
    const codex = T.read(THREADS(R)), clash = account.codex.find(t => codex.threads?.[t] && codex.threads[t].owner !== 'u:' + id); if (clash) throw problem('TAKEN', 'Codex 会话 ' + clash + ' 在这台上已有归属，未导入');
    O.tree(stage);
    // 先记账再挪：中途断电，undo 照着它收拾
    entry = { source: pack.source, name, at: Date.now(), exportedAt: pack.exportedAt, files: seen.files, units: list.map(u => u.rel) }; T.write('moved-in.json', { ...ledger, [id]: entry });
    for (const u of list) { if (there(u.to)) throw problem('TAKEN', u.to + ' 已经有东西，未导入'); move(u.from, u.to, O, () => moved.push(u)); }
    // 技能的聚合目录里是链接，写的是最终位置，挪到位再建
    const skills = list.find(u => u.rel.startsWith('data/extensions/')); if (skills) { aggregate(skills.to, skills.to, { name: 'mine', description: '我自己添加的技能' }); O.tree(skills.to); }
    // Codex 只认归属台账：没登记的，本人续不了，管理员反而能当成没主的收走
    if (account.codex.length) T.write(THREADS(R), { v: 1, ...codex, threads: { ...codex.threads, ...Object.fromEntries(account.codex.map(t => [t, { owner: 'u:' + id, accountId: L.codexAccount, at: Date.now() }])) } });
    const code = randomBytes(9).toString('base64url'), now = Date.now();
    T.write('invites.json', { ...T.read('invites.json'), [code]: { created: now, used: false, usedBy: null, tier: g.tier, setupFor: id, expiresAt: now + SETUP_MS } });
    if (account.profile) T.write('profiles.json', { ...T.read('profiles.json'), ['u:' + id]: account.profile });
    if (account.consents) { const v = T.read('admin-access.json'); T.write('admin-access.json', { ...v, consents: { ...v.consents, [id]: account.consents } }); }
    // 账号最后登记：前面任何一步没成，这个人在这台上就不存在。密码是一串对不上任何输入的随机值，等他用设置码自己设
    T.write('users.json', { ...T.read('users.json'), [name]: { id, name, salt: randomBytes(16).toString('hex'), hash: randomBytes(64).toString('hex'), created: now, disabled: false, tier: g.tier, ...(g.tier === 'pro' ? { trustAck: now } : {}), agents: g.agents, ...(account.quota ? { quota: account.quota } : {}) } });
    try { rmSync(stage, { recursive: true, force: true }); } catch (e) { log('中转目录 ' + stage + ' 没能删干净（' + (e.code || e.message) + '），里面是对话原文，请手工删掉'); }
    return { id, name, code, until: now + SETUP_MS, files: seen.files, bytes: seen.bytes, counts: seen.counts, lost: seen.told.lost?.length || 0, account, ...g };
  } catch (e) {
    // 放上去的都是刚从包里来的，删掉就是退回。有删不掉的，导入记录要留着：undo 靠它才认得出这些是谁的
    const stuck = moved.reverse().filter(u => { try { rmSync(u.to, { recursive: true, force: true }); return false; } catch { return true; } });
    const bad = T.restore();
    if (stuck.length) try { T.write('moved-in.json', { ...ledger, [id]: { ...entry, units: stuck.map(u => u.rel) } }); } catch (e2) { bad.push(T.file('moved-in.json') + '（' + (e2.code || e2.message) + '）'); }
    try { rmSync(stage, { recursive: true, force: true }); } catch {}
    if (stuck.length) e.message += '。退回时有 ' + stuck.length + ' 处没能删掉（' + stuck[0].to + '），请处理后执行 undo id:' + id;
    if (bad.length) e.message += '。这些表没能写回原样，启动服务前请先核对：' + bad.join('、');
    throw e;
  }
}

/** 撤销谁。按 ID 或现在的用户名认；对得上不止一个就不动手——登录名能改，导入时叫这个名字的，现在可能是另一个人 */
function which(ledger, users, ref) {
  const now = Object.fromEntries(Object.entries(users).map(([k, u]) => [String(u?.id || k), k])), label = id => id + '（' + (now[id] ? '现在的用户名 ' + now[id] : '账号没有登记，导入时叫 ' + ledger[id]?.name) + '）';
  // 账号还没登记（导入到一半断了）的，只剩导入时的名字可认
  if (ref.startsWith('id:') && Object.hasOwn(ledger, ref.slice(3))) return ref.slice(3);
  const hit = Object.keys(ledger).filter(id => id === ref || now[id] === ref || (!now[id] && ledger[id]?.name === ref));
  if (hit.length > 1) throw problem('AMBIGUOUS', '「' + ref + '」对得上不止一个导入的成员：' + hit.map(label).join('、') + '。请写成 id:<账号 ID>');
  if (hit.length) return hit[0];
  const once = Object.keys(ledger).filter(id => ledger[id]?.name === ref);
  throw problem('NONE', '没有「' + ref + '」的导入记录' + (once.length ? '。导入时叫这个名字的是 ' + once.map(label).join('、') + '，确实要撤销请写 id:<账号 ID>' : ''));
}

/** 撤销：这个 ID 名下的一切（连同导入之后新写的）整个挪到一边，账号记录去掉。不记成「删除过」，之后还能再导入 */
export async function undoImport({ ref, yes = false, owner, port, log = console.log, ...where }) {
  const R = roots(where); ready(R); const O = ownership(R, owner), free = yes ? alone(R, O) : () => {};
  try { return await withdraw({ R, O, ref: String(ref).toLowerCase(), yes, port, log }); } finally { free(); }
}
async function withdraw({ R, O, ref, yes, port, log }) {
  await stopped(R, port, log);
  const T = new Tables(R.system, O), ledger = T.read('moved-in.json'), users = T.read('users.json'), id = which(ledger, users, ref), was = ledger[id];
  const key = Object.keys(users).find(k => String(users[k]?.id || k) === id), S = spots(server(targetOf(R), id), id), codex = T.read(THREADS(R)), mine = Object.keys(codex.threads || {}).filter(t => codex.threads[t]?.owner === 'u:' + id);
  const owner = t => codex.threads?.[t]?.owner, odd = Array.isArray(was?.units) ? was.units.filter(f => !S.known(f, owner)) : ['（没有）']; if (odd.length) throw problem('LEDGER', '导入记录里的位置不是这个成员的：' + odd.slice(0, 5).join('、') + '。记录可能被改过，已停止');
  // 导入之后又长出来的也要收：按位置重新找一遍，不只看导入时记下的。找的时候不进链接
  const spot = f => path.join(real(path.dirname(f)), path.basename(f));
  const found = new Set([...was.units.map(S.at), ...S.whole]), P = places(R, id), homes = P.codexHomes.map(real);
  const scan = (dir, hit) => { const s = there(dir); if (!s) return; if (!s.isDirectory()) { log(dir + ' 是链接或文件，没有进去找'); return; } for (const e of listing(dir)) { const f = path.join(dir, e.name), t = mine.find(t => e.name.includes(t)); if (t) hit(f, t, e); else if (e.isDirectory()) scan(f, hit); } };
  for (const e of listing(path.join(R.data, 'plugin-data'))) if (e.isDirectory()) found.add(path.join(R.data, 'plugin-data', e.name, 'kv', S.kv));
  // Codex 会话换过号、归过档的散在各个号的目录里。只有真找到正文的才算收走了：光收走图片和偏好就把台账删掉，剩下的正文会被管理员那边当成没主的收走
  const bodies = new Map(), body = (f, t, e) => { if (e.isFile() && /^rollout-.*\.jsonl(\.zst)?$/i.test(e.name)) bodies.set(t, [...(bodies.get(t) || []), spot(f)]); }, orphan = S.at(S.orphan);
  if (mine.length) {
    for (const h of [...homes, ...P.codexOrphans.filter(o => o !== orphan)]) { for (const d of ['sessions', 'archived_sessions']) scan(path.join(h, d), (f, t, e) => { found.add(f); body(f, t, e); }); scan(path.join(h, 'generated_images'), f => found.add(f)); }
    // 这一处整个目录都收，只认一下有哪些。它自己是链接的话，挪走的只有链接，里面的正文不算收到
    if (there(orphan)?.isDirectory()) for (const d of ['sessions', 'archived_sessions']) scan(path.join(orphan, d), (f, t, e) => body(f, t, e));
    scan(path.join(R.data, 'codex/memory-preferences'), f => found.add(f));
  }
  for (const e of listing(path.join(R.users, '_incoming'))) if (new RegExp('^' + id + '-[0-9a-f]{8}$').test(e.name)) found.add(path.join(R.users, '_incoming', e.name));   // 中断那次解到一半的
  // 跨盘复制到一半断电、或上次撤销退回时留下的残留
  const beside = Map.groupBy([...found], f => path.dirname(f)); for (const [dir, l] of beside) if (there(dir)?.isDirectory()) for (const e of listing(dir)) if (l.some(f => e.name.startsWith(path.basename(f) + '.moving-'))) found.add(path.join(dir, e.name));
  // 同一处换个写法、套在另一处里面的，都只挪一次
  const once = new Map(); for (const f of found) if (there(f)) { const at = spot(f); if (!once.has(at)) once.set(at, f); }
  const units = [...once].filter(([at]) => ![...once.keys()].some(o => o !== at && at.startsWith(o + path.sep))), list = units.map(([, f]) => within([R.users, R.data, ...homes], f)); let kept = mine.filter(t => !bodies.has(t));
  for (const f of list) if (there(f).isSymbolicLink()) log(f + ' 已经是链接（指向 ' + readlinkSync(f) + '），只挪链接本身，它指向的内容没有动');
  log(`撤销「${key || was.name}」（${id}）的导入：${list.length} 处数据挪到 _incoming，账号从这台上去掉。导入之后新产生的内容也在里面`);
  if (kept.length) log(`有 ${kept.length} 条 Codex 会话没有找到正文，归属登记保留着，免得被别人认领：${kept.slice(0, 5).join('、')}`);
  if (!yes) { log('以上无误后追加 --yes 执行'); return null; }
  // 做完才交给服务账号：挪的途中别的账号进不来
  const aside = path.join(inbox(R, O), 'undone-' + id + '-' + Date.now()), moved = [], dirty = [], index = path.join(aside, 'index.json'), note = () => T.put(index, JSON.stringify({ id, account: key ? { ...users[key], salt: undefined, hash: undefined } : null, units: list, keptThreads: kept, notRemoved: dirty.map(([, f]) => f) }, null, 2)); mkdirSync(aside, { mode: 0o700 });
  try {
    // 先写下打算挪什么、账号原来什么档位，再动手：中途断电也有据可查。导入记录里的名字换成现在的，接着撤销还认得出
    note();
    if (key && key !== was.name) T.write('moved-in.json', { ...ledger, [id]: { ...was, name: key } });
    if (key) { const { [key]: _, ...rest } = users; T.write('users.json', rest); }
    for (const [i, f] of list.entries()) { const to = path.join(aside, String(i).padStart(4, '0') + '-' + path.basename(f)); const why = move(f, to, O, () => moved.push([to, f])); if (why) dirty.push([units[i][0], f, why]); }
    // 正文复制走了、原件还在的，那一份照样会被人看见，归属也得留着
    for (const [t, at] of bodies) if (at.some(b => dirty.some(([d]) => b === d || b.startsWith(d + path.sep)))) bodies.delete(t); kept = mine.filter(t => !bodies.has(t));
    if (bodies.size) T.write(THREADS(R), { ...codex, threads: Object.fromEntries(Object.entries(codex.threads).filter(([t]) => !bodies.has(t))) });
    const drop = (file, fn) => { if (there(T.file(file))) T.write(file, fn(T.read(file))); };
    drop('sessions.json', v => Object.fromEntries(Object.entries(v).filter(([, s]) => s?.admin || s?.user !== id)));
    drop('invites.json', v => Object.fromEntries(Object.entries(v).filter(([, r]) => r?.setupFor !== id)));
    drop('profiles.json', v => Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'u:' + id)));
    drop('admin-access.json', v => { const { [id]: _, ...consents } = v.consents || {}, { [id]: __, ...seen } = v.log || {}; return { ...v, consents, log: seen }; });
    const { [id]: _, ...rest } = ledger; T.write('moved-in.json', rest);
    note(); O.own(index); O.own(aside);
    for (const [, f, why] of dirty) log('已经挪走，但原来的 ' + f + ' 没能删干净（' + why + '），请手工删掉');
    if (kept.length) log(`${kept.length} 条 Codex 会话的归属登记保留着`);
    return { id, aside, units: list.length, kept };
  } catch (e) {
    const stuck = [];
    for (const [to, f] of moved.reverse()) try {
      // 原处还有没删干净的，先挪开再把完整的放回去；名字带 .moving，下次撤销会一起收走
      const rest = f + '.moving-' + randomBytes(4).toString('hex'), left = !!there(f); if (left) renameSync(f, rest);
      const why = move(to, f, O, () => {}); if (why) log(to + ' 是已经放回原位的那份的残留，没能删干净（' + why + '），里面是成员数据，可以删掉');
      if (left) log(f + ' 已放回完整的一份。之前没删干净的残留改名为 ' + rest + '，可以删掉');
    } catch (e2) { stuck.push(f + ' ← ' + to + '（' + (e2.code || e2.message) + '）'); }
    const bad = T.restore(); if (bad.length) e.message += '。这些表没能写回原样，启动服务前请先核对（原来的账号信息见 ' + index + '，其中不含密码，补回去之后要重置密码）：' + bad.join('、');
    if (stuck.length) e.message += '。退回时有 ' + stuck.length + ' 处没能放回原位，完整的一份还在箭头右边，请先手工挪回再启动服务：' + stuck.join('；');
    // 里面还有残留的话目录删不掉，索引也留着，看得出是谁的
    if (!stuck.length && !bad.length) try { if (readdirSync(aside).every(n => n === 'index.json')) { rmSync(index, { force: true }); rmdirSync(aside); } } catch {}
    throw e;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const text = { type: 'string' }, flag = { type: 'boolean' };
  const { values: v, positionals: [cmd, ref] } = parseArgs({ allowPositionals: true, options: { tier: text, agents: text, owner: text, port: text, yes: flag, 'ack-full-trust': flag, 'data-root': text, 'users-root': text, 'system-dir': text, 'codex-home': text } });
  const opts = { dataRoot: v['data-root'], usersRoot: v['users-root'], systemDir: v['system-dir'], codexHome: v['codex-home'], owner: v.owner, port: v.port, yes: v.yes };
  try {
    if (cmd === 'target') console.log(JSON.stringify(targetOf(roots(opts)), null, 2));
    else if (cmd === 'import' && ref) {
      const r = await importMember({ ...opts, pack: ref, tier: v.tier, agents: v.agents?.split(',').map(s => s.trim()).filter(Boolean), ackFull: v['ack-full-trust'] });
      if (r) {
        console.log(`已导入 ${r.files} 个文件，逐个核对一致。` + (r.lost ? `另有 ${r.lost} 个文件在导出时就没能放进包，见迁移清单。` : ''));
        console.log(`额度设置${r.account.quota ? '已照搬' : '：跟随这台的默认'}；管理员可见性${r.account.consents ? '已照搬' : '：均未允许'}。定时任务均为暂停。`);
        console.log(`\n请把下面这张设置码单独发给本人，${Math.round(SETUP_MS / 86400000)} 天内有效，只能用一次：\n  用户名 ${r.name}\n  设置码 ${r.code}\n本人在登录页选「注册」，填这个用户名、自己定的新密码和设置码，就能进入原来的账号。`);
        console.log('\n确认无误后请删除导出包，再启动 Bridge。');
      }
    } else if (cmd === 'undo' && ref) { const r = await undoImport({ ...opts, ref }); if (r) console.log('已撤销，数据在 ' + r.aside + '。确认不再需要后请自行删除'); }
    else { console.error('用法：import.mjs target | import <包> [--tier user|full] [--agents …] [--yes] | undo <账号ID或用户名> [--yes]'); process.exitCode = 2; }
  } catch (e) { console.error('未完成：' + e.message); process.exitCode = 1; }
}
