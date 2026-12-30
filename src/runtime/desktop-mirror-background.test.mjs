// 后台会话与官方客户端侧栏：走真正的两个入口（单条当场登记、全量补登记），写进假的官方客户端目录，再按列表的口径读回来。
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { setClaudeSettings } from './claude-settings.mjs';
import { desktopLineageSettled, lineageFor, resetDesktopLineage } from './desktop-lineage.mjs';
import { _resetMirror, mirrorSessionNow, scheduleDesktopMirror } from './desktop-mirror.mjs';
import { clearBackgroundSession, markBackgroundSession } from './gen.mjs';
import { archiveView } from './session-archive-auto.mjs';

const root = mkdtempSync(path.join(os.tmpdir(), 'dm-bg-'));
const uuid = (n) => `eeeeeeee-0000-4000-8000-${String(n).padStart(12, '0')}`;
const sessions = path.join(root, 'claude-code-sessions');
const org = path.join(sessions, uuid(901), uuid(902)), data = path.join(root, 'data'), proj = path.join(root, 'proj');
for (const d of [org, data, proj]) mkdirSync(d, { recursive: true });
writeFileSync(path.join(root, 'config.json'), JSON.stringify({ lastKnownAccountUuid: uuid(901) }));
test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

const ctx = { kind: 'admin', key: 'admin', dataDir: data };
const DAY = 86400_000;
function transcript(id, daysAgo) {
  const file = path.join(proj, id + '.jsonl'), at = new Date(Date.now() - daysAgo * DAY);
  writeFileSync(file, JSON.stringify({ type: 'user', entrypoint: 'sdk-ts', cwd: 'E:\\proj', message: { role: 'user', content: 'hi' }, timestamp: at.toISOString() }) + '\n');
  utimesSync(file, at, at);
  const st = statSync(file);
  return { id, file, mtime: st.mtimeMs, size: st.size };
}
// 登记在 node --test 里默认关着，免得别的测试写进真目录。这里目录已经指到假的，测试期间放开
async function withDesktop(fn) {
  const keep = Object.fromEntries(['NODE_TEST_CONTEXT', 'CLAUDE_CONFIG_DIR', 'BRIDGE_DESKTOP_MIRROR', 'BRIDGE_DESKTOP_SESSIONS_DIR'].map((k) => [k, process.env[k]]));
  for (const k of Object.keys(keep)) delete process.env[k];
  process.env.BRIDGE_DESKTOP_SESSIONS_DIR = sessions;
  try { await rescan(); await fn(); } finally {
    for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    resetDesktopLineage(); _resetMirror();
  }
}
async function rescan() { resetDesktopLineage(); lineageFor(ctx); await desktopLineageSettled(); }
/** 一趟全量登记，等它写完，再重扫一遍官方客户端目录 */
async function sweep(files) {
  _resetMirror();
  const view = archiveView(ctx);
  let read = false;
  await new Promise((resolve) => {
    scheduleDesktopMirror(ctx, { force: true, filesFn: async () => { read = true; return files; }, titleOf: async (f) => '标题 ' + f.id.slice(-1), archivedOf: (f) => !!view(f.id, f.mtime, f.size) });
    mirrorSessionNow(ctx, uuid(999)).then(resolve);   // 两个入口排同一条队：这条空的轮到了，上面那趟就写完了
  });
  assert.ok(read, '这一趟没有跑');
  await rescan();
}
/** 官方客户端里登记着的：cli id → 是不是已归档 */
const listed = () => Object.fromEntries(readdirSync(org).map((n) => JSON.parse(readFileSync(path.join(org, n), 'utf8'))).map((r) => [r.cliSessionId, r.isArchived]));
const archived = (f) => !!archiveView(ctx)(f.id, f.mtime, f.size);

test('关闭「允许后台会话」：很久没动的后台会话登记成未归档，不会跟着官方客户端掉进已归档；重新打开撤回', () => withDesktop(async () => {
  const bg = transcript(uuid(1), 20), plain = transcript(uuid(2), 1), old = transcript(uuid(3), 20), all = [bg, plain, old];
  markBackgroundSession(bg.id);
  try {
    await sweep(all);
    assert.deepEqual(listed(), { [plain.id]: false, [old.id]: true }, '后台会话不进官方客户端侧栏；漏登记的老会话照旧直接归档');
    const unseen = transcript(uuid(6), 20);   // 关闭之前没赶上任何一趟登记的
    markBackgroundSession(unseen.id);
    all.push(unseen);
    setClaudeSettings(ctx, { backgroundSessions: false });
    assert.equal(archived(bg), false);
    await sweep(all);
    assert.deepEqual([listed()[bg.id], listed()[unseen.id]], [false, false]);
    assert.deepEqual([archived(bg), archived(unseen)], [false, false], '登记之后仍在列表里');
    setClaudeSettings(ctx, { backgroundSessions: true });
    await sweep(all);
    assert.deepEqual([bg.id in listed(), unseen.id in listed()], [false, false], '撤回');
  } finally { setClaudeSettings(ctx, { backgroundSessions: true }); for (const id of [bg.id, uuid(6)]) clearBackgroundSession(id); }
}));

test('「取消后台」一条很久没动的会话：补登记时同样不归档', () => withDesktop(async () => {
  const f = transcript(uuid(4), 20);
  markBackgroundSession(f.id);
  try {
    await sweep([f]);
    assert.equal(f.id in listed(), false);
    clearBackgroundSession(f.id);
    await sweep([f]);
    assert.deepEqual([listed()[f.id], archived(f)], [false, false]);
  } finally { clearBackgroundSession(f.id); }
}));

test('单条当场登记那个入口：后台会话不写，关闭后写，重新打开撤回', () => withDesktop(async () => {
  const id = uuid(5), now = () => mirrorSessionNow(ctx, id, { hint: { fresh: true, cwd: 'E:\\proj', title: '跑批' } });
  markBackgroundSession(id);
  try {
    assert.equal((await now()).wrote, 0);
    setClaudeSettings(ctx, { backgroundSessions: false });
    assert.equal((await now()).wrote, 1);
    assert.equal(listed()[id], false);
    setClaudeSettings(ctx, { backgroundSessions: true });
    assert.equal((await now()).retracted, 1);
    assert.equal(id in listed(), false);
  } finally { setClaudeSettings(ctx, { backgroundSessions: true }); clearBackgroundSession(id); }
}));
