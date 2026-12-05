// 重放缓冲的任务进度折叠（gen-fold.mjs）：前端重放折叠后的缓冲，与逐条重放全部原始事件，任务状态必须一致；
// 直播订阅者仍收到逐条原始事件；缓冲体积不再随快照条数线性涨。
import test from 'node:test';
import assert from 'node:assert/strict';
import { genEmit, genSubscribe } from './gen.mjs';
import { mergeSnapshot } from './gen-fold.mjs';
import { mergeProgress, usageOf, settleProgress, normTaskStatus } from '../../web/src/lib/taskModel.js';

// 前端 chat/events.js 里 task_* 分支的精简复刻（只管任务状态，够对拍用）
function clientReplay(events) {
  const tasks = new Map();
  for (const ev of events) {
    if (ev.type === 'task_start') {
      tasks.set(ev.taskId, { taskId: ev.taskId, description: ev.description, status: 'running', startedAt: ev.at, progress: [], step: '', summary: '', lastTool: '', usage: null });
    } else if (ev.type === 'task_progress') {
      const t = tasks.get(ev.taskId); if (!t) continue;
      if (ev.usage) t.usage = usageOf(ev.usage);
      if (ev.lastTool) t.lastTool = ev.lastTool;
      if (ev.summary) t.summary = ev.summary;
      if (ev.description) { if (!t.description || t.description === t.taskId) t.description = ev.description; else t.step = ev.description; }
      if (Array.isArray(ev.progress)) t.progress = mergeProgress(t.progress, ev.progress, ev.at);
    } else if (ev.type === 'task_update') {
      const t = tasks.get(ev.taskId); if (t && ev.status) t.status = ev.status;
    } else if (ev.type === 'task_done') {
      const t = tasks.get(ev.taskId); if (!t) continue;
      t.status = normTaskStatus(ev.status);
      if (Array.isArray(ev.progress) && ev.progress.length) t.progress = mergeProgress(t.progress, ev.progress, ev.at);
      if (t.progress.length) t.progress = settleProgress(t.progress, t.status);
    }
  }
  return Object.fromEntries(tasks);
}

const newGen = () => ({ events: [], subscribers: new Set() });
const fakeRes = () => { const got = []; return { got, writableEnded: false, write(s) { got.push(JSON.parse(s.slice(6))); }, on() {} }; };

// 一个工作流：agent 陆续出现（先排队 start 再 progress 再 done；有的不带上游 startedAt），中间夹着别的事件
function workflowStream() {
  const evs = [{ type: 'task_start', taskId: 'wf', toolUseId: 'tu1', taskType: 'local_workflow', description: 'demo', at: 1000 }];
  const agents = [];
  let at = 1000;
  for (let step = 0; step < 60; step++) {
    at += 500;
    if (step % 3 === 0) agents.push({ type: 'workflow_agent', index: agents.length, label: `a${agents.length}`, state: 'start', ...(agents.length % 2 ? { startedAt: at - 7 } : {}) });
    for (const a of agents) {
      if (a.state === 'start' && step % 2 === 0) a.state = 'progress';
      else if (a.state === 'progress' && (step + a.index) % 7 === 0) a.state = 'done';
    }
    const snap = [{ type: 'workflow_phase', index: 0, title: 'p0' }, ...agents.map((a) => ({ ...a, lastProgressAt: at }))];
    evs.push({
      type: 'task_progress', taskId: 'wf', toolUseId: 'tu1', description: `step ${step}`,
      lastTool: step % 4 ? '' : 'Read', summary: step % 5 ? '' : `s${step}`,
      usage: step % 6 ? null : { tokens: step * 10, toolUses: step, ms: at - 1000 },
      progress: step === 30 ? snap.slice(0, 3) : snap,   // 偶尔一条不全的快照：旧记录要保留
      at,
    });
    if (step === 10) evs.push({ type: 'text', text: '在跑' });
    if (step === 20) evs.push({ type: 'task_update', taskId: 'wf', status: 'paused', at });
    if (step === 21) evs.push({ type: 'task_update', taskId: 'wf', status: 'running', at });
    if (step === 25) evs.push({ type: 'task_start', taskId: 'ag', toolUseId: 'tu2', taskType: 'local_agent', description: '查资料', at });
    if (step > 25 && step < 40) evs.push({ type: 'task_progress', taskId: 'ag', toolUseId: 'tu2', description: '查资料', lastTool: step % 2 ? 'Grep' : '', summary: step === 30 ? '在翻代码' : '', usage: { tokens: step }, at });
  }
  evs.push({ type: 'task_done', taskId: 'ag', status: 'completed', at: at + 1 });
  return evs;
}

test('折叠后的缓冲重放 = 逐条重放原始事件（工作流 + 普通 agent，夹着 update / done / 文本）', () => {
  const raw = workflowStream();
  const gen = newGen();
  for (const ev of raw) genEmit(gen, ev);
  assert.deepEqual(clientReplay(gen.events), clientReplay(raw));
  // 每个任务只剩一条 task_progress
  assert.equal(gen.events.filter((e) => e.type === 'task_progress' && e.taskId === 'wf').length, 1);
  assert.equal(gen.events.filter((e) => e.type === 'task_progress' && e.taskId === 'ag').length, 1);
});

test('折叠不挪动与其它事件的先后：最新那条 progress 留在它原来的位置', () => {
  const gen = newGen();
  genEmit(gen, { type: 'task_start', taskId: 't', toolUseId: 'u', at: 1 });
  genEmit(gen, { type: 'task_progress', taskId: 't', summary: 'a', at: 2 });
  genEmit(gen, { type: 'task_update', taskId: 't', status: 'paused', at: 3 });
  genEmit(gen, { type: 'task_progress', taskId: 't', at: 4 });
  genEmit(gen, { type: 'task_done', taskId: 't', status: 'completed', at: 5 });
  assert.deepEqual(gen.events.map((e) => e.type), ['task_start', 'task_update', 'task_progress', 'task_done']);
  assert.equal(gen.events[2].summary, 'a');   // 旧条的摘要折进来了
});

test('直播订阅者照收逐条原始事件；缓冲大小不随快照条数涨', () => {
  const raw = workflowStream();
  const gen = newGen();
  const res = fakeRes();
  genSubscribe(gen, res);
  for (const ev of raw) genEmit(gen, ev);
  assert.deepEqual(res.got, raw.map((e) => JSON.parse(JSON.stringify(e))));
  const rawBytes = JSON.stringify(raw).length;
  const bufBytes = JSON.stringify(gen.events).length;
  assert.ok(bufBytes * 10 < rawBytes, `缓冲 ${bufBytes}B 应远小于原始 ${rawBytes}B`);
});

test('被别处从缓冲里删掉的上一条：当第一条处理，不误删别的事件', () => {
  const gen = newGen();
  genEmit(gen, { type: 'task_progress', taskId: 't', summary: 'old', at: 1 });
  gen.events = gen.events.filter((e) => e.type !== 'task_progress');   // 例：phone-control / visualize 那种 filter 重建数组
  genEmit(gen, { type: 'text', text: 'x' });
  genEmit(gen, { type: 'task_progress', taskId: 't', at: 2 });
  assert.deepEqual(gen.events.map((e) => e.type), ['text', 'task_progress']);
  assert.equal(gen.events[1].summary, undefined);
});

test('mergeSnapshot 与前端 mergeProgress 同口径', () => {
  const a = [{ type: 'workflow_agent', index: 0, state: 'start' }, { type: 'workflow_phase', index: 0 }];
  const b = [{ type: 'workflow_agent', index: 0, state: 'progress' }, { type: 'workflow_agent', index: 1, state: 'progress', startedAt: 5 }];
  const c = [{ type: 'workflow_agent', index: 0, state: 'done' }];
  let s = mergeSnapshot(null, a, 10); let f = mergeProgress([], a, 10);
  assert.deepEqual(s, f);
  s = mergeSnapshot(s, b, 20); f = mergeProgress(f, b, 20);
  assert.deepEqual(s, f);
  s = mergeSnapshot(s, c, 30); f = mergeProgress(f, c, 30);
  assert.deepEqual(s, f);
  assert.equal(s[0].startedAt, 20);
});
