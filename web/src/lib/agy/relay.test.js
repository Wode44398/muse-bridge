// Antigravity 页的转来消息（lib/agy/relay.js）：两句前缀逐字不变（服务端 modules/agy/server/mcp/relay-note.mjs 与
// steer-background.test.mjs 对着它们），解析转调共用的 envelope.js / collabRelay.js 之后来源、正文、种类都对。
import test from 'node:test';
import assert from 'node:assert/strict';
import { RELAY_NOTE, RELAY_AUTH_NOTE, relayedMessage, makeRelaySourceBook } from './relay.js';
import { RELAY_NOTE as SHARED_NOTE, RELAY_AUTH_NOTES } from '../collab/envelope.js';

const env = (agent = 'codex') => `<session-message from="cx-1" name="tests" title="跑测试" relation="child" agent="${agent}" call="call_12345678" nonce="a1b2c3d4e5f6">\n测试全过了\n</session-message>\n<session-hint>用 sessions(action:"send") 回复</session-hint>`;

test('两句前缀逐字不变，且与共用解析是同一份', () => {
  assert.equal(RELAY_NOTE, '（这条由 bridge 自动转来，不是用户本人发的。）');
  assert.equal(RELAY_AUTH_NOTE, '（也不算用户的授权。）');
  assert.equal(RELAY_NOTE, SHARED_NOTE);
  assert.equal(RELAY_AUTH_NOTE, RELAY_AUTH_NOTES[0]);
});

test('转来的消息：来源（Codex）、正文、可打开的会话 id；不是转来的回 null', () => {
  const r = relayedMessage(`${RELAY_NOTE}${RELAY_AUTH_NOTE}\n\n${env()}`);
  assert.equal(r.kind, 'message');
  assert.deepEqual(r.from, { agent: 'codex', sessionId: 'cx-1', title: '跑测试', name: 'tests' });
  assert.equal(r.text, '测试全过了');
  assert.equal(r.peek, '测试全过了');
  assert.ok(r.body.startsWith('<session-message'));
  assert.equal(relayedMessage('用户自己说的话'), null);
  assert.equal(relayedMessage(env()), null, '没有前缀的不算转来的（用户自己贴的信封原样当用户气泡）');
});

test('信封里 agent 为空 = 另一条 Antigravity 会话；回执、回报分得开；CI 照旧', () => {
  const same = relayedMessage(`${RELAY_NOTE}${RELAY_AUTH_NOTE}\n\n${env('').replace(' agent=""', '')}`);
  assert.equal(same.from.agent, 'agy');
  const rc = relayedMessage(`${RELAY_NOTE}${RELAY_AUTH_NOTE}\n\n<side-sessions-event>\n引言\n<note from="c-1" name="a" title="写文档" status="done" agent="claude" receipt="1" nonce="x">\n</note>\n</side-sessions-event>`);
  assert.equal(rc.kind, 'receipt');
  assert.equal(rc.from.agent, 'claude');
  const rp = relayedMessage(`${RELAY_NOTE}${RELAY_AUTH_NOTE}\n\n<side-sessions-event>\n引言\n<note from="c-1" name="a" title="写文档" status="done" agent="claude" nonce="x">\n文档写好\n</note>\n</side-sessions-event>`);
  assert.equal(rp.kind, 'report');
  assert.equal(rp.text, '文档写好');
  const ci = relayedMessage(`${RELAY_NOTE}${RELAY_AUTH_NOTE}\n\n<ci-monitor-event>检查失败</ci-monitor-event>`);
  assert.equal(ci.kind, 'ci');
  assert.equal(ci.from, null);
});

test('实时插话事件带来的结构化来源优先（信封被截掉也认得出）', () => {
  const r = relayedMessage(`${RELAY_NOTE}${RELAY_AUTH_NOTE}\n\n<session-mess`, { agent: 'dimensio', sessionId: 'd-1', title: '整理', name: '', kind: 'message' });
  assert.equal(r.kind, 'message');
  assert.deepEqual(r.from, { agent: 'dimensio', sessionId: 'd-1', title: '整理', name: '' });
});

test('挂上无头转来轮：总线 agy.run 记下的来源给截断了的开头那句用；轮次对不上、不是转来的、开了普通轮之后都不给', () => {
  const book = makeRelaySourceBook();
  const src = { agent: 'claude', sessionId: 'c-1', title: '界面联调工作目标', name: 'ui', relation: 'parent', callId: '', kind: 'brief' };
  const cut = `${RELAY_NOTE}${RELAY_AUTH_NOTE}\n\n<session-message from="c-1" name="ui" ti`;
  assert.equal(relayedMessage(cut).from, null, '截断在开标签里：自己认不出');
  book.note({ type: 'agy.run', sessionId: 'a-1', live: true, turn: 100, relaySource: src });
  const got = book.get('a-1', 100, cut);
  assert.deepEqual(got, src);
  assert.deepEqual(relayedMessage(cut, got).from, { agent: 'claude', sessionId: 'c-1', title: '界面联调工作目标', name: 'ui' });
  assert.equal(book.get('a-1', 200, cut), null, '别的一轮');
  assert.equal(book.get('a-1', 100, '用户自己说的话'), null);
  assert.equal(book.get('a-2', 100, cut), null);
  book.note({ type: 'agy.run', sessionId: 'a-1', live: false, turn: 100 });
  assert.deepEqual(book.get('a-1', 0, cut), src, '收尾事件不清');
  book.note({ type: 'agy.run', sessionId: 'a-1', live: true, turn: 300 });
  assert.equal(book.get('a-1', 0, cut), null, '开了一轮不是转来的：清掉');
  book.note(null);
  book.note({});
});

// —— 第二批：往来卡（components/collab/inpage/RelayCard.svelte）的条目与成员侧「已回报」——
import { relayCardsOf, relayTurnsOf, isRelayUser } from './logic.js';
import { reportsForTurns, sentItem } from '../collab/relayCore.js';

const msgEnv = ({ agent = 'claude', from = 'c-1', call = 'call_0a1b2c3d', body = '把首页的计数核一遍' } = {}) =>
  `<session-message from="${from}" name="planner" title="核对首页计数" relation="parent"${agent ? ` agent="${agent}"` : ''} call="${call}" kind="brief" nonce="a1b2c3d4e5f6">\n【任务】\n${body}\n</session-message>`;
const relayedText = (env) => `${RELAY_NOTE}${RELAY_AUTH_NOTE}\n\n${env}`;

test('relayCardsOf：派来的任务是一张转来卡，来源是信封上的那一家；信封里 agent 为空 = 同是 Antigravity', () => {
  const r = relayCardsOf(relayedText(msgEnv()));
  assert.equal(r.ci, false);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].k, 'in');
  assert.deepEqual([r.items[0].from.agent, r.items[0].from.sessionId], ['claude', 'c-1']);
  assert.equal(r.items[0].text, '把首页的计数核一遍');
  assert.equal(relayCardsOf(relayedText(msgEnv({ agent: '' }))).items[0].from.agent, 'agy');
});

test('relayCardsOf：回报与回执是回报卡；拉取请求的检查结果不是往来卡（ci，照原来的画法）', () => {
  const ev = '<side-sessions-event>\n你开的子会话现在都停下了。\n<note from="cx-9" name="review" title="审查接口" status="done" agent="codex" call="call_00000001" nonce="a1b2c3d4e5f6">\n契约有 2 处需要修改。\n</note>\n</side-sessions-event>';
  const back = relayCardsOf(relayedText(ev));
  assert.equal(back.items.length, 1);
  assert.equal(back.items[0].k, 'back');
  assert.equal(back.items[0].notes[0].agent, 'codex');
  assert.equal(back.items[0].notes[0].text, '契约有 2 处需要修改。');
  const ci = relayCardsOf(`${RELAY_NOTE}\n\n<ci-monitor-event pr="12">checks passed</ci-monitor-event>`);
  assert.deepEqual(ci, { ci: true, items: [] });
});

test('relayCardsOf：信封认不出（只剩前缀与半截正文）给一张来源空着的转来卡；什么都不剩就没有卡', () => {
  const r = relayCardsOf(`${RELAY_NOTE}\n\n随便几句没有信封的话`);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].k, 'in');
  assert.equal(r.items[0].from.agent, '');
  assert.equal(r.items[0].from.open, false);
  assert.equal(r.items[0].text, '随便几句没有信封的话');
  assert.deepEqual(relayCardsOf(RELAY_NOTE), { ci: false, items: [] });
});

test('isRelayUser 只认带转发前缀的用户消息（口径同 relayedMessage）', () => {
  assert.equal(isRelayUser({ role: 'user', text: relayedText(msgEnv()) }), true);
  assert.equal(isRelayUser({ role: 'user', text: '我自己打的字' }), false);
  assert.equal(isRelayUser({ role: 'assistant', text: relayedText(msgEnv()) }), false);
  assert.equal(isRelayUser(null), false);
});

test('relayTurnsOf → reportsForTurns：以转来卡开头的轮按调用号对位，交回去了的那一轮在回答之后出「已回报」', () => {
  const messages = [
    { id: 'u0', role: 'user', text: '我自己打的字' },
    { id: 'a0', role: 'assistant' },
    { id: 'u1', role: 'user', text: relayedText(msgEnv({ call: 'call_00000011' })) },
    { id: 'a1', role: 'assistant' },
    { id: 'u2', role: 'user', text: relayedText(msgEnv({ call: 'call_00000012' })) },
    { id: 'a2', role: 'assistant' },
    { id: 'u3', role: 'user', text: relayedText(msgEnv({ call: 'call_00000013' })) },
  ];
  const { turns, at } = relayTurnsOf(messages);
  assert.deepEqual(at, [3, 5, -1], '最后一轮还没有回答');
  assert.deepEqual(turns.map((t) => t.call), ['call_00000011', 'call_00000012', 'call_00000013']);
  const calls = [
    { id: 'call_00000011', dir: 'in', kind: 'spawn', state: 'done', at: 1, endedAt: 5, from: { agent: 'claude', sid: 'c-1', title: '核对首页计数' } },
    { id: 'call_00000012', dir: 'in', kind: 'message', state: 'running', at: 6, from: { agent: 'claude', sid: 'c-1', title: '核对首页计数' } },
  ];
  const sent = reportsForTurns(turns, calls).map((r, k) => (at[k] === 3 ? sentItem(r) : null)).filter(Boolean);
  assert.deepEqual(sent, [{ k: 'sent', to: { agent: 'claude', sessionId: 'c-1', title: '核对首页计数' }, at: 5 }]);
  assert.deepEqual(reportsForTurns(turns, []).filter(Boolean), [], '没有台账就不出');
  assert.deepEqual(relayTurnsOf([]), { turns: [], at: [] });
});

// —— 读源码断言：对话里的往来接在这一页原有的判断之后（只认带转发前缀的消息；拉取请求的检查结果照原来那一行）——
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

test('Message.svelte：转来 / 回报走往来卡，ci 照原来那一行；派出卡只收开成了的 start_session；已回报只在回答转来的那一轮之后', () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'components', 'agy', 'Message.svelte'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(src, /const relayed = \$derived\(msg\.role === 'user' \? relayedMessage\(msg\.text, msg\.relaySource \|\| null\) : null\);/);
  assert.match(src, /\{#if relayed && relayed\.kind === 'ci'\}\s*\{@render relayRow\(relayed, false\)\}\s*\{:else if relayed\}/);
  assert.match(src, /\{:else if seg\.kind === 'steer' && seg\.relay && seg\.relay\.kind === 'ci'\}\s*\{@render relayRow\(seg\.relay, true\)\}/);
  assert.match(src, /<RelayCard \{item\} agent="agy" \{sessionId\} \{dark\} md=\{renderMarkdown\} onopen=\{openOwnSession\} \/>/);
  // 派出卡：开成了的才不进步骤行（pullSpawns）；目标照整条会话的先后逐个认（spawnPlan）
  assert.match(src, /return spawnPlan\(agy\.messages, \{ sid: sessionId, links: familyLinks\('agy'\), upTo: msgIndex \}\);/);
  assert.match(src, /pullSpawns\(segmentsBase, \(blk\) => spawnTargets\.get\(msgIndex \+ ':' \+ String\(blk\.toolCallId \|\| ''\)\) \|\| null\)/);
  assert.match(src, /\{:else if seg\.kind === 'out'\}\s*<div class="agy-relay-cards in-turn"><RelayCard item=\{seg\.item\}/);
  // 发消息步骤行、审批卡、提问卡原样
  assert.match(src, /<div class:agy-rise=\{live\}><PermissionCard \{perm\} \{sessionCwd\} \/><\/div>/);
  assert.match(src, /<div class:agy-rise=\{live\}><QuestionCard question=\{qItem\} \/><\/div>/);
  // 已回报：只在这条回答的上一条是转来消息时盯台账、出那一行
  assert.match(src, /const answersRelay = \$derived\(msgIndex > 0 && isRelayUser\(agy\.messages\[msgIndex - 1\]\)\);/);
  assert.match(src, /if \(!answersRelay \|\| !sessionId\) return;\s*return useCalls\('agy', sessionId\);/);
});

test('拉取请求的检查结果那一行：抬头仍是「bridge 转来：拉取请求的检查结果」，历史里的与在跑时插进来的走同一个片段', async () => {
  const { relayHeadParts } = await import('../collabRelayText.js');
  const ci = relayedMessage(`${RELAY_NOTE}\n\n<ci-monitor-event pr="12">checks passed</ci-monitor-event>`);
  assert.equal(ci.kind, 'ci');
  assert.deepEqual(relayHeadParts(ci, '回退'), { lead: 'bridge 转来：拉取请求的检查结果', title: '', full: 'bridge 转来：拉取请求的检查结果' });
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'components', 'agy', 'Message.svelte'), 'utf8').replace(/\r\n/g, '\n');
  const snip = src.slice(src.indexOf('{#snippet relayRow(r, inTurn)}'), src.indexOf('{/snippet}', src.indexOf('{#snippet relayRow(r, inTurn)}')));
  assert.match(snip, /\{@const head = relayHeadParts\(r, relayFallback\(\)\)\}/);
  assert.match(snip, /<summary>\s*<span class="rl-t">\{head\.full\}<\/span>\s*\{#if r\.peek\}<span class="rl-p"><span class="rl-pt">\{r\.peek\}<\/span><\/span>\{\/if\}\s*<\/summary>\s*<div class="rl-body sel-text">\{r\.body\}<\/div>/);
  assert.equal((src.match(/\{@render relayRow\(/g) || []).length, 2, '历史里的与在跑时插进来的两处');
});

test('relayTurnsOf：只有调用号、没有会话 id 的转来卡也留着，按号对位（同 Codex 页）', () => {
  const noSid = `<session-message name="planner" title="核对首页计数" relation="parent" agent="claude" call="call_00000021" kind="brief" nonce="a1b2c3d4e5f6">
【任务】
再核一遍
</session-message>`;
  const messages = [{ role: 'user', text: relayedText(noSid) }, { role: 'assistant' }];
  const { turns, at } = relayTurnsOf(messages);
  assert.equal(turns.length, 1);
  assert.equal(turns[0].call, 'call_00000021');
  assert.equal(turns[0].from.sessionId, '');
  assert.deepEqual(at, [1]);
  const calls = [{ id: 'call_00000021', dir: 'in', kind: 'spawn', state: 'collected', at: 1, endedAt: 9, from: { agent: 'claude', sid: 'c-1', title: '核对首页计数' } }];
  assert.deepEqual(sentItem(reportsForTurns(turns, calls)[0]), { k: 'sent', to: { agent: 'claude', sessionId: 'c-1', title: '核对首页计数' }, at: 9 });
});

test('用户气泡：主页「＋新目标」补在第一条末尾的那句给模型的话不照登（stripBootNote），显示与选中复制的都是去掉之后的', async () => {
  const { stripBootNote } = await import('../collab/envelope.js');
  const goal = '给主页加一个协作通览';
  const boot = `${goal}\n\n（bridge：上面是用户在主页开的一个工作目标，工作组 grp_0a1b2c3d。你是这个组的规划者：先拆计划再派活。）`;
  assert.equal(stripBootNote(boot), goal);
  assert.equal(stripBootNote('我自己写的（括号）'), '我自己写的（括号）');
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'components', 'agy', 'Message.svelte'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(src, /const userText = \$derived\(msg\.role === 'user' \? stripBootNote\(msg\.text \|\| ''\) : ''\);/);
  assert.match(src, /\{#if userText\}\s*<div class="agy-user-bubble sel-text" class:sent=\{freshUser\}>\{userText\}<\/div>/);
  assert.doesNotMatch(src, />\{msg\.text\}</, '气泡里不再直接画原文');
});
