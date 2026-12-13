// 记忆卡的树工具（memoryTree.js）里共用记忆那一组：「谁改的」的归一、读屏那一句、卡头的最近改动、
// 共用记忆接口 → 卡的数据、on:false 的说明、总线 collab.memory 是不是这张卡的。界面语言在 node 里是中文（t 原样返回）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { editOf, editSay, latestChange, sharedData, offReason, OFF_IN_SPACE, memoryEventHits, sharedGate, panelAsk, staleProbes, inSharedSpace } from './memoryTree.js';

test('editOf：四家 → agent；user → user；null / 认不出的值 → unknown（不算确定）', () => {
  assert.deepEqual(editOf({ by: 'claude', at: 5, session: 'claude:s1', sure: true, via: 'hook', claimed: '' }),
    { who: 'agent', agent: 'claude', sure: true, at: 5, session: 'claude:s1', via: 'hook' });
  assert.deepEqual(editOf({ by: 'codex', at: 7, sure: false, via: 'turn' }),
    { who: 'agent', agent: 'codex', sure: false, at: 7, session: '', via: 'turn' });
  assert.equal(editOf({ by: 'user', at: 1, sure: true, via: 'save' }).who, 'user');
  assert.equal(editOf({ by: 'user', at: 1, sure: true }).sure, true);
  const u = editOf({ by: null, at: 3, sure: false });
  assert.equal(u.who, 'unknown'); assert.equal(u.agent, ''); assert.equal(u.sure, false);
  // 服务端只会给四家 / user / null；万一来个别的名字（比如文件自称的 kimi）也按认不出画，哪怕标着确定
  assert.deepEqual([editOf({ by: 'kimi', sure: true }).who, editOf({ by: 'kimi', sure: true }).sure], ['unknown', false]);
  // sure 只认真值 true
  assert.equal(editOf({ by: 'agy', sure: 1 }).sure, false);
  assert.equal(editOf(null), null);
  assert.equal(editOf(undefined), null);
  assert.equal(editOf('claude'), null);
});

test('editSay：确定的写名字、不确定的写「可能是」、用户写「用户」、认不出写「来源不明」', () => {
  assert.equal(editSay(editOf({ by: 'claude', sure: true })), 'Claude');
  assert.equal(editSay(editOf({ by: 'agy', sure: false })), '可能是 Antigravity');
  assert.equal(editSay(editOf({ by: 'dimensio', sure: true })), 'dimensio');
  assert.equal(editSay(editOf({ by: 'user', sure: true })), '用户');
  assert.equal(editSay(editOf({ by: 'user', sure: false })), '可能是 用户');
  assert.equal(editSay(editOf({ by: null, sure: false })), '来源不明');
  assert.equal(editSay(null), '');
  // 不出现口头话
  for (const s of ['claude', 'codex', 'user', null].map((by) => editSay(editOf({ by, sure: false })))) assert.doesNotMatch(s, /了|在跑|等你|搞|一下/);
});

test('latestChange：带上那一篇的标签；图里没有或删掉的标成 gone（点不开）', () => {
  const files = { 'feedback_a.md': { label: '维护者偏好 A' }, 'sub/b.md': { label: 'B 篇' } };
  const a = latestChange({ file: 'feedback_a.md', op: 'modify', by: 'claude', at: 10, sure: true }, files);
  assert.deepEqual([a.who, a.agent, a.sure, a.label, a.gone, a.op, a.at], ['agent', 'claude', true, '维护者偏好 A', false, 'modify', 10]);
  const d = latestChange({ file: 'sub/b.md', op: 'delete', by: null, at: 11, sure: false }, files);
  assert.deepEqual([d.who, d.gone, d.label], ['unknown', true, 'B 篇']);
  const g = latestChange({ file: 'sub/gone_note.md', op: 'rename', by: 'codex', at: 12, sure: false }, files);
  assert.deepEqual([g.gone, g.label], [true, 'gone_note']);
  assert.equal(latestChange(null, files), null);
  assert.equal(latestChange({ by: 'claude', at: 1 }, files), null);
});

test('sharedData：on:true 换成卡的数据形状（和 /api/claude/memory 在空间里回的一样，source=collab）', () => {
  const graph = { tree: { id: 'MEMORY.md', kind: 'file', ref: 'MEMORY.md', children: [] }, files: {}, links: [], stats: {} };
  const d = sharedData({ on: true, space: { path: 'D:/proj', since: 1 }, dir: 'D:/proj/.bridge-memory', source: 'pinned', exists: true, inGit: false, graph, latest: { file: 'a.md' }, audit: null, rev: 42 });
  assert.deepEqual(d, { dir: 'D:/proj/.bridge-memory', source: 'collab', memorySource: 'pinned', base: 'D:/proj', exists: true, graph, collab: { path: 'D:/proj' }, latest: { file: 'a.md' }, rev: 42 });
  // 目录还不存在：graph 为 null、exists 为假（卡上显示「共用记忆目录为空」）
  const e = sharedData({ on: true, space: { path: 'D:/p' }, dir: 'D:/p/m', exists: false, graph: null, latest: null, rev: 0 });
  assert.deepEqual([e.exists, e.graph, e.rev, e.latest], [false, null, 0, null]);
});

test('sharedData：on:false 带上原因与空间（卡上说明是什么情况）', () => {
  assert.deepEqual(sharedData({ on: false, reason: 'conflict', space: { path: 'D:/x' } }),
    { off: 'conflict', dir: '', base: '', exists: false, graph: null, collab: { path: 'D:/x' } });
  assert.equal(sharedData({ on: false, reason: 'none' }).off, 'none');
  assert.equal(sharedData({ on: false }).collab, null);
  assert.equal(sharedData(null).off, 'none');
});

test('offReason：四种原因各一句中性说明；OFF_IN_SPACE 是「在空间里、只是此刻用不了」那三种', () => {
  const all = ['pending', 'conflict', 'boundary', 'none'].map(offReason);
  assert.equal(new Set(all).size, 4);
  for (const s of all) { assert.ok(s.length > 0); assert.doesNotMatch(s, /了|在跑|等你|搞|一下/); }
  assert.equal(offReason('whatever'), offReason('none'));
  assert.deepEqual([...OFF_IN_SPACE].sort(), ['boundary', 'conflict', 'pending']);
});

test('memoryEventHits：记忆目录或空间对得上才算；路径不分斜杠方向、大小写、尾斜杠；旧的 rev 不算', () => {
  const ev = { type: 'collab.memory', ws: 'd:/proj', dir: 'D:/proj/.bridge-memory', rev: 9, changes: [{ file: 'a.md', op: 'modify', by: 'claude', sure: true }] };
  assert.equal(memoryEventHits(ev, { dir: 'D:\\proj\\.bridge-memory\\' }), true);
  assert.equal(memoryEventHits(ev, { space: 'D:\\Proj' }), true);
  assert.equal(memoryEventHits(ev, { dir: 'D:/other/memory', space: 'D:/other' }), false);
  assert.equal(memoryEventHits(ev, {}), false);
  assert.equal(memoryEventHits(ev, { space: 'd:/proj', rev: 9 }), false);    // 同一次已经拉过
  assert.equal(memoryEventHits(ev, { space: 'd:/proj', rev: 12 }), false);   // 卡上的比它还新
  assert.equal(memoryEventHits(ev, { space: 'd:/proj', rev: 8 }), true);
  assert.equal(memoryEventHits({ ...ev, rev: 0 }, { space: 'd:/proj', rev: 8 }), true);   // 事件不带 rev：照拉
  assert.equal(memoryEventHits({ ...ev, type: 'collab.space' }, { space: 'd:/proj' }), false);
  assert.equal(memoryEventHits(null, { space: 'd:/proj' }), false);
});

test('inSharedSpace：on:true 或「在空间里、此刻用不了」算在；none、出错、空的不算', () => {
  assert.equal(inSharedSpace({ on: true }), true);
  for (const reason of ['pending', 'conflict', 'boundary']) assert.equal(inSharedSpace({ on: false, reason, space: { path: 'D:/x' } }), true);
  assert.equal(inSharedSpace({ on: false, reason: 'none' }), false);
  assert.equal(inSharedSpace({ on: false }), false);
  assert.equal(inSharedSpace(null), false);
});

test('sharedGate：总览没到就等（不摆、不问）；按前缀在空间里就摆；不在时只有 worktree 且有空间才问', () => {
  const R = { ready: true, on: true };
  // 总览没到（冷启动、老服务端、接口被挡回来）：不摆、不问——不管别的怎么说
  assert.deepEqual(sharedGate({}), { show: false, ask: false });
  assert.deepEqual(sharedGate({ ready: false, on: true, inSpace: true, worktree: true, anySpace: true }), { show: false, ask: false });
  // 拿到过总览、身份没有协作功能
  assert.deepEqual(sharedGate({ ready: true, on: false, inSpace: true }), { show: false, ask: false });
  // 按前缀在空间里：摆，不问
  assert.deepEqual(sharedGate({ ...R, inSpace: true }), { show: true, ask: false });
  // 不在任何空间的路径下、也不是 worktree：不摆、不问（协作空间外的普通目录一个请求都不多）
  assert.deepEqual(sharedGate({ ...R, anySpace: true }), { show: false, ask: false });
  // worktree 但这个身份一个协作空间都没有：不问
  assert.deepEqual(sharedGate({ ...R, worktree: true }), { show: false, ask: false });
  // worktree、有空间：问；问到了按服务端的（在 / 不在都缓存）
  assert.deepEqual(sharedGate({ ...R, worktree: true, anySpace: true }), { show: false, ask: true });
  assert.deepEqual(sharedGate({ ...R, worktree: true, anySpace: true, probed: true }), { show: true, ask: false });
  assert.deepEqual(sharedGate({ ...R, worktree: true, anySpace: true, probed: false }), { show: false, ask: false });
});

test('panelAsk：协作空间外的 Claude 卡不旁路问；总览没到等它到；回包是 collab 就问', () => {
  const R = { ready: true, on: true, anySpace: true };
  // 协作空间外的 Claude 卡：总览没到、到了说不在、老服务端、worktree——都不问（只发 /api/claude/memory 一个请求）
  assert.equal(panelAsk({ src: 'claude', dataSource: 'local' }), false, '总览没到：等');
  assert.equal(panelAsk({ src: 'claude', dataSource: 'user', ...R }), false, '总览说不在');
  assert.equal(panelAsk({ src: 'claude', dataSource: 'local', ready: true, on: false }), false, '身份没有协作功能');
  assert.equal(panelAsk({ src: 'claude', dataSource: 'local', ...R, worktree: true }), false, 'Claude 来源不为 worktree 多问');
  // 协作空间里：回包是 collab（服务端认定，不等总览）、或总览按前缀判在
  assert.equal(panelAsk({ src: 'claude', dataSource: 'collab' }), true);
  assert.equal(panelAsk({ src: 'claude', dataSource: 'local', ...R, inSpace: true }), true, '在空间里但回包不是 collab（目录没定下 / 冲突）：问来卡头那句说明');
  // dimensio 来源：按前缀在空间里、或 worktree 且有空间才问
  assert.equal(panelAsk({ src: 'dimensio', dataSource: 'dimensio', ...R, inSpace: true }), true);
  assert.equal(panelAsk({ src: 'dimensio', dataSource: 'dimensio', ...R, worktree: true }), true);
  assert.equal(panelAsk({ src: 'dimensio', dataSource: 'dimensio', ...R, anySpace: false, worktree: true }), false);
  assert.equal(panelAsk({ src: 'dimensio', dataSource: 'dimensio', ...R }), false);
  assert.equal(panelAsk({ src: 'dimensio', dataSource: 'dimensio', inSpace: true }), false, '总览没到：等');
  // 看的是别的目录、接口不存在、共用来源自己就拉：都不旁路问
  assert.equal(panelAsk({ src: 'claude', dataSource: 'collab', pick: true }), false);
  assert.equal(panelAsk({ src: 'claude', dataSource: 'collab', gone: true }), false);
  assert.equal(panelAsk({ src: 'collab', ...R, inSpace: true }), false);
});

test('staleProbes：collab.space 只丢和这个空间有关的缓存，别的结论留着', () => {
  const cache = {
    'D:/proj/sub': { in: true, space: 'D:/proj' },          // 在这个空间的路径下
    'D:/wt/proj-feature': { in: true, space: 'D:/proj' },   // worktree，服务端说归 D:/proj
    'D:/wt/other-feature': { in: true, space: 'D:/other' }, // worktree，归别的空间
    'D:/wt/lonely': { in: false, space: '' },               // worktree，服务端说不在
    'E:/plain': { in: false, space: '' },
  };
  // 关掉 D:/proj：它路径下的、归它的丢掉；归别的空间的、「不在」的都留着（关掉一个空间不会让谁变成在）
  assert.deepEqual(staleProbes(cache, { type: 'collab.space', path: 'd:\\proj', on: false }).sort(), ['D:/proj/sub', 'D:/wt/proj-feature']);
  // 开了 D:/new：「不在」的结论可能变了（它可能正是某个 worktree 的主仓库），归别的空间的「在」留着
  assert.deepEqual(staleProbes(cache, { type: 'collab.space', path: 'D:/new', on: true }).sort(), ['D:/wt/lonely', 'E:/plain']);
  // 改了 D:/other 的设置（on:true，比如钉了记忆目录）：归它的丢掉，「不在」的也重问
  assert.deepEqual(staleProbes(cache, { type: 'collab.space', path: 'D:/other', on: true, memory: true }).sort(), ['D:/wt/lonely', 'D:/wt/other-feature', 'E:/plain']);
  // 前缀只认整段：D:/pro 不是 D:/proj 的上级
  assert.deepEqual(staleProbes({ 'D:/proj': { in: false } }, { path: 'D:/pro', on: false }), []);
  // 说在、却不知道是哪个空间的：碰到任何空间的变化都丢
  assert.deepEqual(staleProbes({ 'D:/x': { in: true, space: '' } }, { path: 'D:/y', on: false }), ['D:/x']);
  // 事件不带 path：认不出，全丢
  assert.deepEqual(staleProbes(cache, { type: 'collab.space' }).length, 5);
  assert.deepEqual(staleProbes({}, { path: 'D:/proj' }), []);
});
