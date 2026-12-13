// Claude 页往来卡的适配层（lib/sessionFamily/relayItems.js）：
//   段 → 条目与共用的 relayCore.relayItems 逐字段相同（同一段原文两条路走出同一张卡）；「转自原会话」不换；
//   侧栏名字优先；成员这一侧「已回报」——哪条助手消息是一轮的末尾、这一轮由转来消息开头、插话里的转来消息也算进对位。
// 信封原文照服务端 src/runtime/session-family/envelopes.mjs 的拼法手写（同 ./envelopes.test.js）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { itemOfPart, relayTurnsAt, headsCacheSize } from './relayItems.js';
import { parseSessionText } from './envelopes.js';
import { relayItems, reportsForTurns, sentItem } from '../collab/relayCore.js';

const msg = ({ from = 's-1', agent = '', call = '', brief = false, body = '正文', relation = 'parent', title = '标题' } = {}) =>
  `<session-message from="${from}" name="alpha" title="${title}" relation="${relation}"${agent ? ` agent="${agent}"` : ''}${call ? ` call="${call}"` : ''}${brief ? ' kind="brief"' : ''} nonce="a1b2c3d4e5f6">\n${body}\n</session-message>`;
const note = ({ agent = '', call = '', receipt = false, driver = false, text = '已完成', status = 'done', from = 's-2' } = {}) =>
  `<note from="${from}" name="beta" title="子任务" status="${status}"${agent ? ` agent="${agent}"` : ''}${call ? ` call="${call}"` : ''}${driver ? ' driver="user"' : ''}${receipt ? ' receipt="1"' : ''} nonce="a1b2c3d4e5f6">\n${text}\n</note>`;
const event = (...notes) => `<side-sessions-event>\n引言。\n${notes.join('\n')}\n</side-sessions-event>`;
const peer = (source) => `<cross-session-message from="desk" from-name="桌面那条" from-session="local_1"${source ? ` source="${source}"` : ''}>\n你好\n</cross-session-message>`;
const HEAD = '【工作组】你是工作组 grp_0a1b2c3d「把登录页做完」的组员（规划者：Claude Code「拆任务」）。这一轮的结论写在回复里，结束时自动交回规划者；不要自己改计划。';
const BRIEF = `【背景】\n${HEAD}\n\n用户要一个新登录页。\n\n【任务】\n写测试`;

const cards = (text) => parseSessionText(text).parts.map((p) => itemOfPart(p)).filter(Boolean);

test('段 → 条目：与共用的 relayItems 走出同一张卡（转来、任务说明、回报、回执、用户发起、别家、Desktop / 终端来信）', () => {
  const texts = [
    msg(),
    msg({ brief: true, body: BRIEF }),
    msg({ agent: 'agy', call: 'call_0a1b2c3d', from: 'a-9' }),
    event(note(), note({ status: 'failed', agent: 'codex', from: 'x-1', call: 'call_00000001' }), note({ driver: true })),
    event(note({ receipt: true })),
    peer('desktop'), peer('terminal'), peer(''),
    msg() + '\n' + event(note()),
  ];
  for (const text of texts) assert.deepEqual(cards(text), relayItems(text, { host: 'claude' }).items, text.slice(0, 40));
});

test('任务说明：组头摘掉、只留组号，背景进「详情」，正文是任务那一段', () => {
  const [it] = cards(msg({ brief: true, body: BRIEF }));
  assert.equal(it.k, 'in');
  assert.equal(it.text, '写测试');
  assert.equal(it.detail.group, 'grp_0a1b2c3d');
  assert.equal(it.detail.goal, '把登录页做完');
  assert.equal(it.detail.background, '用户要一个新登录页。');
  assert.equal(it.from.open, true);
});

test('「转自原会话」不是往来：不换（SessionMsgCard 照原来的画）；认不出的段、空的回报也不换', () => {
  const [src] = parseSessionText(msg({ relation: 'source' })).parts;
  assert.equal(itemOfPart(src), null);
  assert.equal(itemOfPart(null), null);
  assert.equal(itemOfPart({ kind: 'board' }), null);
  assert.equal(itemOfPart({ kind: 'event', notes: [] }), null);
});

test('标题：Claude 自己的会话用侧栏的名字，别家的用信封上的；调用号当来源时点不开', () => {
  const titleOf = (id, fb) => (id === 's-1' ? '我改过的名字' : fb);
  const [a] = parseSessionText(msg()).parts;
  assert.equal(itemOfPart(a, { titleOf }).from.title, '我改过的名字');
  const [b] = parseSessionText(msg({ agent: 'agy', from: 's-1' })).parts;
  assert.equal(itemOfPart(b, { titleOf }).from.title, '标题');
  const [c] = parseSessionText(event(note({ from: 'call_0a1b2c3d', status: 'failed', agent: 'agy' }))).parts;
  assert.equal(itemOfPart(c).notes[0].open, false);
  assert.equal(itemOfPart(c).notes[0].sessionId, 'call_0a1b2c3d');
});

// —— 已回报 ——
const U = (text) => ({ role: 'user', text });
const A = (segments = []) => ({ role: 'assistant', segments });
const steer = (text) => ({ kind: 'steer', text });

test('一轮的末尾：只有转来消息开头的一轮、在它最后一条助手消息上才有；普通的一轮、不是末尾的都没有', () => {
  const ms = [U('你好'), A(), U(msg()), A(), A(), U('再来'), A()];
  assert.equal(relayTurnsAt(ms, 1), null);        // 普通的一轮
  assert.equal(relayTurnsAt(ms, 3), null);        // 不是末尾（下一条还是助手消息）
  assert.deepEqual(relayTurnsAt(ms, 4), { list: [{ from: { agent: 'claude', sessionId: 's-1' }, call: '' }], mine: [0] });
  assert.equal(relayTurnsAt(ms, 6), null);
  assert.equal(relayTurnsAt(ms, 0), null);        // 不是助手消息
  assert.equal(relayTurnsAt(ms, 99), null);
  assert.equal(relayTurnsAt(null, 0), null);
  // 「转自原会话」开头的一轮不算
  assert.equal(relayTurnsAt([U(msg({ relation: 'source' })), A()], 1), null);
});

test('对位：各轮照先后排进 list（插进来的转来消息也算），mine 是这一轮的；交给 reportsForTurns 后只有 done / collected 的出「已回报」', () => {
  const ms = [
    U(msg({ from: 's-1' })), A(),                                     // 第一轮：s-1 派来
    U('普通'), A([steer(msg({ from: 's-1' }))]),                      // 普通的一轮里插进来一条 s-1 的（也对应一次调用）
    U(msg({ from: 's-1' })), A([steer(msg({ from: 's-3', agent: 'agy', call: 'call_00000003' }))]),   // 第三轮：s-1 派来，中途插进 agy 的
  ];
  const last = relayTurnsAt(ms, 5);
  assert.deepEqual(last.list.map((x) => x.from.sessionId), ['s-1', 's-1', 's-1', 's-3']);
  assert.deepEqual(last.mine, [2, 3]);
  assert.deepEqual(relayTurnsAt(ms, 1).mine, [0]);
  const calls = [
    { id: 'call_00000001', dir: 'in', from: { agent: 'claude', sid: 's-1', title: '规划' }, state: 'done', at: 1, endedAt: 2 },
    { id: 'call_00000002', dir: 'in', from: { agent: 'claude', sid: 's-1', title: '规划' }, state: 'done', at: 3, endedAt: 4 },
    { id: 'call_00000004', dir: 'in', from: { agent: 'claude', sid: 's-1', title: '规划' }, state: 'collected', at: 5, endedAt: 9 },
    { id: 'call_00000003', dir: 'in', from: { agent: 'agy', sid: 's-3', title: '录演示' }, state: 'running', at: 6 },
  ];
  const done = reportsForTurns(last.list, calls);
  const sent = last.mine.map((i) => sentItem(done[i])).filter(Boolean);
  assert.deepEqual(sent, [{ k: 'sent', to: { agent: 'claude', sessionId: 's-1', title: '规划' }, at: 9 }]);
  // 没有台账：什么都不出
  assert.deepEqual(reportsForTurns(last.list, []).filter(Boolean), []);
});

test('信封按原文只解析一次：同一段对话再算一遍不往缓存里添东西，结果一样', () => {
  const ms = [U(msg({ from: 'c-1', body: '缓存一' })), A(), U(msg({ from: 'c-1', body: '缓存二' })), A([steer(msg({ from: 'c-2', body: '缓存三' }))])];
  const before = headsCacheSize();
  const a = relayTurnsAt(ms, 3);
  const grown = headsCacheSize() - before;
  assert.ok(grown >= 1 && grown <= 3);
  const b = relayTurnsAt(ms, 3);
  assert.equal(headsCacheSize() - before, grown);
  assert.deepEqual(a, b);
  assert.deepEqual(a.mine, [1, 2]);
});

const callIn = (id, sidN, state, at, o = {}) => ({ id, dir: 'in', from: { agent: 'claude', sid: sidN, title: '规划' }, state, at, ...o });
const sentOf = (ms, at, calls) => {
  const rt = relayTurnsAt(ms, at);
  if (!rt) return [];
  const done = reportsForTurns(rt.list, calls);
  return rt.mine.map((i) => sentItem(done[i])).filter(Boolean);
};

test('被中断的一轮：停下的调用不出「已回报」；没等到回答就被下一条打断的那一轮仍占一项，后面几轮不错位', () => {
  // 第一轮被停下（回答是出错 / 中断的助手消息），第二轮转来后用户直接又发了一条（没有助手消息），第三轮正常交回
  const ms = [
    U(msg({ from: 's-1', body: '甲' })), { role: 'assistant', status: 'error', segments: [] },
    U(msg({ from: 's-1', body: '乙' })),
    U(msg({ from: 's-1', body: '丙' })), A(),
  ];
  const calls = [
    callIn('call_00000001', 's-1', 'stopped', 1, { endedAt: 2, turns: 1 }),
    callIn('call_00000002', 's-1', 'running', 3, { turns: 1 }),
    callIn('call_00000003', 's-1', 'done', 5, { endedAt: 6, turns: 1 }),
  ];
  assert.deepEqual(sentOf(ms, 1, calls), [], '被停下的一轮');
  assert.equal(relayTurnsAt(ms, 2), null, '用户消息不是一轮的末尾');
  const rt = relayTurnsAt(ms, 4);
  assert.deepEqual([rt.list.length, rt.mine], [3, [2]]);
  assert.deepEqual(sentOf(ms, 4, calls).map((x) => x.at), [6], '第三轮对上第三次调用');
});

test('被撤回的插话不算进对位；开头一条消息里有几张转来卡就各占一项、各出一行', () => {
  const ms = [
    U(msg({ from: 's-1', body: '一' }) + '\n' + msg({ from: 's-2', agent: 'agy', call: 'call_0000000b', body: '二' })),
    A([{ kind: 'steer', text: msg({ from: 's-1', body: '撤回了' }), cancelled: true }, steer(msg({ from: 's-3', body: '插进来的' }))]),
  ];
  const rt = relayTurnsAt(ms, 1);
  assert.deepEqual(rt.list.map((x) => x.from.sessionId), ['s-1', 's-2', 's-3'], '撤回的那条不在里面');
  assert.deepEqual(rt.mine, [0, 1, 2]);
  const calls = [
    callIn('call_0000000a', 's-1', 'done', 1, { endedAt: 4 }),
    { id: 'call_0000000b', dir: 'in', from: { agent: 'agy', sid: 's-2', title: '录演示' }, state: 'collected', at: 2, endedAt: 5 },
    callIn('call_0000000c', 's-3', 'running', 3),
  ];
  assert.deepEqual(sentOf(ms, 1, calls).map((x) => [x.to.agent, x.to.sessionId]), [['claude', 's-1'], ['agy', 's-2']]);
});

test('信封外还有用户自己打的字：仍是转来消息开头的一轮；只有用户的字、没有信封的不是', () => {
  const ms = [U('先看一下这个\n' + msg({ from: 's-1' }) + '\n顺便把日志也贴上'), A()];
  assert.deepEqual(relayTurnsAt(ms, 1).list.map((x) => x.from.sessionId), ['s-1']);
  assert.deepEqual(parseSessionText(ms[0].text).rest.includes('顺便把日志也贴上'), true);
  assert.equal(relayTurnsAt([U('<session-message 这不是信封'), A()], 1), null);
});
