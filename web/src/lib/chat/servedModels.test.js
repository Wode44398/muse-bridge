import test from 'node:test';
import assert from 'node:assert/strict';
import { fillServedModels } from './servedModels.js';

const msg = (...tools) => ({ role: 'assistant', segments: [{ kind: 'text', md: 'x' }, { kind: 'tools', tools }] });
const wf = (id, ...agents) => ({ id, name: 'Workflow', task: { model: '', progress: [{ type: 'workflow_phase', index: 1 }, ...agents] } });
const one = (id, task) => ({ id, name: 'Agent', task: { progress: [], ...task } });
const row = (agentId, model, servedModel) => ({ type: 'workflow_agent', agentId, model, state: 'done', ...(servedModel ? { servedModel } : {}) });

test('直播时没读到的实际型号，对账时补进工作流各路与单个 Agent', () => {
  const have = [msg(wf('t1', row('a', 'swap-1'), row('b', 'quick-mini')), one('t2', { model: 'swap-1' }))];
  const a = have[0].segments[1].tools[0].task.progress[2];
  const next = [msg(wf('t1', row('a', 'swap-1', 'other-large-2'), row('b', 'quick-mini')), one('t2', { model: 'swap-1', servedModel: 'other-large-2' }))];
  assert.equal(fillServedModels(have, next, 1), true);
  const [w, g] = have[0].segments[1].tools;
  assert.deepEqual(w.task.progress.map((e) => e.servedModel || ''), ['', 'other-large-2', '']);
  assert.equal(w.task.progress[2], a);   // 没补到的那一路还是原对象
  assert.equal(g.task.servedModel, 'other-large-2');
  assert.equal(fillServedModels(have, next, 1), false);   // 补过就不再算改动
});

test('已经有的不覆盖，对不上的、超出前 n 条的不动', () => {
  const have = [msg(wf('t1', row('a', 'swap-1', 'first')), one('t2', { model: 'm', servedModel: 'first' })), msg(one('t3', { model: 'm' }))];
  const next = [msg(wf('t1', row('a', 'swap-1', 'later'), row('z', 'm', 'later')), one('t2', { model: 'm', servedModel: 'later' }), one('t9', { servedModel: 'later' })), msg(one('t3', { model: 'm', servedModel: 'later' }))];
  const before = structuredClone(have);
  assert.equal(fillServedModels(have, next, 1), false);
  assert.deepEqual(have, before);
});

test('没有任务的消息、缺字段的旧记录都不出错', () => {
  const have = [{ role: 'user', text: 'u' }, msg({ id: 't1', name: 'Read' }), msg({ id: 't2', name: 'Agent', task: {} })];
  const next = [{ role: 'user', text: 'u' }, msg({ id: 't1', name: 'Read' }), msg({ id: 't2', name: 'Agent', task: { progress: [null, row('a', 'm', 'n')] } })];
  assert.equal(fillServedModels(have, next, 3), false);
});
