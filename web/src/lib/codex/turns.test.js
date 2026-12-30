import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newTurn, applyEvent, applyTool, displayCommand, diffStat, parseTurnDiff, turnSummary, turnFromHistory, mergeHistory, joinTurns, replayed, keepAsked, relayRow, liveHead, sentByTurn } from './turns.js';

test('重放用量快照不多算，重连清空旧值，不用上下文占用冒充整轮用量', () => {
  const turn = newTurn({ live: true });
  const event = { type: 'context-usage', contextUsage: { usedTokens: 800 }, turnUsage: { totalTokens: 900, outputTokens: 10, elapsedMs: 1234 } };
  applyEvent(turn, event);
  assert.equal(applyEvent(turn, event).ctx.usedTokens, 800);
  assert.deepEqual(turn.turnUsage, event.turnUsage);
  Object.assign(turn, newTurn({ live: true }));
  applyEvent(turn, { type: 'context-usage', contextUsage: event.contextUsage });
  assert.equal(turn.turnUsage, null);
});

test('成员换过号：当场出一行，重开对话从记录里补回来，收起那一行也写着；管理员的换号不写进收起那一行', () => {
  const ev = { type: 'account-switch', from: 'a', to: 'b', reason: 'member', because: '已达用量上限', crossed: 'shared', own: false, label: '' };
  const live = newTurn({ live: true });
  applyEvent(live, ev);
  const switches = [{ to: 'b', because: '已达用量上限', crossed: 'shared', own: false, label: '' }];
  const side = [{ role: 'user', text: '你好' }, { role: 'assistant', text: '好', record: { turnId: 't1', switches } }];
  const [again] = mergeHistory([{ id: 't1', items: [{ type: 'userMessage', id: 'u', content: [{ type: 'text', text: '你好' }] }, { type: 'agentMessage', id: 'm', phase: 'final_answer', text: '好' }] }], side);
  const [bare] = mergeHistory(null, side);
  for (const t of [live, again, bare]) assert.deepEqual([t.rows[0].code, t.rows[0].data.crossed, t.rows[0].data.because, turnSummary(t).moved.crossed], ['switch', 'shared', '已达用量上限', 'shared']);
  const host = newTurn({ live: true });
  applyEvent(host, { type: 'account-switch', from: 'a', to: 'b', reason: 'rate-limit' });
  assert.equal(turnSummary(host).moved, undefined);
});

test('displayCommand 去掉 powershell / bash 包装', () => {
  assert.equal(displayCommand('"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "npm test"'), 'npm test');
  assert.equal(displayCommand("powershell.exe -NoProfile -Command 'Get-ChildItem src'"), 'Get-ChildItem src');
  assert.equal(displayCommand("/bin/bash -lc 'rg -n foo src'"), 'rg -n foo src');
  assert.equal(displayCommand(['bash', '-lc', 'ls -la']), 'ls -la');
  assert.equal(displayCommand('npm run build'), 'npm run build');
});

test('读文件 / 搜代码的命令合并成一行「查看」，跑命令另起一行', () => {
  const t = newTurn({ text: 'hi', live: true });
  applyTool(t, { kind: 'command', id: 'c1', status: 'inProgress', command: 'cat a.js', commandActions: [{ type: 'read', name: 'a.js', path: 'src/a.js', command: 'cat a.js' }] });
  applyTool(t, { kind: 'command', id: 'c2', status: 'inProgress', command: 'rg foo', commandActions: [{ type: 'search', query: 'foo', path: 'src', command: 'rg foo' }] });
  assert.equal(t.rows.length, 1);
  assert.equal(t.rows[0].kind, 'explore');
  assert.equal(t.rows[0].items.length, 2);
  assert.equal(t.rows[0].status, 'run');
  applyTool(t, { kind: 'command', id: 'c1', status: 'completed', exitCode: 0, commandActions: [{ type: 'read', name: 'a.js', path: 'src/a.js' }] });
  applyTool(t, { kind: 'command', id: 'c2', status: 'completed', exitCode: 0, commandActions: [{ type: 'search', query: 'foo' }] });
  assert.equal(t.rows[0].status, 'ok');
  applyTool(t, { kind: 'command', id: 'c3', status: 'inProgress', command: 'npm test', commandActions: [{ type: 'unknown', command: 'npm test' }] });
  applyTool(t, { kind: 'command', id: 'c3', status: 'completed', command: 'npm test', exitCode: 1, durationMs: 812, output: 'FAIL' });
  assert.equal(t.rows.length, 2);
  assert.deepEqual([t.rows[1].kind, t.rows[1].status, t.rows[1].exit, t.rows[1].ms], ['cmd', 'fail', 1, 812]);
  // 命令之后再读文件：新开一行「查看」，不并回前面那行
  applyTool(t, { kind: 'command', id: 'c4', status: 'completed', exitCode: 0, command: 'cat b.js', commandActions: [{ type: 'read', name: 'b.js', path: 'b.js' }] });
  assert.equal(t.rows.length, 3);
});

test('改文件统计增删行，新建文件按整份内容算', () => {
  assert.deepEqual(diffStat('@@ -1,2 +1,3 @@\n a\n-b\n+c\n+d\n'), { a: 2, d: 1 });
  assert.deepEqual(diffStat('line1\nline2\n', 'add'), { a: 2, d: 0 });
  const t = newTurn({ live: true });
  applyTool(t, { kind: 'file_change', id: 'f1', status: 'completed', changes: [{ path: 'src/math.js', kind: { type: 'update' }, diff: '@@\n-a\n+b\n+c\n' }] });
  assert.equal(t.rows[0].files[0].name, 'math.js');
  assert.deepEqual([t.rows[0].files[0].a, t.rows[0].files[0].d], [2, 1]);
});

test('整轮 diff 按文件统计，收起那一行以它为准', () => {
  const d = parseTurnDiff('diff --git a/x.js b/x.js\n--- a/x.js\n+++ b/x.js\n@@\n-1\n+2\n+3\ndiff --git a/y.js b/y.js\n@@\n+z\n');
  assert.deepEqual(d.files.map((f) => [f.path, f.a, f.d]), [['x.js', 2, 1], ['y.js', 1, 0]]);
  const t = newTurn({ live: true });
  applyEvent(t, { type: 'diff', diff: 'diff --git a/x.js b/x.js\n@@\n+1\n' });
  const s = turnSummary(t);
  assert.deepEqual([s.a, s.d, s.files.length], [1, 0, 1]);
});

test('审批：等你批准先占一行，批了原地变成在跑的命令，带「允许了一次」', () => {
  const t = newTurn({ live: true });
  const out = applyEvent(t, { type: 'perm_request', qid: 'q1', preview: { kind: 'command', command: 'powershell.exe -Command "npm i"' }, codex: { itemId: 'c9' } });
  assert.equal(out.ask.qid, 'q1');
  assert.equal(t.status, 'ask');
  assert.deepEqual([t.rows[0].cmd, t.rows[0].status], ['npm i', 'wait']);
  applyEvent(t, { type: 'perm_answer', qid: 'q1', decision: 'once' });
  assert.deepEqual([t.rows[0].status, t.rows[0].approval], ['run', 'once']);
  applyEvent(t, { type: 'tool', tool: { kind: 'command', id: 'c9', status: 'completed', exitCode: 0, command: 'npm i' } });
  assert.equal(t.rows.length, 1);
  assert.deepEqual([t.rows[0].status, t.rows[0].approval], ['ok', 'once']);
});

test('终态：done 收口，在跑的行收成完成；error 带 limit', () => {
  const t = newTurn({ live: true });
  applyEvent(t, { type: 'tool', tool: { kind: 'command', id: 'c1', status: 'inProgress', command: 'sleep 1' } });
  applyEvent(t, { type: 'text', text: 'ok' });
  const out = applyEvent(t, { type: 'done', result: 'ok!' });
  assert.equal(out.terminal, true);
  assert.deepEqual([t.status, t.live, t.answer, t.rows[0].status], ['done', false, 'ok!', 'ok']);
  const e = newTurn({ live: true });
  applyEvent(e, { type: 'error', message: '额度用完', limit: { accountId: 'a', until: 1 } });
  assert.equal(e.error.limit.accountId, 'a');
});

test('历史：ThreadItem 还原成同样的行，侧车补附件', () => {
  const raw = [{
    id: 't1', status: 'completed', startedAt: 1700000000, completedAt: 1700000060,
    items: [
      { type: 'userMessage', id: 'u', content: [{ type: 'text', text: '修一下' }] },
      { type: 'agentMessage', id: 'm0', phase: 'commentary', text: '先看看' },
      { type: 'commandExecution', id: 'c', status: 'completed', command: 'cat a', commandActions: [{ type: 'read', name: 'a', path: 'a' }], exitCode: 0 },
      { type: 'fileChange', id: 'f', status: 'completed', changes: [{ path: 'a', kind: { type: 'update' }, diff: '@@\n+x\n' }] },
      { type: 'agentMessage', id: 'm1', phase: 'final_answer', text: '改好了' },
    ],
  }];
  const turns = mergeHistory(raw, [
    { role: 'user', text: '修一下', attachments: [{ path: 'p.png', name: 'p.png', kind: 'image' }] },
    { role: 'assistant', text: '改好了', attachments: [] },
  ]);
  assert.equal(turns.length, 1);
  assert.deepEqual(turns[0].rows.map((r) => r.kind), ['say', 'explore', 'edit']);
  assert.equal(turns[0].answer, '改好了');
  assert.equal(turns[0].user.attachments[0].path, 'p.png');
  assert.equal(turnSummary(turns[0]).ms, 60000);
  // 没有真实历史时退回侧车
  const side = mergeHistory(null, [{ role: 'user', text: 'a' }, { role: 'assistant', text: 'b' }]);
  assert.deepEqual([side[0].user.text, side[0].answer], ['a', 'b']);
  assert.equal(turnFromHistory({ id: 'x', status: 'completed', items: [] }).adopted, true);
});

test('思考摘要按条目成行、排在发生的位置；同一条目的几段之间空一行', () => {
  const t = newTurn({ text: 'hi', live: true });
  applyEvent(t, { type: 'reasoning', itemId: 'r1', summaryIndex: 0, text: '**看结构**\n\n先读' });
  applyEvent(t, { type: 'reasoning', itemId: 'r1', summaryIndex: 0, text: '入口' });
  applyEvent(t, { type: 'reasoning', itemId: 'r1', summaryIndex: 1, text: '**定方案**' });
  applyEvent(t, { type: 'tool', tool: { kind: 'command', id: 'c1', status: 'completed', command: 'npm test', exitCode: 0 } });
  applyEvent(t, { type: 'reasoning', itemId: 'r2', summaryIndex: 0, text: '**收尾**' });
  assert.deepEqual(t.rows.map((r) => r.kind), ['think', 'cmd', 'think']);
  assert.equal(t.rows[0].text, '**看结构**\n\n先读入口\n\n**定方案**');
  assert.equal(t.rows[2].text, '**收尾**');
  assert.ok(t.thinking.includes('先读入口'));
});

test('历史里的思考摘要也穿插成行', () => {
  const turn = turnFromHistory({
    id: 't1', status: 'completed',
    items: [
      { type: 'userMessage', id: 'u', content: [{ type: 'text', text: 'hi' }] },
      { type: 'reasoning', id: 'r1', summary: ['**甲**', '乙'] },
      { type: 'commandExecution', id: 'c1', status: 'completed', command: 'ls', exitCode: 0 },
      { type: 'reasoning', id: 'r2', summary: [] },
      { type: 'agentMessage', id: 'a', text: '好了' },
    ],
  });
  assert.deepEqual(turn.rows.map((r) => r.kind), ['think', 'cmd']);
  assert.equal(turn.rows[0].text, '**甲**\n\n乙');
});

/* ---------------- 会话协作转来的消息：历史首条 / 历史后续 / 实时插入 / 无头轮开头，四处长得一样 ---------------- */

// Codex 的转发前缀只有一句（modules/codex/server/tools/relay-text.mjs）；信封照服务端 envelopes.mjs 的拼法
const NOTE = '（这条由 bridge 自动转来，不是用户本人发的。）';
const env = ({ agent = 'claude', from = 'c-1', title = '修登录页', body = '把登录按钮改成蓝色' } = {}) =>
  `<session-message from="${from}" name="fix-login" title="${title}" relation="parent"${agent ? ` agent="${agent}"` : ''} call="call_0a1b2c3d" kind="brief" nonce="a1b2c3d4e5f6">\n${body}\n</session-message>\n<session-hint>用 bridge_sessions.send_message 回复</session-hint>`;
const report = (agent = 'agy') => `<side-sessions-event>\n你开的子会话现在都停下了。\n<note from="a-1" name="draw" title="画图" status="done" agent="${agent}" call="call_00000001" nonce="a1b2c3d4e5f6">\n图画好了\n</note>\n</side-sessions-event>`;
const relayed = (e) => `${NOTE}\n\n${e}`;
const um = (id, text) => ({ type: 'userMessage', id, content: [{ type: 'text', text }] });
const pick = (r) => ({ kind: r.kind, relay: r.relay, text: r.text, from: r.from, rk: r.rk });

test('历史首条是转来的：没有用户气泡，开头是「来自 …」那一行（来源、正文），不算认领的轮', () => {
  const turn = turnFromHistory({ id: 't1', status: 'completed', items: [um('u1', relayed(env())), { type: 'agentMessage', id: 'a', text: '已改' }] });
  assert.equal(turn.user.text, '');
  assert.equal(turn.adopted, false);
  assert.deepEqual(pick(turn.relay), { kind: 'steer', relay: true, text: '把登录按钮改成蓝色', from: { agent: 'claude', sessionId: 'c-1', title: '修登录页', name: 'fix-login' }, rk: 'message' });
  assert.equal(turn.relay.head, true);
  assert.equal(turn.rows.length, 0, '开头那一行不进工作记录（记录跑完会收起）');
  assert.equal(turn.answer, '已改');
});

test('历史后续是转来的：和实时插进来的一样是「来自 …」的行，不是「你插的话」；用户自己插的话不变', () => {
  const turn = turnFromHistory({
    id: 't2', status: 'completed',
    items: [um('u1', '修一下'), um('u2', relayed(report())), um('u3', '再快点'), um('u4', relayed(env({ agent: '', from: 'cx-7', title: '另一条线程' })))],
  });
  assert.equal(turn.user.text, '修一下');
  assert.equal(turn.relay, undefined);
  assert.deepEqual(turn.rows.map((r) => [r.kind, !!r.relay]), [['steer', true], ['steer', false], ['steer', true]]);
  assert.deepEqual(pick(turn.rows[0]), { kind: 'steer', relay: true, text: '图画好了', from: { agent: 'agy', sessionId: 'a-1', title: '画图', name: 'draw' }, rk: 'report' });
  assert.equal(turn.rows[0].notes.length, 1);
  assert.deepEqual({ ...turn.rows[1] }, { kind: 'steer', id: 'u3', text: '再快点' });
  assert.equal(turn.rows[2].from.agent, 'codex', '信封里 agent 为空 = 另一条 Codex 线程');
});

test('实时插进来的（relay 事件）：留下 source，框里是正文；没带 source 也从信封里认', () => {
  const t = newTurn({ text: '修一下', live: true });
  const source = { agent: 'agy', sessionId: 'a-1', title: '画图', name: 'draw', relation: 'child', callId: 'call_00000001', kind: 'report' };
  applyEvent(t, { type: 'relay', text: relayed(report()), source });
  applyEvent(t, { type: 'relay', text: relayed(env({ agent: 'dimensio', from: 'd-1', title: '整理' })) });
  assert.deepEqual(pick(t.rows[0]), pick(turnFromHistory({ items: [um('x', '甲'), um('y', relayed(report()))] }).rows[0]), '实时与历史一致');
  assert.equal(t.rows[0].rk, 'report');
  assert.deepEqual(t.rows[1].from, { agent: 'dimensio', sessionId: 'd-1', title: '整理', name: 'fix-login' });
  assert.equal(t.rows[1].text, '把登录按钮改成蓝色');
  // 认不出来源的转来文字：去掉前缀的原文
  const odd = relayRow('r', relayed('一段不是信封的话'));
  assert.equal(odd.from, null);
  assert.equal(odd.text, '一段不是信封的话');
});

test('无头轮的开头：总线带 relaySource（userText 已是正文摘要）、/active 的原文、截断的半截、用户自己的话', () => {
  const src = { agent: 'claude', sessionId: 'c-1', title: '修登录页', name: 'fix-login', relation: 'parent', callId: 'call_0a1b2c3d', kind: 'brief' };
  const bus = liveHead('把登录按钮改成蓝色', src);
  assert.equal(bus.text, '');
  assert.deepEqual(pick(bus.relay), { kind: 'steer', relay: true, text: '把登录按钮改成蓝色', from: { agent: 'claude', sessionId: 'c-1', title: '修登录页', name: 'fix-login' }, rk: 'message' });
  assert.equal(bus.relay.head, true);
  const active = liveHead(relayed(env()));
  assert.deepEqual(pick(active.relay), pick(bus.relay), '/api/codex/active 给的原文解析出来一样');
  const cut = liveHead(relayed(env()).slice(0, 40));
  assert.equal(cut.text, '');
  assert.equal(cut.relay.from, null, '认不出来源：那一行写「来自其他会话的消息」');
  assert.equal(cut.relay.head, true);
  assert.deepEqual(liveHead('帮我看看'), { text: '帮我看看', relay: null });
  assert.deepEqual(liveHead(''), { text: '', relay: null });
});

test('侧车对历史：转来的轮拿原文对（不偷走后面那条用户消息的附件）；只有侧车时也不画成用户气泡', () => {
  const raw = [
    { id: 't1', status: 'completed', items: [um('u1', relayed(env())), { type: 'agentMessage', id: 'a1', text: '已改' }] },
    { id: 't2', status: 'completed', items: [um('u2', ''), { type: 'agentMessage', id: 'a2', text: '看到图了' }] },
  ];
  const turns = mergeHistory(raw, [
    { role: 'user', text: relayed(env()), attachments: [] },
    { role: 'assistant', text: '已改', attachments: [{ path: 'out.md', name: 'out.md' }] },
    { role: 'user', text: '', attachments: [{ path: 'p.png', name: 'p.png', kind: 'image' }] },
    { role: 'assistant', text: '看到图了', attachments: [] },
  ]);
  assert.equal(turns[0].attachments[0].path, 'out.md');
  assert.equal(turns[0].user.attachments.length, 0);
  assert.equal(turns[1].user.attachments[0].path, 'p.png');
  const side = mergeHistory(null, [{ role: 'user', text: relayed(env()) }, { role: 'assistant', text: '已改' }]);
  assert.equal(side[0].user.text, '');
  assert.equal(side[0].relay.text, '把登录按钮改成蓝色');
});

/* ---------------- 往来卡的条目（RelayCard）：三路一致、组头摘掉、检查结果不出卡、成员侧「已回报」 ---------------- */

const groupBrief = () => [
  '【背景】',
  '【工作组】你是工作组 grp_0a1b2c3d「做登录页」的组员（规划者：Claude Code「规划」）。这一轮的结论写在最后一条回复的最前面，会自动交回规划者；不要自己改计划。',
  '',
  '页面在 web/login',
  '',
  '【任务】',
  '把登录按钮改成蓝色',
].join('\n');

test('往来卡的条目：历史、实时、无头轮开头三路同一份；任务说明的组头只留组号', () => {
  const text = relayed(env({ body: groupBrief() }));
  const hist = turnFromHistory({ id: 't', status: 'completed', items: [um('u1', text)] }).relay.items;
  assert.equal(hist.length, 1);
  assert.equal(hist[0].k, 'in');
  assert.deepEqual(hist[0].from, { agent: 'claude', sessionId: 'c-1', title: '修登录页', name: 'fix-login', open: true });
  assert.equal(hist[0].text, '把登录按钮改成蓝色', '正文是任务那一段');
  assert.equal(hist[0].detail.group, 'grp_0a1b2c3d');
  assert.equal(hist[0].detail.background, '页面在 web/login', '组头摘掉，只剩背景');
  assert.ok(!JSON.stringify(hist[0]).includes('你是工作组'), '组头不进卡');
  const t = newTurn({ text: '甲', live: true });
  applyEvent(t, { type: 'relay', text, source: { agent: 'claude', sessionId: 'c-1', title: '修登录页', kind: 'brief', callId: 'call_0a1b2c3d' } });
  assert.deepEqual(t.rows[0].items, hist, '实时插进来的同一份');
  assert.deepEqual(liveHead(text).relay.items, hist, '/active 的原文同一份');
  // 回报：每条 note 一行
  const back = relayRow('r', relayed(report())).items;
  assert.equal(back.length, 1);
  assert.equal(back[0].k, 'back');
  assert.deepEqual(back[0].notes.map((n) => [n.agent, n.sessionId, n.status, n.text]), [['agy', 'a-1', 'done', '图画好了']]);
});

test('往来卡的条目：总线带来的正文摘要（无前缀）按 source 拼；认不出的转来文字是来源不明的转来卡；检查结果不出卡', () => {
  const src = { agent: 'claude', sessionId: 'c-1', title: '修登录页', name: 'fix-login', relation: 'parent', callId: 'call_0a1b2c3d', kind: 'brief' };
  const bus = liveHead('把登录按钮改成蓝色', src).relay.items;
  assert.equal(bus.length, 1);
  assert.equal(bus[0].k, 'in');
  assert.equal(bus[0].text, '把登录按钮改成蓝色');
  assert.equal(bus[0].brief, true);
  assert.equal(bus[0].call, 'call_0a1b2c3d');
  assert.deepEqual(bus[0].from, { agent: 'claude', sessionId: 'c-1', title: '修登录页', name: 'fix-login', open: true });
  const rep = liveHead('图画好了', { agent: 'agy', sessionId: 'a-1', title: '画图', kind: 'report', userTouched: true }).relay.items;
  assert.equal(rep[0].k, 'back');
  // 结局照来源给的写；来源没带（老服务端）就空着，卡上不画状态词——不能先画成「已完成」、历史载入后又翻成「失败」
  assert.deepEqual(rep[0].notes.map((n) => [n.agent, n.sessionId, n.status, n.user, n.text]), [['agy', 'a-1', '', true, '图画好了']]);
  assert.equal(liveHead('跑不起来', { agent: 'agy', sessionId: 'a-1', title: '画图', kind: 'report', status: 'failed' }).relay.items[0].notes[0].status, 'failed');
  const odd = relayRow('r', relayed('一段不是信封的话')).items;
  assert.equal(odd.length, 1);
  assert.equal(odd[0].k, 'in');
  assert.equal(odd[0].from.agent, '', '来源不明：卡头只有「转来」');
  assert.equal(odd[0].from.open, false);
  assert.equal(odd[0].text, '一段不是信封的话');
  const ci = relayRow('r', relayed('<ci-monitor-event pr="12">检查通过</ci-monitor-event>'));
  assert.equal(ci.rk, 'ci');
  assert.deepEqual(ci.items, [], '拉取请求的检查结果照原来的框画');
});

test('成员侧「已回报」：以转来卡开头的轮按台账对位；没有台账、没交回去的轮不出', () => {
  const head = (key, from, call = '') => ({ key, relay: { items: [{ k: 'in', from: { agent: 'claude', sessionId: from, title: '', name: '', open: true }, call }] } });
  const turns = [head('k1', 'c-1', 'call_00000001'), { key: 'k2', relay: null }, head('k3', 'c-1'), head('k4', 'c-2')];
  assert.equal(sentByTurn(turns, []).size, 0, '没有台账就不出');
  const calls = [
    { id: 'call_00000001', dir: 'in', state: 'done', at: 1, endedAt: 5, from: { agent: 'claude', sid: 'c-1', title: '规划' } },
    { id: 'call_00000002', dir: 'in', state: 'collected', at: 6, endedAt: 9, from: { agent: 'claude', sid: 'c-1', title: '规划' } },
    { id: 'call_00000003', dir: 'in', state: 'running', at: 10, from: { agent: 'claude', sid: 'c-2', title: '别处' } },
  ];
  const m = sentByTurn(turns, calls);
  assert.deepEqual([...m.keys()], ['k1', 'k3']);
  assert.deepEqual(m.get('k1'), [{ k: 'sent', to: { agent: 'claude', sessionId: 'c-1', title: '规划' }, at: 5 }]);
  assert.equal(m.get('k3')[0].at, 9);
  assert.equal(m.has('k4'), false, '还在跑的不算交回去了');
});

test('历史里的语音：Codex 的 localAudio 认成 kind:voice，时长取自文件名；侧车有记录时换成侧车的（带波形）', () => {
  const raw = [{ id: 't1', status: 'completed', items: [
    { type: 'userMessage', id: 'u1', content: [{ type: 'text', text: '' }, { type: 'localAudio', path: 'C:/u/uploads/17-codex-voice-3200ms.wav' }] },
    { type: 'agentMessage', id: 'a1', text: '听到了' },
  ] }];
  const only = mergeHistory(raw, []);
  assert.deepEqual(only[0].user.attachments, [{ path: 'C:/u/uploads/17-codex-voice-3200ms.wav', name: '17-codex-voice-3200ms.wav', kind: 'voice', ms: 3200 }]);
  const side = [
    { role: 'user', text: '', attachments: [{ path: 'C:/u/uploads/17-codex-voice-3200ms.wav', name: 'codex-voice-3200ms.wav', kind: 'voice', ms: 3200, peaks: [0.2, 1] }] },
    { role: 'assistant', text: '听到了' },
  ];
  const merged = mergeHistory(raw, side);
  assert.deepEqual(merged[0].user.attachments[0].peaks, [0.2, 1]);
  assert.equal(merged[0].answer, '听到了');
});

test('多步复杂任务（实时事件）：异步提问 / 阶段答复不锁死 write 态、不占最终回答槽；旧回答后有新步骤自动归档；steer 去重', async () => {
  const { answering } = await import('./thread/front.js');
  const t = newTurn({ text: '做全片配音', live: true });
  applyEvent(t, { type: 'tool', tool: { kind: 'bridge_tool', id: 'm1', namespace: 'bridge_media', tool: 'generate_speech', status: 'completed', text: 'ok C:\\m\\11111111-1111-4111-8111-111111111111.wav' } });
  // 异步提问：不进入 turn.answer，不把 status 变成 write，前沿保持可见
  applyEvent(t, {
    type: 'mid-message', itemId: 'call_q1', delivery: 'async',
    text: '选哪把声音？\n- Puck\n- Achird',
    questions: [{ title: '选哪把声音？', options: ['Puck', 'Achird'] }],
  });
  assert.equal(t.answer, '');
  assert.notEqual(t.status, 'write');
  assert.equal(answering(t), false, '异步提问后前沿不被隐藏');
  assert.equal(t.rows.at(-1).kind, 'mid');
  assert.equal(t.rows.at(-1).questions.length, 1);

  // 乐观插话 + SSE 回放同一 id：原地去 pending，绝不重复
  applyEvent(t, { type: 'steer', id: 'st-1', text: 'puck', pending: true });
  applyEvent(t, { type: 'steer', id: 'st-1', text: 'puck' });
  const steers = t.rows.filter((r) => r.kind === 'steer');
  assert.equal(steers.length, 1);
  assert.equal(steers[0].pending, false);

  // 中途出现一段普通 text，随后又来了新工具：旧 text 原地归档为 mid，status 切回 exec，前沿恢复
  applyEvent(t, { type: 'text', itemId: 'a_early', text: '先试好了' });
  t.shown = 4;
  assert.equal(t.status, 'write');
  assert.equal(answering(t), true);
  applyEvent(t, { type: 'tool', tool: { kind: 'command', id: 'c2', status: 'inProgress', command: 'ffprobe a.wav' } });
  assert.equal(t.answer, '');
  assert.equal(t.status, 'exec');
  assert.equal(answering(t), false, '新工具开始后前沿重新出现');
  assert.deepEqual(t.rows.map((r) => r.kind), ['tool', 'mid', 'steer', 'mid', 'cmd']);
  assert.equal(t.rows[3].text, '先试好了');

  // 最终答复 + done
  applyEvent(t, { type: 'text', itemId: 'a_final', text: '全片完成' });
  applyEvent(t, { type: 'done', result: '全片完成' });
  assert.equal(t.answer, '全片完成');
  assert.equal(t.status, 'done');
});

test('多步复杂任务（历史还原）：动态工具提取 contentItems、异步提问与中途普通回复保留在真实位置、轮末不重复', () => {
  const turn = turnFromHistory({
    id: 'turn-4', status: 'completed',
    items: [
      um('u0', relayed(env({ body: '开始全片配音' }))),
      { type: 'dynamicToolCall', id: 's1', namespace: 'bridge_media', tool: 'generate_speech', status: 'completed', success: true, arguments: { text: '开场1' }, contentItems: [{ type: 'inputText', text: '已生成 C:\\m\\aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.wav' }] },
      um('u1', '这个声音太显老了'),
      { type: 'dynamicToolCall', id: 's2', namespace: 'bridge_media', tool: 'generate_speech', status: 'completed', success: true, arguments: { text: '青年版' }, contentItems: [{ type: 'inputText', text: '已生成 C:\\m\\bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.wav' }] },
      { type: 'agentMessage', id: 'call_q', phase: 'final_answer', delivery: 'async', text: '你更喜欢哪把声音？\n- Puck\n- Achird', questions: [{ title: '你更喜欢哪把声音？', options: ['Puck', 'Achird'] }] },
      { type: 'commandExecution', id: 'c1', status: 'completed', command: 'ffprobe x.wav', exitCode: 0 },
      um('u2', 'puck'),
      { type: 'agentMessage', id: 'say1', phase: 'commentary', text: '就用 Puck。' },
      { type: 'agentMessage', id: 'm_mid', phase: 'final_answer', text: '第一段好了' },
      { type: 'commandExecution', id: 'c2', status: 'completed', command: 'ffprobe y.wav', exitCode: 0 },
      { type: 'agentMessage', id: 'm_end', phase: 'final_answer', text: '全部 64 句配音已完成' },
    ],
  });
  assert.equal(turn.relay.head, true);
  assert.deepEqual(
    turn.rows.map((r) => [r.kind, r.text || r.cmd || r.tool]),
    [
      ['tool', '已生成 C:\\m\\aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.wav'],
      ['steer', '这个声音太显老了'],
      ['tool', '已生成 C:\\m\\bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.wav'],
      ['mid', '你更喜欢哪把声音？\n- Puck\n- Achird'],
      ['cmd', 'ffprobe x.wav'],
      ['steer', 'puck'],
      ['say', '就用 Puck。'],
      ['mid', '第一段好了'],
      ['cmd', 'ffprobe y.wav'],
    ],
  );
  assert.equal(turn.answer, '全部 64 句配音已完成');
  // 只有 mid、没有 final_answer 时，finish / mergeHistory 不会把同一段话再复制进 turn.answer
  const onlyMid = newTurn({ text: '问一下', live: true });
  applyEvent(onlyMid, { type: 'mid-message', itemId: 'm1', delivery: 'async', text: '只发了一句异步消息' });
  applyEvent(onlyMid, { type: 'done', result: '只发了一句异步消息' });
  assert.equal(onlyMid.answer, '');
});

test('纯图插话与图文插话在实时、重连和历史中保留图片，连续发图不互相覆盖', () => {
  const turn = newTurn({ text: '开头', live: true });
  const items = [{ type: 'userMessage', content: [{ type: 'text', text: '开头' }] }];
  const events = ['', '', '看图'].map((text, i) => {
    const path = '/uploads/' + i + '.png';
    const id = 'img-' + i;
    const attachments = [{ path, name: i + '.png', kind: 'image' }];
    items.push({ type: 'userMessage', id, content: [...(text ? [{ type: 'text', text }] : []), { type: 'localImage', path }] });
    const ev = { type: 'steer', id, text, attachments };
    applyEvent(turn, { ...ev, pending: true });
    return ev;
  });
  for (const ev of events) {
    applyEvent(turn, ev);
    applyEvent(turn, ev);
  }
  const pick = t => t.rows.map(r => [r.kind, r.id, r.text, r.attachments]);
  assert.equal(turn.rows.length, 3);
  assert.ok(turn.rows.every(r => !r.pending && r.attachments.length === 1));
  assert.deepEqual(pick(turnFromHistory({ items })), pick(turn));
});

test('停下来提问的一轮：续上的那段并回同一轮；提问在更早一页时先留着、翻出来再并', () => {
  const q = { type: 'agentMessage', id: 'q', phase: 'final_answer', delivery: 'async', text: '哪种？\n- A\n- B', questions: [{ title: '哪种？', options: ['A', 'B'] }] };
  const cmd = (id) => ({ type: 'commandExecution', id, command: 'ls ' + id, status: 'completed', exitCode: 0 });
  const user = (text) => ({ type: 'userMessage', content: [{ type: 'text', text }] });
  const reply = '（bridge 转达：用户对你刚才提问的答复。）\n\n问：哪种？\n答：B\n\n（刚才是为等待答复而暂停，不是用户叫停。请接着完成原来的任务。）';
  const a = { id: 'a', status: 'interrupted', startedAt: 100, completedAt: 101, items: [user('做吧'), cmd('c1'), q] };
  const b = { id: 'b', status: 'completed', startedAt: 160, completedAt: 170, items: [user(reply), cmd('c2'), { type: 'agentMessage', id: 'f', phase: 'final_answer', text: '好了' }] };
  const check = (turns) => {
    assert.equal(turns.length, 1);
    const [x] = turns;
    assert.deepEqual([x.id, x.lastId, x.user.text, x.answer, x.status], ['a', 'b', '做吧', '好了', 'done']);
    assert.deepEqual(x.rows.map((r) => r.code || r.kind), ['cmd', 'answered', 'cmd']);
    assert.deepEqual(x.rows[1].data, { question: '哪种？', picked: ['B'], cancelled: false, secret: false });
    assert.equal(x.endedAt - x.startedAt, 70000);
  };
  check(mergeHistory([a, b], []));
  const late = mergeHistory([b], []);
  assert.equal(late.length, 1);
  assert.equal(late[0].user.text, '', '答复的协议原文不当成用户的话');
  check(joinTurns([...mergeHistory([a], []), ...late]));
  // 停在提问上被停掉：侧车里存的提问正文不再画一遍
  const [stopped] = mergeHistory([a], [{ role: 'user', text: '做吧' }, { role: 'assistant', text: q.text + '\n\n*（任务已停止）*', record: { turnId: 'a' } }]);
  assert.equal(stopped.answer, '');
  assert.equal(stopped.rows.at(-1).kind, 'mid');
  // 实时停止时留下的和历史里的一样；会等人的老提问（有服务端请求）历史里没有正文，不补
  const live = newTurn({ live: true });
  const ask = { type: 'question', qid: 'k', questions: [{ question: '哪种？', options: [{ label: 'A' }, { label: 'B' }] }] };
  keepAsked(live, { ...ask, codex: { requestId: 3, itemId: 'q' } });
  assert.equal(live.rows.length, 0);
  keepAsked(live, { ...ask, codex: { requestId: null, itemId: 'q' } });
  assert.deepEqual([live.rows[0].id, live.rows[0].text], [stopped.rows.at(-1).id, stopped.rows.at(-1).text]);
  // 停止那一刻服务端的收卡事件也可能到：不多一行「未回答」，正文也不重复
  applyEvent(live, { ...ask, codex: { requestId: null, itemId: 'q' } });
  applyEvent(live, { type: 'answer', qid: 'k', cancelled: true, by: 'abort' });
  assert.equal(live.rows.length, 1);
  assert.equal(live.rows[0].text, stopped.rows.at(-1).text);
  applyEvent(live, { type: 'answer', qid: 'k', cancelled: true, by: 'user' });
  assert.equal(live.rows.at(-1).code, 'answered', '用户自己跳过的照旧写一行');
});

test('续上的那一段不换这一轮的编号；几段接起来的改动，同一个文件只算一个', () => {
  const turn = newTurn({ live: true });
  applyEvent(turn, { type: 'turn', turnId: 'a' });
  applyEvent(turn, { type: 'turn', turnId: 'b', resumed: true });
  assert.deepEqual([turn.id, turn.lastId], ['a', 'b']);
  applyEvent(turn, { type: 'turn', turnId: 'c' });
  assert.deepEqual([turn.id, turn.lastId], ['c', 'c']);
  const d = parseTurnDiff('diff --git a/x b/x\n+1\ndiff --git a/y b/y\n-1\ndiff --git a/x b/x\n+2\n-1');
  assert.deepEqual(d.files.map((f) => [f.path, f.a, f.d]), [['x', 2, 1], ['y', 0, 1]]);
});

/* ---------------- 没跑成接着跑 ---------------- */

const LIMIT_ERR = { message: 'You’ve hit your usage limit.', codexErrorInfo: 'usageLimitExceeded' };
const rawTurn = (id, text, rest, more = {}) => ({ id, status: 'completed', ...more, items: [{ type: 'userMessage', id: 'u-' + id, content: [{ type: 'text', text }, { type: 'text', text: '' }] }, ...rest] });
const rawCmd = (id) => ({ type: 'commandExecution', id, command: 'npm test', status: 'completed', exitCode: 0 });
const rawSay = (id, text) => ({ type: 'agentMessage', id, phase: 'final_answer', text });
const NUDGE = '（前面的消息因为额度用尽没有完成，已换到另一个账号。请从中断的地方接着完成。）';

test('没跑成接着跑的并回原来那一轮：没有第二条你的话，换号写在换的地方，附件与答复都在', () => {
  const raw = [
    rawTurn('t1', '改一下', [rawCmd('c1')], { status: 'failed', error: LIMIT_ERR }),
    rawTurn('t2', NUDGE, [rawCmd('c2'), rawSay('m2', '改好了')]),
    rawTurn('t3', '谢谢', [rawSay('m3', '不客气')]),
  ];
  const side = [
    { role: 'user', text: '改一下', attachments: [{ path: 'a.png' }] }, { role: 'assistant', text: '改好了', attachments: [{ path: 'out.md' }], record: { turnId: 't1', switches: [{ to: 'b', reason: 'removed' }, { to: 'c', reason: 'rate-limit' }] } },
    { role: 'user', text: '谢谢' }, { role: 'assistant', text: '不客气', record: { turnId: 't3' } },
  ];
  const [one, two, ...rest] = mergeHistory(raw, side);
  assert.equal(rest.length, 0);
  assert.deepEqual([one.id, one.status, one.error, one.user.text.trim(), one.answer], ['t1', 'done', null, '改一下', '改好了']);
  assert.deepEqual(one.rows.map((r) => (r.code === 'switch' ? r.data.reason + '>' + r.data.to : r.id)), ['removed>b', 'c1', 'rate-limit>c', 'c2']);
  assert.deepEqual([one.user.attachments.length, one.attachments.length, two.answer], [1, 1, '不客气']);
  // 侧车按后一段的编号记的老会话也对得上；没记换到哪个号的只说换了
  side[1].record = { turnId: 't2' };
  const [old] = mergeHistory(raw, side);
  assert.deepEqual([old.attachments.length, old.rows.find((r) => r.code === 'switch').data.to], [1, '']);
  // 没换号、原号恢复了接着跑的
  const [same] = mergeHistory([raw[0], rawTurn('t2', NUDGE.replace('，已换到另一个账号', ''), [rawSay('m2', '好')])], []);
  assert.deepEqual(same.rows.map((r) => r.code || r.kind), ['cmd', 'continued']);
  // 还在跑的那一段先不并：它由实时事件重放，前一轮要留着
  const live = mergeHistory([raw[0], rawTurn('t2', NUDGE, [], { status: 'inProgress' })], []);
  assert.deepEqual(live.map((x) => [x.id, x.status, x.user.text.trim()]), [['t1', 'error', '改一下'], ['t2', 'exec', '']]);
});

test('重开停在限额上的会话：提醒卡照样给得出是哪个号；失败原因不再当正文写一遍', () => {
  const raw = [rawTurn('t1', '改一下', [rawCmd('c1')], { status: 'failed', error: LIMIT_ERR })];
  const say = (text, record) => mergeHistory(raw, [{ role: 'user', text: '改一下' }, { role: 'assistant', text, record: { turnId: 't1', ...record } }])[0];
  const a = say('做了一半\n\n*（任务失败：You’ve hit your usage limit.）*', { stuck: { accountId: 'b', why: 'limit', until: 9 } });
  assert.deepEqual([a.answer, a.error.limit.accountId, a.error.limit.until, a.error.limit.kind], ['做了一半', 'b', 9, undefined]);
  const b = say('*（任务失败：You’ve hit your usage limit.）*', {});
  assert.deepEqual([b.answer, b.error.limit.accountId, b.error.limit.past], ['', '', true]);
  assert.equal(say('*（任务失败：x）*', { stuck: { accountId: 'b', why: 'auth' } }).error.limit.kind, 'auth');
  assert.equal(say('*（任务失败：x）*', { stuck: { accountId: 'hub', why: 'limit' } }).error.limit.reason, 'hub');
  // 排队时一起撞了、换号后才答上的：答复记在后面那一轮，不在这里再写一遍
  assert.equal(say('最后的答复', { status: 'done' }).answer, '');
});

test('接着跑的轮记着原来那一轮的编号：再没跑成时还是接着原来那一轮', () => {
  const turn = newTurn({ live: true });
  applyEvent(turn, { type: 'turn', turnId: 't2', root: 't1' });
  assert.deepEqual([turn.id, turn.root], ['t2', 't1']);
});

test('换号接着跑的途中重开：实时重放里已经有的前半段和排队消息，历史里那几轮拿掉；单独接着跑的不拿', () => {
  const past = mergeHistory([
    rawTurn('t0', '更早的', [rawSay('m0', '好')]),
    rawTurn('t1', '甲', [rawCmd('c1')], { status: 'failed', error: LIMIT_ERR }),
    rawTurn('t2', '乙', [], { status: 'failed', error: LIMIT_ERR }),
  ], []);
  const live = newTurn({ text: '甲', live: true });
  const left = () => past.filter((x) => !replayed(live, x)).map((x) => x.id);
  assert.deepEqual(left(), ['t0', 't1', 't2']);
  applyEvent(live, { type: 'turn', turnId: 't1' });
  applyEvent(live, { type: 'steer', id: 'queued:t2', text: '乙' });
  applyEvent(live, { type: 'turn', root: 't2' });
  assert.deepEqual([left(), live.id, live.root], [['t0'], 't1', 't2']);
  const alone = newTurn({ live: true });
  applyEvent(alone, { type: 'turn', turnId: 't3', root: 't2' });
  assert.equal(past.some((x) => replayed(alone, x)), false);
  // 单独接着跑的第一段又撞限额、换号还在跑：历史里它已经并进前一轮，不能连原话一起拿掉
  const joined = mergeHistory([rawTurn('t1', '甲', [], { status: 'failed', error: LIMIT_ERR }), rawTurn('t2', NUDGE, [], { status: 'failed', error: LIMIT_ERR }), rawTurn('t3', NUDGE, [], { status: 'inProgress' })], []);
  const second = newTurn({ live: true });
  applyEvent(second, { type: 'turn', turnId: 't2', root: 't1' });
  assert.deepEqual([joined[0].parts, joined.some((x) => replayed(second, x))], [['t1', 't2'], false]);
});

test('就地接上历史里还在跑的那一段之后往上翻页：它不会被并进前一轮', () => {
  const turns = mergeHistory([rawTurn('t1', '甲', [], { status: 'failed', error: LIMIT_ERR }), rawTurn('t2', NUDGE, [], { status: 'inProgress' })], []);
  Object.assign(turns[1], { live: true, status: 'write' });
  assert.deepEqual(joinTurns(turns).map((x) => x.id), ['t1', 't2']);
});

test('压缩上下文：收到完成才算压完，没压成的不留记录，历史里的都是压完的', () => {
  const begin = { type: 'tool', tool: { kind: 'compaction', id: 'c', status: 'inProgress' } }, end = { type: 'tool', tool: { kind: 'compaction', id: 'c', status: 'completed' } };
  const run = (...evs) => { const t = newTurn({ live: true }); for (const ev of evs) applyEvent(t, ev); return t.rows.filter((r) => r.kind === 'compact').map((r) => r.status); };
  assert.deepEqual(run(begin), ['run']);
  assert.deepEqual(run(begin, end), ['ok']);
  assert.deepEqual(run(begin, end, { type: 'compacted', turnId: 't' }), ['ok'], '旧版多报的一次不另起一行');
  assert.deepEqual(run(begin, { type: 'compacted', turnId: 't' }), ['ok']);
  assert.deepEqual(run({ type: 'compacted', turnId: 't' }), ['ok']);
  assert.deepEqual(run(begin, { type: 'interrupted' }), []);
  assert.deepEqual(run(begin, { type: 'error', message: 'x' }), []);
  assert.deepEqual(run(begin, { type: 'turn', turnId: 't2', resumed: true }), [], '换号接着跑：上一段没压完的不会再有完成通知');
  assert.deepEqual(turnFromHistory({ id: 't', status: 'completed', items: [{ type: 'contextCompaction', id: 'c' }] }).rows.map((r) => [r.kind, r.status]), [['compact', 'ok']]);
});
