// admin 临时对话桶的共用根按实例隔离（10-21 事故：隔离夹具的 pruneQuick 删掉了生产「存为工作空间」的桶）。
// 主目录换成临时目录再 import——共用根在模块加载时按 os.homedir() 定下，绝不碰真实 ~。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, utimesSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const home = mkdtempSync(path.join(tmpdir(), 'quick-home-'));
process.env.USERPROFILE = home;
process.env.HOME = home;
const { quickProject, pruneQuick } = await import('./claude-quick.mjs');
const SHARED = path.join(home, '.bridge-quickchat');
const fold = (p) => process.platform === 'win32' ? p.toLowerCase() : p;

const admin = (name) => {
  const d = path.join(home, name);
  mkdirSync(d, { recursive: true });
  return { kind: 'admin', key: 'admin', cwd: d, dataDir: d, configDir: path.join(d, 'claude'), claudeProjects: path.join(d, 'claude-projects.json') };
};

test.after(() => rmSync(home, { recursive: true, force: true }));

test('历来用共用根的实例认领它；新夹具落 i-<哈希> 子目录，回收碰不到生产的桶', async () => {
  const prod = admin('prod');
  // 生产老数据：当前快照桶早就在共用根里、.owner 还没有
  const legacy = path.join(SHARED, '8bb1ba0d-2c0a-412a-b19b-d76cb81bd120');
  mkdirSync(legacy, { recursive: true });
  writeFileSync(path.join(prod.dataDir, 'claude-quick.json'), JSON.stringify({ id: path.basename(legacy), path: legacy, created: 1 }));
  assert.equal(quickProject(prod).path, legacy, '生产沿用原桶');
  assert.equal(readFileSync(path.join(SHARED, '.owner'), 'utf8'), fold(path.resolve(prod.dataDir)));

  const old = new Date(Date.now() - 48 * 3600e3);
  utimesSync(legacy, old, old);
  const fx = admin('fixture');
  const q = quickProject(fx);
  assert.ok(path.dirname(q.path).startsWith(path.join(SHARED, 'i-')), '夹具的桶落在自己的子目录');
  await pruneQuick(fx, { ttlMs: 0, now: Date.now() + 3600e3 });
  assert.ok(existsSync(legacy), '夹具回收不碰共用根里的生产桶');

  await pruneQuick(prod, { ttlMs: 0, now: Date.now() + 3600e3 });
  assert.ok(existsSync(q.path), '生产回收也不碰夹具子目录');
});

test('属主清掉已不在的实例留下的 i-<哈希> 子目录；活实例、用过的、刚动过的都不碰', async () => {
  const { pruneStaleInstances } = await import('./claude-quick.mjs');
  const old = new Date(Date.now() - 3 * 24 * 3600e3);
  const touch = (p) => utimesSync(p, old, old);
  const mk = (name, files) => {
    const d = path.join(SHARED, name);
    for (const [rel, body] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
      writeFileSync(path.join(d, rel), body);
    }
    return d;
  };
  const B = '0b7c9a10-1111-4222-8333-944455556666';
  // 1) 新写法：.root 指向已删的数据根 → 删
  const gone = mk('i-aaaaaaaaaa', { '.root': path.join(home, 'no-such-root'), [`${B}/.claude/settings.local.json`]: '{}', [`${B}/note.md`]: 'x' });
  // 2) .root 指向还在的数据根（长期开着的测试服）→ 不碰
  const liveRoot = path.join(home, 'live-root'); mkdirSync(liveRoot, { recursive: true });
  const live = mk('i-bbbbbbbbbb', { '.root': liveRoot, [`${B}/.claude/settings.local.json`]: '{}' });
  // 3) 老写法（无 .root）、只有没用过的空桶 → 删
  const legacyEmpty = mk('i-cccccccccc', { [`${B}/.claude/settings.local.json`]: '{}' });
  // 4) 老写法、桶里有产物 → 不碰
  const legacyUsed = mk('i-dddddddddd', { [`${B}/.claude/settings.local.json`]: '{}', [`${B}/report.md`]: 'x' });
  // 5) 老写法、有 saved/ → 不碰
  const legacySaved = mk('i-eeeeeeeeee', { 'saved/snapshot-1/a.txt': 'x' });
  // 6) 刚动过（不到 1 天）→ 不碰
  const fresh = mk('i-ffffffffff', { [`${B}/.claude/settings.local.json`]: '{}' });
  for (const d of [gone, live, legacyEmpty, legacyUsed, legacySaved]) {
    for (const p of [d, path.join(d, B), path.join(d, 'saved'), path.join(d, '.root')]) { try { touch(p); } catch {} }
  }
  const n = await pruneStaleInstances({ root: SHARED });
  assert.equal(n, 2);
  assert.ok(!existsSync(gone), '数据根已不在 → 删');
  assert.ok(!existsSync(legacyEmpty), '老的空桶子目录 → 删');
  for (const d of [live, legacyUsed, legacySaved, fresh]) assert.ok(existsSync(d), `${path.basename(d)} 不该删`);
});

test('非属主实例铸桶时在 i-<哈希> 子目录里写 .root', () => {
  const fx = admin('fixture-root-mark');
  const q = quickProject(fx);
  const mark = path.join(path.dirname(q.path), '.root');
  assert.equal(readFileSync(mark, 'utf8'), path.resolve(fx.dataDir));
});

// —— 全新安装：首启落 i-<哈希>，重启后认领共用根 ——
// 重启 = 带查询串再 import 一份模块（桶根按数据根缓存在模块里）。先把 .owner 拿走，模拟没人认领过的主目录。
const restart = (n) => import('./claude-quick.mjs?restart=' + n);
const talk = async (ctx, dir, id) => {
  const { sessionsDir } = await import('./runtime/paths.mjs');
  const t = sessionsDir(dir, ctx.configDir);
  mkdirSync(t, { recursive: true });
  writeFileSync(path.join(t, id + '.jsonl'), '{}\n');
  return path.join(t, id + '.jsonl');
};
const S1 = '11111111-1111-4111-8111-111111111111', S2 = '22222222-2222-4222-8222-222222222222';

test('首启落在子目录里的临时对话，重启认领共用根之后照样列出、到期进回收站、能恢复', async () => {
  rmSync(path.join(SHARED, '.owner'), { force: true });
  const me = admin('fresh-install');
  const q1 = await restart('a');
  const first = q1.newQuickProject(me);
  await talk(me, first.path, S1);
  const spare = q1.quickProject(me);          // 首启时换上的空桶，重启后还是当前桶
  const sub = path.dirname(first.path);
  assert.match(path.basename(sub), /^i-/);

  const q2 = await restart('b');
  assert.equal(q2.quickProject(me).path, spare.path);
  await talk(me, spare.path, S2);             // 重启后第一条就开在这只桶里
  const now = q2.quickProjects(me);
  assert.equal(path.dirname(now[0].path), SHARED, '新桶改落共用根');
  const ids = now.map((p) => p.id);
  assert.ok(ids.includes(first.id) && ids.includes(spare.id), '子目录里的两条都还列着');
  assert.equal(new Set(ids).size, ids.length);

  // 没有 .root 的老子目录：里面只聊天没产物的桶看着像空桶，属主清实例时不能删
  const old = new Date(Date.now() - 3 * 24 * 3600e3);
  rmSync(path.join(sub, '.root'));
  for (const p of [first.path, spare.path, sub]) utimesSync(p, old, old);
  await q2.pruneQuick(me);
  assert.ok(existsSync(first.path) && existsSync(spare.path));

  const kept = q2.keepQuick(me, first.id);
  assert.equal(kept.id, first.id);
  assert.ok((await q2.quickExpiries(me, [{ projectId: first.id, mtime: 1 }]))[first.id] > Date.now() + 29 * 86400e3, '到期按桶目录的修改时间算');

  // 到期：收进它自己那个根的回收站，恢复回原位（对话记录按原路径归档才接得上）
  const later = Date.now() + 31 * 86400e3;
  await q2.pruneQuick(me, { now: later, busy: new Set([S2]) });
  assert.ok(!existsSync(first.path) && existsSync(spare.path), '在跑的不收');
  assert.equal(q2.recycledQuickCount(me), 1);
  const [r] = await q2.listRecycledQuick(me);
  assert.equal(r.id, first.id);
  assert.deepEqual(r.files.map((f) => f.id), [S1]);
  assert.equal(q2.restoreQuick(me, first.id).path, first.path);
  assert.ok(existsSync(first.path));
  assert.equal(q2.recycledQuickCount(me), 0);

  // 回收站放满期限：连同对话记录永久删除
  const file = await talk(me, first.path, S1);
  await q2.pruneQuick(me, { now: later, busy: new Set([S2]) });
  await q2.pruneQuick(me, { now: later + 31 * 86400e3, busy: new Set([S2]) });
  assert.equal(q2.recycledQuickCount(me), 0);
  assert.ok(!existsSync(file));
});

test('没认领共用根的实例：存好的工作空间挪到固定位置之后不再改名', async () => {
  const projects = await import('./claude-projects.mjs');
  const me = admin('fixture-saved');
  const b = quickProject(me);
  await talk(me, b.path, S1);
  projects.saveQuickProject(me.claudeProjects, me, { id: b.id, label: 'demo' });
  const [moved] = await projects.relocateSavedQuicks(me.claudeProjects, me);
  assert.equal(path.basename(moved.path), 'demo');
  assert.deepEqual(await projects.relocateSavedQuicks(me.claudeProjects, me), []);
});

const DAY = 86400e3;
const uuid = (n) => String(n).padStart(8, '0') + '-1111-4111-8111-111111111111';
const jl = async (ctx, dir, id, cwd = dir) => { const f = await talk(ctx, dir, id); writeFileSync(f, JSON.stringify({ type: 'user', cwd }) + '\n'); return f; };
// 旧版已经认领过共用根、子目录里的一直没列出来：升级后的第一次启动
const hidden = async (name) => {
  rmSync(path.join(SHARED, '.owner'), { force: true });
  const me = admin(name);
  const q = await restart(name + '-1');
  const chat = q.newQuickProject(me);
  await talk(me, chat.path, S1);
  const cur = q.quickProject(me);
  writeFileSync(path.join(SHARED, '.owner'), fold(path.resolve(me.dataDir)));
  return { me, chat, cur, sub: path.dirname(chat.path) };
};

test('升级后找回来的对话与回收站：时钟从接管那一刻算，不会当场被收走或永久删除；只重算一次', async () => {
  const { me, chat, sub } = await hidden('upgrade-ttl');
  const { sessionsDir } = await import('./runtime/paths.mjs');
  const long = new Date(Date.now() - 90 * DAY);
  utimesSync(path.join(sessionsDir(chat.path, me.configDir), S1 + '.jsonl'), long, long);
  utimesSync(chat.path, long, long);
  const gone = path.join(sub, '.recycled', uuid(7));
  mkdirSync(gone, { recursive: true });
  writeFileSync(gone + '.json', JSON.stringify({ id: uuid(7), recycledAt: long.getTime(), lastActive: 5 }));
  const rec = await talk(me, path.join(sub, uuid(7)), S2);

  const q = await restart('upgrade-ttl-2');
  await q.pruneQuick(me);
  assert.ok(existsSync(chat.path), '刚找回来的不进回收站');
  assert.ok(existsSync(gone) && existsSync(rec), '回收站里的不永久删除');
  const [r] = await q.listRecycledQuick(me);
  assert.ok(r.purgeAt > Date.now() + 29 * DAY);
  assert.equal(r.lastActive, 5);

  utimesSync(chat.path, long, long);
  await (await restart('upgrade-ttl-3')).pruneQuick(me);
  assert.ok(!existsSync(chat.path), '再次启动不再重算');
});

test('只留最近 N 条：找回来的头 30 天不占名额也不被收', async () => {
  const { me, chat } = await hidden('upgrade-count');
  const q = await restart('upgrade-count-2');
  const ids = [];
  for (let i = 0; i < 2; i++) { const b = q.newQuickProject(me); await talk(me, b.path, uuid(20 + i)); ids.push(b); }
  const main = ids.filter((b) => path.dirname(b.path) === SHARED);
  await q.pruneQuick(me, { retention: 'max1' });
  for (const b of [chat, ...main]) assert.ok(existsSync(b.path));
});

test('首启后换了数据根：当前桶所在的子目录改记新数据根，不当成已不在的实例删掉', async () => {
  rmSync(path.join(SHARED, '.owner'), { force: true });
  const a = admin('root-before');
  const chat = (await restart('moved-1')).newQuickProject(a);
  writeFileSync(path.join(chat.path, 'report.md'), 'x');
  const b = admin('root-after');
  writeFileSync(path.join(b.dataDir, 'claude-quick.json'), readFileSync(path.join(a.dataDir, 'claude-quick.json')));
  rmSync(a.dataDir, { recursive: true, force: true });
  const q = await restart('moved-2');
  q.quickProject(b);
  const old = new Date(Date.now() - 3 * DAY);
  for (const p of [chat.path, path.dirname(chat.path)]) utimesSync(p, old, old);
  await q.pruneQuick(b);
  assert.ok(existsSync(path.join(chat.path, 'report.md')));
});

test('搬存好的工作空间：只带走真在它里面的对话记录，同级同前缀的不动', async () => {
  const { relocateSavedQuick } = await import('./claude-quick-relocate.mjs');
  const { sessionsDir } = await import('./runtime/paths.mjs');
  const me = admin('prefix');
  const from = path.join(path.dirname(quickProject(me).path), 'report');
  const peer = from + '-plan', inner = path.join(from, 'src');
  for (const d of [inner, peer]) mkdirSync(d, { recursive: true });
  await jl(me, from, S1); await jl(me, inner, S2);
  const peerFile = await jl(me, peer, uuid(3));
  const to = await relocateSavedQuick(me, from, { name: 'done' });
  assert.equal(path.basename(to), 'done');
  assert.ok(existsSync(peerFile), '同级的记录还在原处');
  assert.ok(existsSync(path.join(sessionsDir(path.join(to, 'src'), me.configDir), S2 + '.jsonl')), '子目录的跟着走');
});

test('接管没做完：其余的照样重算，这一趟里面的不收也不永久删除；下次启动补上', async () => {
  const { me, chat, sub } = await hidden('upgrade-partial');
  const long = Date.now() - 90 * DAY;
  const trash = [uuid(8), uuid(9)].map((id) => path.join(sub, '.recycled', id));
  for (const d of trash) { mkdirSync(d, { recursive: true }); writeFileSync(d + '.json', JSON.stringify({ recycledAt: long })); }
  chmodSync(trash[0] + '.json', 0o444);
  // 以 root 跑时只读挡不住写，这条就没有意义
  let blocked = false;
  try { writeFileSync(trash[0] + '.json', JSON.stringify({ recycledAt: long })); } catch { blocked = true; }
  if (!blocked) return;
  const q = await restart('upgrade-partial-2');
  const r = await q.pruneQuick(me, { now: Date.now() + 40 * DAY });
  assert.equal(r.purged + r.recycled, 0);
  for (const d of [chat.path, ...trash]) assert.ok(existsSync(d));
  assert.ok(JSON.parse(readFileSync(trash[1] + '.json', 'utf8')).recycledAt > long, '后面的不受影响');
  chmodSync(trash[0] + '.json', 0o666);
  await (await restart('upgrade-partial-3')).pruneQuick(me);
  assert.ok(existsSync(path.join(sub, '.claimed')) && existsSync(trash[0]));
});
