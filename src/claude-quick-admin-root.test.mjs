// admin 临时对话桶的共用根按实例隔离（10-21 事故：隔离夹具的 pruneQuick 删掉了生产「存为工作空间」的桶）。
// 主目录换成临时目录再 import——共用根在模块加载时按 os.homedir() 定下，绝不碰真实 ~。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, utimesSync, rmSync } from 'node:fs';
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
