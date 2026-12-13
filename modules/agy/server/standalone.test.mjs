import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {
  OUTSIDE_OF_PROJECT,
  standaloneRoot,
  mintStandaloneDir,
  isStandaloneCwd,
  outsideProjectIds,
  isStandaloneSession,
  officialScratchDir,
} from './standalone.mjs';
import { filterAgySessionList } from './sessions.mjs';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-standalone-'));
after(() => { rmSync(tmp, { recursive: true, force: true }); });

const OFFICIAL = '87458513-4dd6-47ca-aad8-62bb5f62bda2';
const IN_PROJECT = 'c474a33a-0000-4000-8000-000000000001';
const CLI = '1b55ec92-0000-4000-8000-000000000002';

// 照 agy 真库的表结构造一份（只取用到的列）
function makeSummaryDb(dataDir, rows) {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'conversation_summaries.db'));
  db.exec('CREATE TABLE conversation_summaries (conversation_id text PRIMARY KEY, project_id text NOT NULL DEFAULT "", workspace_uris text NOT NULL DEFAULT "")');
  const ins = db.prepare('INSERT INTO conversation_summaries (conversation_id, project_id, workspace_uris) VALUES (?, ?, ?)');
  for (const r of rows) ins.run(...r);
  db.close();
}

test('对话根：主机落主目录（仓库外），成员落自己的数据目录；铸出的目录在根内', () => {
  const prev = process.env.AGY_STANDALONE_ROOT;
  delete process.env.AGY_STANDALONE_ROOT;
  try {
    assert.equal(standaloneRoot({ kind: 'admin' }), path.join(os.homedir(), '.bridge-agy-chats'));
    const member = { kind: 'user', dataDir: path.join(tmp, 'u1', '.bridge'), cwd: path.join(tmp, 'u1') };
    assert.equal(standaloneRoot(member), path.join(tmp, 'u1', '.bridge', 'agy-chats'));
    const dir = mintStandaloneDir(member);
    assert.ok(statSync(dir).isDirectory());
    assert.ok(isStandaloneCwd(member, dir));
    assert.ok(!isStandaloneCwd(member, standaloneRoot(member)), '根本身不算某条对话的目录');
    assert.ok(!isStandaloneCwd(member, path.join(tmp, 'u1', 'proj')));
    assert.ok(!isStandaloneCwd(member, ''));
  } finally {
    if (prev === undefined) delete process.env.AGY_STANDALONE_ROOT; else process.env.AGY_STANDALONE_ROOT = prev;
  }
});

test('官方对话：只认摘要库里 project_id = outside-of-project 的；工作目录取 brain/<id>/scratch', () => {
  const cliDir = path.join(tmp, 'gem', 'antigravity-cli');
  const deskDir = path.join(tmp, 'gem', 'antigravity');
  makeSummaryDb(cliDir, [[CLI, 'default-cli-project', '["file:///E:/x"]']]);
  makeSummaryDb(deskDir, [
    [OFFICIAL, OUTSIDE_OF_PROJECT, ''],
    [IN_PROJECT, '00c7dd73-4828-4417-be5d-7c52134868c2', '["file:///d%3A/Notes"]'],
  ]);
  const dirs = [cliDir, deskDir];
  const ctx = { kind: 'admin' };
  assert.deepEqual([...outsideProjectIds(ctx, dirs)], [OFFICIAL]);
  assert.equal(officialScratchDir(ctx, OFFICIAL, dirs), '', 'scratch 目录不在就回空');
  const scratch = path.join(deskDir, 'brain', OFFICIAL, 'scratch');
  mkdirSync(scratch, { recursive: true });
  assert.equal(officialScratchDir(ctx, OFFICIAL, dirs), scratch);
  assert.equal(officialScratchDir(ctx, IN_PROJECT, dirs), '');
  assert.equal(officialScratchDir(ctx, '../../etc', dirs), '');
  assert.ok(isStandaloneSession(ctx, OFFICIAL, '', outsideProjectIds(ctx, dirs)));
  assert.ok(!isStandaloneSession(ctx, CLI, 'E:\\x', outsideProjectIds(ctx, dirs)));
  // 库不存在、表结构不对：当作没有
  assert.equal(outsideProjectIds(ctx, [path.join(tmp, 'nope')]).size, 0);
});

test('filterAgySessionList：对话打 standalone、不挂项目；官方对话没有 cwd 也认得出', () => {
  const root = path.join(tmp, 'chats');
  const chatDir = path.join(root, 'aaaa-bbbb');
  const raw = [
    { sessionId: OFFICIAL, cwd: '', title: 'Chinese Greeting', updatedAt: '2026-12-07T03:42:02Z' },
    { sessionId: 'b0000000-0000-4000-8000-000000000003', cwd: chatDir, title: '对话甲', updatedAt: '2026-12-07T03:00:00Z' },
    { sessionId: CLI, cwd: 'D:\\Notes\\bridge build', title: '项目里的', updatedAt: '2026-12-07T02:00:00Z' },
    { sessionId: 'c0000000-0000-4000-8000-000000000004', cwd: '', title: '旧的无目录会话', updatedAt: '2026-07-17T00:00:00Z' },
  ];
  const { sessions } = filterAgySessionList(raw, {
    platform: 'win32',
    standaloneIds: new Set([OFFICIAL]),
    isStandaloneDir: (p) => p.toLowerCase().startsWith(root.toLowerCase() + path.sep),
  });
  const by = Object.fromEntries(sessions.map((s) => [s.title, s]));
  assert.equal(by['Chinese Greeting'].standalone, true);
  assert.equal(by['对话甲'].standalone, true);
  assert.equal(by['对话甲'].projectName, '', '对话不拿临时目录名当项目名');
  assert.equal(by['对话甲'].projectId, null);
  assert.equal(by['项目里的'].standalone, undefined);
  assert.equal(by['旧的无目录会话'].standalone, undefined, '没有 cwd 的旧会话不算对话，仍归「其他」');
  assert.ok(existsSync(tmp));
});
