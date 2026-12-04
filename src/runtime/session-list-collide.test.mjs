// 目录键碰撞：Claude Code 把会话目录键算成「绝对路径里非 [a-zA-Z0-9] 一律换成 -」，两个同级、同字数的纯中文
// 文件夹因此共用一个 transcript 目录。会话归哪个项目要看 transcript 里记的起始 cwd，不能看它落在哪个目录。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-collide-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
process.env.BRIDGE_DESKTOP_SESSIONS_DIR = path.join(tmp, 'desktop', 'claude-code-sessions');
delete process.env.CLAUDE_CONFIG_DIR;

const { listSessionFiles, listSessionFilesAsync, peekSessionFile, invalidateSessionFiles } = await import('./session-list.mjs');
const { sessionsDir } = await import('./paths.mjs');
const cp = await import('../claude-projects.mjs');

test.after(() => rmSync(tmp, { recursive: true, force: true }));

const sid = (n) => `${String(n).repeat(8)}-aaaa-bbbb-cccc-000000000000`;
function talk(ctx, cwd, id, { ageMs = 3600e3, recordCwd = cwd, head = [] } = {}) {
  const dir = sessionsDir(cwd, ctx.configDir);
  mkdirSync(dir, { recursive: true });
  const f = path.join(dir, id + '.jsonl');
  const lines = [...head, { type: 'user', cwd: recordCwd, sessionId: id, message: { role: 'user', content: [{ type: 'text', text: 'hi' }] }, timestamp: '2026-10-01T00:00:00.000Z' }];
  if (recordCwd === undefined) delete lines[lines.length - 1].cwd;
  writeFileSync(f, lines.map((o) => JSON.stringify(o)).join('\n') + '\n');
  const t = new Date(Date.now() - ageMs);
  utimesSync(f, t, t);
  return f;
}

function setup(name) {
  const root = path.join(tmp, name);
  const data = path.join(root, '.bridge');
  mkdirSync(data, { recursive: true });
  const ctx = { kind: 'user', key: 'u:' + name, cwd: root, dataDir: data, configDir: path.join(data, 'claude'), claudeProjects: path.join(data, 'claude-projects.json') };
  const dirA = path.join(root, '甲乙丙丁戊己');
  const dirB = path.join(root, '庚辛壬癸子丑');
  mkdirSync(dirA); mkdirSync(dirB);
  const A = cp.createProject(ctx.claudeProjects, ctx, { path: dirA });
  const B = cp.createProject(ctx.claudeProjects, ctx, { path: dirB });
  return { ctx, A, B, dirA, dirB };
}

test('两个同级六字中文项目共用目录键：列表、peek、locate 都按 transcript 里的 cwd 分到各自项目', async () => {
  const { ctx, A, B, dirA, dirB } = setup('u1');
  assert.equal(sessionsDir(dirA, ctx.configDir), sessionsDir(dirB, ctx.configDir), '前提：两个项目的目录键相同');

  // A 的会话：第一行是没有 cwd 的快照行，cwd 在后面；B 的会话直接带 cwd
  talk(ctx, dirA, sid(1), { ageMs: 5000e3, head: [{ type: 'file-history-snapshot', messageId: 'x', snapshot: {} }] });
  talk(ctx, dirA, sid(2), { ageMs: 4000e3 });
  talk(ctx, dirB, sid(3), { ageMs: 3000e3 });
  // 读不出 cwd 的：退回老规则（第一个 scope），不报错
  talk(ctx, dirA, sid(4), { ageMs: 2000e3, recordCwd: undefined });

  const want = { [sid(1)]: A.id, [sid(2)]: A.id, [sid(3)]: B.id };
  const sync = listSessionFiles(ctx);
  for (const [id, pid] of Object.entries(want)) assert.equal(sync.files.find((f) => f.id === id)?.projectId, pid, `同步列表 ${id}`);
  assert.ok(sync.files.some((f) => f.id === sid(4)), '读不出 cwd 的会话照样列出');

  invalidateSessionFiles();
  const as = await listSessionFilesAsync(ctx, { maxAge: 0 });
  for (const [id, pid] of Object.entries(want)) {
    assert.equal(as.files.find((f) => f.id === id)?.projectId, pid, `异步列表 ${id}`);
    assert.equal(peekSessionFile(ctx, id)?.project.id, pid, `peekSessionFile ${id}`);
    assert.equal(cp.locateSessionProject(ctx.claudeProjects, ctx, id)?.id, pid, `locateSessionProject ${id}`);
    const p = cp.locateSessionPaths(ctx.claudeProjects, ctx, id);
    assert.equal(p?.project.id, pid, `locateSessionPaths ${id}`);
    assert.ok(p.file.endsWith(id + '.jsonl'));
  }
  // 续聊用 project.path 当 cwd：A 的会话必须回到 A 目录
  assert.equal(path.resolve(cp.locateSessionProject(ctx.claudeProjects, ctx, sid(1)).path), path.resolve(dirA));
  assert.equal(path.resolve(cp.locateSessionProject(ctx.claudeProjects, ctx, sid(3)).path), path.resolve(dirB));
  // 第二次查（走 locHint 记住的目录）结果不变
  assert.equal(cp.locateSessionProject(ctx.claudeProjects, ctx, sid(1))?.id, A.id);
  assert.equal(cp.locateSessionProject(ctx.claudeProjects, ctx, sid(3))?.id, B.id);
});

test('不碰撞的目录不读 transcript：内容里的 cwd 指向别处也照旧按目录归属', () => {
  const { ctx } = setup('u2');
  const solo = path.join(ctx.cwd, 'solo-project');
  mkdirSync(solo);
  const S = cp.createProject(ctx.claudeProjects, ctx, { path: solo });
  talk(ctx, solo, sid(5), { recordCwd: path.join(ctx.cwd, 'elsewhere') });
  assert.equal(listSessionFiles(ctx).files.find((f) => f.id === sid(5))?.projectId, S.id);
  assert.equal(cp.locateSessionProject(ctx.claudeProjects, ctx, sid(5))?.id, S.id);
});

test('起始 cwd：第一行超长（跨多个读块、甚至超过读取上限）也取得到，同步异步一致', async () => {
  const { sessionStartCwd, sessionStartCwdAsync } = await import('./session-cwd.mjs');
  const dir = path.join(tmp, 'heads');
  mkdirSync(dir, { recursive: true });
  const mk = (name, bytes) => {
    const f = path.join(dir, name);
    const line = { type: 'user', cwd: 'D:\工作\甲乙丙丁戊己', message: { content: 'x'.repeat(bytes) } };
    writeFileSync(f, JSON.stringify(line) + '\n' + JSON.stringify({ type: 'user', cwd: 'D:\别处' }) + '\n');
    return f;
  };
  for (const [name, bytes] of [['mid.jsonl', 200 * 1024], ['huge.jsonl', 1536 * 1024]]) {
    assert.equal(await sessionStartCwdAsync(mk('a-' + name, bytes)), 'D:\工作\甲乙丙丁戊己', `异步 ${name}`);
    assert.equal(sessionStartCwd(mk('s-' + name, bytes)), 'D:\工作\甲乙丙丁戊己', `同步 ${name}`);
  }
  writeFileSync(path.join(dir, 'empty.jsonl'), '');
  assert.equal(sessionStartCwd(path.join(dir, 'empty.jsonl')), null);
  assert.equal(sessionStartCwd(path.join(dir, 'missing.jsonl')), null);
});
