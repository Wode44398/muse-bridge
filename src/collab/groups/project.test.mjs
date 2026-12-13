// 项目模式适配：只认 Claude 的项目对话；暂停、项目说明、讨论串「已解决」现读 claude-project-mode.json。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'collab-groups-project-'));
process.env.BRIDGE_DATA_ROOT = path.join(tmp, 'root');
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const { recordChatPrefs } = await import('../../runtime/chat-prefs.mjs');
const { updateProject } = await import('../../runtime/project-mode.mjs');
const { projectInfo, isProjectPlanner } = await import('./project.mjs');

const ctx = { kind: 'admin', key: 'admin', dataDir: path.join(tmp, 'data') };
const PP = 'abababab-0000-4000-8000-000000000001';
const T1 = 'cdcdcdcd-0000-4000-8000-000000000001';
const PLAIN = 'efefefef-0000-4000-8000-000000000001';

test('只认 Claude 的项目对话；别家、普通会话、没有 id 都不是', () => {
  recordChatPrefs(ctx, PP, { shape: 'project' });
  recordChatPrefs(ctx, PLAIN, { model: 'x' });
  assert.equal(isProjectPlanner(ctx, 'claude', PP), true);
  assert.equal(isProjectPlanner(ctx, undefined, PP), true, '缺省按 Claude');
  assert.equal(isProjectPlanner(ctx, 'agy', PP), false);
  assert.equal(isProjectPlanner(ctx, 'claude', PLAIN), false);
  assert.equal(isProjectPlanner(ctx, 'claude', ''), false);
  assert.equal(projectInfo(ctx, 'claude', PLAIN), null);
});

test('projectInfo：暂停、项目说明、讨论串已解决现读', () => {
  assert.deepEqual(projectInfo(ctx, 'claude', PP), { paused: false, instructions: '', resolved: {} });
  updateProject(ctx, PP, { instructions: '只改 web/', paused: true, resolve: { id: T1, value: true } });
  assert.deepEqual(projectInfo(ctx, 'claude', PP), { paused: true, instructions: '只改 web/', resolved: { [T1]: true } });
});
