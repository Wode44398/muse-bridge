// Antigravity 协作驱动：给定假 gen，live 的字段齐全（cwd、等人的卡、最近一步、型号、标题、后台唤醒来源）；没开 agy 的身份看不到。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setCurrentGen, clearCurrentGenIfMatches } from '@bridge/core/runtime/gen.mjs';
import { normRun } from '@bridge/core/collab/presence.mjs';
import { recordStep } from '@bridge/core/collab/step.mjs';
import { agyCollabDriver } from './collab.mjs';
import { agyGenKey } from './presence.mjs';
import { noteSessionMeta } from './sessions.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'agy-collab-'));
test.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

const FIELDS = ['ref', 'agent', 'sessionId', 'title', 'userText', 'cwd', 'ws', 'startedAt', 'state', 'need', 'step', 'bg', 'subagents', 'source', 'model'];

test('live：假 gen → 字段齐全；审批卡 → needs-you；标题取侧车表；型号取 gen', () => {
  const key = 'u:agyt';
  const ctx = { kind: 'user', key, allowAgy: true, agents: ['agy'], agyDir: path.join(tmp, 'agy') };
  noteSessionMeta(ctx.agyDir, 'agy-s1', { title: 'agy 起的标题', cwd: 'E:/w/repo' });
  const g = {
    agent: 'agy', sessionId: 'agy-s1', cwd: 'E:/w/repo', projectId: 'p1', userText: '修一下构建', startedAt: 7, done: false,
    pendingPermission: null, pendingPermissions: [{ requestId: 'r1', toolCall: { name: 'run_command', title: 'Run npm test' } }], pendingQuestion: null,
    collabModel: 'gemini-x',
  };
  const wake = { agent: 'agy', sessionId: null, cwd: 'E:/w/other', userText: '', startedAt: 9, done: false, pendingPermissions: [], backgroundWake: true };
  setCurrentGen(agyGenKey(key), g);
  setCurrentGen(agyGenKey(key), wake);
  recordStep(g, 'tool', 'Read file', key);
  try {
    const runs = agyCollabDriver.live(ctx).map((r) => normRun('agy', r));
    assert.equal(runs.length, 2);
    for (const r of runs) assert.deepEqual(Object.keys(r), FIELDS);
    const [a, b] = runs;
    assert.equal(a.ref, 'agy:agy-s1');
    assert.equal(a.title, 'agy 起的标题');
    assert.equal(a.cwd, 'E:/w/repo');
    assert.equal(a.state, 'needs-you');
    // 内核的 normRun 收下 need.obj / need.tool（前端落地方案 S3）之后多一个 tool（这张卡的参数里没有命令，不带 obj）
    const { tool, ...need } = a.need;
    assert.deepEqual(need, { kind: 'permission', text: 'Run npm test', id: 'r1' });
    if (tool !== undefined) assert.equal(tool, 'run_command');
    assert.equal(a.step.text, 'Read file');
    assert.equal(a.model, 'gemini-x');
    assert.equal(b.ref, 'agy:new:9');
    assert.equal(b.source, 'wake');
    assert.equal(b.state, 'running');
    assert.equal(agyCollabDriver.sessionCwd(ctx, 'agy-s1'), 'E:/w/repo');
    assert.deepEqual(agyCollabDriver.live({ ...ctx, allowAgy: false }), [], '没开 agy 看不到');
    assert.deepEqual(agyCollabDriver.live({ ...ctx, key: 'u:else' }), [], '别的账号看不到');
  } finally {
    clearCurrentGenIfMatches(agyGenKey(key), g); clearCurrentGenIfMatches(agyGenKey(key), wake);
  }
});

test('projects：读这个身份的 agy 项目表（没有文件就是空表）', () => {
  assert.deepEqual(agyCollabDriver.projects({ allowAgy: true, agyProjects: path.join(tmp, 'none.json') }), []);
});

test('会话元数据：一次汇总（同一个作用域）只读一遍文件；换个作用域（下次汇总）读到新的；不给作用域照旧逐个读', () => {
  const key = 'u:agy-scope';
  const ctx = { kind: 'user', key, allowAgy: true, agents: ['agy'], agyDir: path.join(tmp, 'agy-scope') };
  noteSessionMeta(ctx.agyDir, 'sc-1', { title: '第一版', cwd: 'E:/w/one' });
  noteSessionMeta(ctx.agyDir, 'sc-2', { title: '另一个', cwd: 'E:/w/two' });
  const g = { agent: 'agy', sessionId: 'sc-1', cwd: '', userText: 'x', startedAt: 1, done: false, pendingPermissions: [] };
  setCurrentGen(agyGenKey(key), g);
  try {
    const scope = new Map();
    assert.equal(agyCollabDriver.live(ctx, scope)[0].title, '第一版');
    noteSessionMeta(ctx.agyDir, 'sc-1', { title: '第二版' });
    noteSessionMeta(ctx.agyDir, 'sc-2', { cwd: 'E:/w/two-moved' });
    assert.equal(agyCollabDriver.live(ctx, scope)[0].title, '第一版', '同一次汇总：不再读盘');
    assert.equal(path.normalize(agyCollabDriver.sessionCwd(ctx, 'sc-2', scope)), path.normalize('E:/w/two'), '同一次汇总里 sessionCwd 也用那一份');
    assert.equal(scope.size, 1, '整张表只放了一份');
    assert.equal(agyCollabDriver.live(ctx, new Map())[0].title, '第二版', '下次汇总：读到新的');
    assert.equal(agyCollabDriver.live(ctx)[0].title, '第二版', '不给作用域');
    assert.equal(path.normalize(agyCollabDriver.sessionCwd(ctx, 'sc-2')), path.normalize('E:/w/two-moved'), '不给作用域：照旧现读');
  } finally { clearCurrentGenIfMatches(agyGenKey(key), g); }
});

test('前端第二批 S2：在跑表与驱动 title() 的标题次序——用户改的名字 > 派活时起的标题 > agy 自己起的', () => {
  const key = 'u:agy-family-title';
  const ctx = { kind: 'user', key, allowAgy: true, agents: ['agy'], agyDir: path.join(tmp, 'agy-family-title') };
  noteSessionMeta(ctx.agyDir, 'ft-1', { title: 'Own English Title', cwd: 'E:/w/one' });
  const g = { agent: 'agy', sessionId: 'ft-1', cwd: '', userText: 'x', startedAt: 1, done: false, pendingPermissions: [] };
  setCurrentGen(agyGenKey(key), g);
  try {
    assert.equal(agyCollabDriver.live(ctx)[0].title, 'Own English Title');
    assert.equal(agyCollabDriver.title(ctx, 'ft-1'), 'Own English Title');
    noteSessionMeta(ctx.agyDir, 'ft-1', { familyTitle: '查一下依赖' });
    noteSessionMeta(ctx.agyDir, 'ft-1', { title: 'Another English Title' });   // agy 这一轮又起了个名字
    assert.equal(agyCollabDriver.live(ctx)[0].title, '查一下依赖');
    assert.equal(agyCollabDriver.title(ctx, 'ft-1'), '查一下依赖');
    noteSessionMeta(ctx.agyDir, 'ft-1', { customTitle: '我改的名字' });
    assert.equal(agyCollabDriver.live(ctx)[0].title, '我改的名字');
    assert.equal(agyCollabDriver.title(ctx, 'ft-1'), '我改的名字');
  } finally { clearCurrentGenIfMatches(agyGenKey(key), g); }
});

test('pathMoved：工作目录整体挪了，侧车表里落在里面的会话目录与附加目录平移、更新时刻不动；别处与删掉的墓碑不碰', async () => {
  const { readSessionMetaMap, markSessionDeleted } = await import('./sessions.mjs');
  const ctx = { kind: 'user', key: 'u:agymv', allowAgy: true, agents: ['agy'], agyDir: path.join(tmp, 'agy-move') };
  const from = path.join(tmp, 'quick', 'bucket'), to = path.join(tmp, 'saved', 'three-js');
  noteSessionMeta(ctx.agyDir, 'agy-m1', { cwd: from, additionalDirectories: [path.join(from, 'lab'), path.join(tmp, 'other')], updatedAt: '2026-12-10T00:00:00.000Z' });
  noteSessionMeta(ctx.agyDir, 'agy-m2', { cwd: path.join(tmp, 'other'), updatedAt: '2026-12-10T00:00:00.000Z' });
  noteSessionMeta(ctx.agyDir, 'agy-m3', { cwd: from });
  markSessionDeleted(ctx.agyDir, 'agy-m3');
  assert.equal(agyCollabDriver.pathMoved(ctx, from, to), 1);
  const m = readSessionMetaMap(ctx.agyDir);
  assert.equal(path.resolve(m['agy-m1'].cwd), path.resolve(to));
  assert.deepEqual(m['agy-m1'].additionalDirectories.map((d) => path.resolve(d)), [path.join(to, 'lab'), path.join(tmp, 'other')].map((d) => path.resolve(d)));
  assert.equal(m['agy-m1'].updatedAt, '2026-12-10T00:00:00.000Z');
  assert.equal(path.resolve(m['agy-m2'].cwd), path.resolve(path.join(tmp, 'other')));
  assert.equal(agyCollabDriver.pathMoved(ctx, from, to), 0, '幂等');
  assert.equal(agyCollabDriver.pathMoved({ ...ctx, agyDir: '' }, from, to), 0);
});
