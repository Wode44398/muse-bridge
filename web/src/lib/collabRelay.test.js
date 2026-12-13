// Antigravity / Codex 两页的跨 agent 往来（lib/collabRelay.js）：转来消息的来源与正文、会话行首「谁开的」、工具里写的会话目标。
// 信封原文照服务端 src/runtime/session-family/envelopes.mjs 的拼法手写（属性顺序 from name title relation agent call kind nonce），
// 转发前缀照 modules/agy/server/mcp/relay-note.mjs（agy 两句）与 modules/codex/server/tools/relay-text.mjs（Codex 一句）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { relayView, fromOf, originIndex, sessionLookup, spawnedSession } from './collabRelay.js';

const NOTE = '（这条由 bridge 自动转来，不是用户本人发的。）';
const AUTH = '（也不算用户的授权。）';
const OLD_AUTH = '（非用户本人发言，也不算用户的授权。）';
const HINT = '<session-hint>这是另一个会话经 bridge 发来的消息，不是用户本人说的。用 sessions(action:"send") 回复。</session-hint>';
const msg = ({ agent = 'claude', from = 'c-1', title = '修登录页', body = '把登录按钮改成蓝色', brief = false } = {}) =>
  `<session-message from="${from}" name="fix-login" title="${title}" relation="parent"${agent ? ` agent="${agent}"` : ''} call="call_0a1b2c3d"${brief ? ' kind="brief"' : ''} nonce="a1b2c3d4e5f6">\n${body}\n</session-message>`;
const note = ({ agent = 'codex', from = 'cx-9', title = '跑测试', text = '测试全过', receipt = false, status = 'done' } = {}) =>
  `<note from="${from}" name="tests" title="${title}" status="${status}"${agent ? ` agent="${agent}"` : ''} call="call_00000001"${receipt ? ' receipt="1"' : ''} nonce="a1b2c3d4e5f6">\n${text}\n</note>`;
const event = (...notes) => `<side-sessions-event>\n你开的子会话现在都停下了，下面是它们最新汇报的开头。\n${notes.join('\n')}\n</side-sessions-event>`;
const agyText = (env) => `${NOTE}${AUTH}\n\n${env}`;
const codexText = (env) => `${NOTE}\n\n${env}`;

test('消息：agy 两句前缀、Codex 一句前缀都认；来源、正文、一行预览；提示不显示', () => {
  for (const [text, host] of [[agyText(msg() + '\n\n' + HINT), 'agy'], [codexText(msg() + '\n\n' + HINT), 'codex'], [`${NOTE}${OLD_AUTH}\n\n${msg()}`, 'agy']]) {
    const v = relayView(text, { host });
    assert.equal(v.kind, 'message');
    assert.deepEqual(v.from, { agent: 'claude', sessionId: 'c-1', title: '修登录页', name: 'fix-login' });
    assert.equal(v.text, '把登录按钮改成蓝色');
    assert.equal(v.peek, '把登录按钮改成蓝色');
    assert.ok(!v.text.includes('<') && !v.text.includes('send'), '标签与只给模型看的提示不进正文');
    assert.ok(v.body.startsWith('<session-message'), 'body 是去掉前缀后的原文');
  }
});

test('信封里 agent 为空 = 和收信的同一家：换成 host', () => {
  assert.equal(relayView(codexText(msg({ agent: '' })), { host: 'codex' }).from.agent, 'codex');
  assert.equal(relayView(agyText(msg({ agent: '' })), { host: 'agy' }).from.agent, 'agy');
  assert.equal(relayView(agyText(msg({ agent: 'dimensio' })), { host: 'agy' }).from.agent, 'dimensio');
});

test('回报与回执：逐条 note；来源取第一条；正文是各条正文', () => {
  const r = relayView(agyText(event(note(), note({ agent: 'claude', from: 'c-2', title: '写文档', text: '文档写好' }))), { host: 'agy' });
  assert.equal(r.kind, 'report');
  assert.deepEqual(r.from, { agent: 'codex', sessionId: 'cx-9', title: '跑测试', name: 'tests' });
  assert.equal(r.notes.length, 2);
  assert.deepEqual(r.notes[1], { agent: 'claude', sessionId: 'c-2', title: '写文档', name: 'tests', status: 'done', text: '文档写好' });
  assert.equal(r.text, '测试全过\n\n文档写好');
  assert.ok(!r.text.includes('子会话现在都停下'), '引言不显示');
  const rc = relayView(codexText(event(note({ agent: 'agy', from: 'a-1', receipt: true, text: '' }))), { host: 'codex' });
  assert.equal(rc.kind, 'receipt');
  assert.equal(rc.from.agent, 'agy');
});

test('没有逐条 note 的旧写法、CI 事件、不是信封的转来文字：认不出来源，正文去掉标签', () => {
  const old = relayView(agyText('<side-sessions-event from="x">做完了，改了 3 个文件</side-sessions-event>'), { host: 'agy' });
  assert.equal(old.kind, 'report');
  assert.equal(old.from, null);
  assert.equal(old.peek, '做完了，改了 3 个文件');
  const ci = relayView(agyText('<ci-monitor-event pr="12">检查失败：lint</ci-monitor-event>'), { host: 'agy' });
  assert.equal(ci.kind, 'ci');
  assert.equal(ci.text, '检查失败：lint');
  const plain = relayView(codexText('随便一段话'), { host: 'codex' });
  assert.equal(plain.kind, 'other');
  assert.equal(plain.text, '随便一段话');
  assert.equal(relayView('用户自己说的话'), null);
  assert.equal(relayView(''), null);
});

test('截断的半截（总线里的 200 字）：来源从开标签读，正文取得到多少算多少', () => {
  const full = codexText(msg({ agent: 'agy', from: 'a-7', title: '画图', body: '很长的正文'.repeat(40) }));
  const cut = relayView(full.slice(0, 200), { host: 'codex' });
  assert.equal(cut.kind, 'message');
  assert.deepEqual(cut.from, { agent: 'agy', sessionId: 'a-7', title: '画图', name: 'fix-login' });
  assert.ok(cut.text.startsWith('很长的正文'));
  const head = relayView(full.slice(0, 60), { host: 'codex' });
  assert.equal(head.from, null, '开标签都没截全：认不出');
  assert.equal(head.text, '');
});

test('服务端给的结构化来源（实时事件的 source、总线的 relaySource）优先', () => {
  const src = { agent: 'dimensio', sessionId: 'd-1', title: '整理', name: '', relation: 'child', callId: '', kind: 'receipt' };
  const v = relayView(codexText('正文被截掉了'), { source: src, host: 'codex' });
  assert.equal(v.kind, 'receipt');
  assert.deepEqual(v.from, { agent: 'dimensio', sessionId: 'd-1', title: '整理', name: '' });
  assert.equal(relayView(codexText(msg()), { source: { ...src, kind: 'brief' }, host: 'codex' }).kind, 'message');
  assert.equal(fromOf({ agent: '', sessionId: 'x' }, 'agy').agent, 'agy');
  assert.equal(fromOf(null), null);
});

const links = [
  { id: 'a-1', agent: 'agy', parent: 'c-1', parentAgent: 'claude', parentTitle: ' 界面联调 ', title: '画图', name: 'draw', toolUseId: 'toolu_1' },
  { id: 'a-2', agent: 'agy', parent: 'cx-1', parentAgent: 'codex', title: '查资料', name: 'look' },
  { id: 'cx-2', agent: 'codex', parent: 'a-1', parentAgent: 'agy', title: '跑测试', name: 'tests' },
  { id: 'c-3', agent: 'claude', parent: 'cx-1', parentAgent: 'codex', title: '写文档', name: 'docs' },
  { id: 'a-3', agent: 'agy', parent: '', parentAgent: 'claude', title: '断了的', name: 'x' },
];

test('会话行首「谁开的」：只收子会话是这一家的、父会话还在的', () => {
  const agy = originIndex(links, 'agy');
  assert.deepEqual([...agy.keys()], ['a-1', 'a-2']);
  assert.deepEqual(agy.get('a-1'), { agent: 'claude', sessionId: 'c-1', title: '界面联调' }, '带上父会话标题；多出来的 toolUseId 不碍事');
  assert.deepEqual(agy.get('a-2'), { agent: 'codex', sessionId: 'cx-1', title: '' }, '没有 parentTitle 时为空');
  assert.deepEqual(originIndex(links, 'codex').get('cx-2'), { agent: 'agy', sessionId: 'a-1', title: '' });
  assert.equal(originIndex(null, 'agy').size, 0);
});

test('工具里写的会话目标：<agent>:<id>、id、名字、父会话；调用号与工作组不可点', () => {
  assert.deepEqual(sessionLookup('agy:a-9', links), { agent: 'agy', sessionId: 'a-9' });
  assert.deepEqual(sessionLookup('c-3', links), { agent: 'claude', sessionId: 'c-3' });
  assert.deepEqual(sessionLookup('tests', links), { agent: 'codex', sessionId: 'cx-2' });
  assert.deepEqual(sessionLookup('cx-1', links), { agent: 'codex', sessionId: 'cx-1' }, '只作为父会话出现的也认');
  assert.equal(sessionLookup('call_0a1b2c3d', links), null);
  assert.equal(sessionLookup('grp_12345678', links), null);
  assert.equal(sessionLookup('没见过', links), null);
  assert.equal(sessionLookup('', links), null);
});

test('start_session 开出来的会话：结果里的 id 优先，没有就按父子关系对标题 / 名字', () => {
  const result = '已开出 Antigravity 会话「画图」（id: a-77，name: draw），它正在后台干活。';
  assert.deepEqual(spawnedSession({ args: { agent: 'agy', title: '画图' }, result }), { agent: 'agy', sessionId: 'a-77' });
  assert.deepEqual(spawnedSession({ args: { title: '写文档' }, result: '已开出 Claude 子会话「写文档」（id: 1b2c-3d，name: docs）' }), { agent: 'claude', sessionId: '1b2c-3d' });
  assert.equal(spawnedSession({ args: { agent: 'codex', title: 'x' }, result: '（调用: call_0a1b2c3d）会话 id 还在分配' }), null);
  assert.deepEqual(spawnedSession({ args: { agent: 'claude', title: '写文档' }, sid: 'cx-1', host: 'codex', links }), { agent: 'claude', sessionId: 'c-3' });
  assert.deepEqual(spawnedSession({ args: { agent: 'agy', name: 'look' }, sid: 'cx-1', host: 'codex', links }), { agent: 'agy', sessionId: 'a-2' });
  assert.equal(spawnedSession({ args: { title: '写文档' }, sid: 'cx-other', host: 'codex', links }), null, '父会话对不上不认');
  // 没开成的回话不算：里面列的项目 id 不是会话，也不去按标题找（同一轮里先被拒、再重试成功时，被拒的那次不能顶替成功的那条）
  for (const failed of [
    '没有开：这个文件夹的协作空间开着「先问我」，用户没有同意。',
    '没能开出会话：没有叫「x」的项目。能用的项目：「foo」（id: p1）',
    '开不了新会话：这条会话已经开了 8 个子会话，到上限了。',
    '「写文档」没能开起来：模型服务连接失败（id: e-9）',
    '当前会话还没建立好，稍后再试。',
  ]) assert.equal(spawnedSession({ args: { agent: 'claude', title: '写文档' }, result: failed, sid: 'cx-1', host: 'codex', links }), null, failed);
  // 同标题的几次调用按先后一一对应：前面认走的（taken）后面不再认，取最早的那条；不传 taken 时与原来一样取第一条
  const two = [{ id: 'c-9', parent: 'cx-1', parentAgent: 'codex', agent: 'claude', title: '代码审查', at: 9 }, { id: 'c-5', parent: 'cx-1', parentAgent: 'codex', agent: 'claude', title: '代码审查', at: 5 }];
  const taken = new Set();
  const first = spawnedSession({ args: { title: '代码审查' }, sid: 'cx-1', host: 'codex', links: two, taken });
  taken.add(first.sessionId);
  const second = spawnedSession({ args: { title: '代码审查' }, sid: 'cx-1', host: 'codex', links: two, taken });
  assert.deepEqual([first.sessionId, second.sessionId], ['c-5', 'c-9']);
  taken.add(second.sessionId);
  assert.equal(spawnedSession({ args: { title: '代码审查' }, sid: 'cx-1', host: 'codex', links: two, taken }), null, '都认走了就没有了');
  assert.equal(spawnedSession({ args: { title: '代码审查' }, sid: 'cx-1', host: 'codex', links: two }).sessionId, 'c-9');
});

test('正文里提到 <ci-monitor-event 的会话消息不是 CI 事件：按会话消息认来源，提示不进正文', () => {
  const body = '我看了 <ci-monitor-event>检查失败</ci-monitor-event> 的格式，照着改';
  for (const [text, host] of [[agyText(msg({ agent: 'codex', from: 'cx-1', title: '跑测试', body }) + '\n\n' + HINT), 'agy'], [codexText(msg({ agent: 'agy', from: 'a-1', title: '画图', body })), 'codex']]) {
    const v = relayView(text, { host });
    assert.equal(v.kind, 'message');
    assert.equal(v.from.sessionId, host === 'agy' ? 'cx-1' : 'a-1');
    assert.equal(v.text, body);
    assert.ok(!v.text.includes('session-hint') && !v.text.includes('send'), '只给模型看的提示不进正文');
  }
  // 回报正文里提到也一样
  const rep = relayView(agyText(event(note({ text: '格式是 <ci-monitor-event> 开头' }))), { host: 'agy' });
  assert.equal(rep.kind, 'report');
  assert.equal(rep.from.agent, 'codex');
  // 带实时来源：一律按来源，不会出现「CI」又挂着来源
  const src = { agent: 'codex', sessionId: 'cx-1', title: '跑测试', name: 'tests', kind: 'message' };
  const live = relayView(agyText('<ci-monitor-event>正文被截了'), { source: src, host: 'agy' });
  assert.equal(live.kind, 'message');
  assert.equal(live.from.agent, 'codex');
  // 真的 CI 事件：去掉前缀之后开头就是这个标签、没有会话信封、没有实时来源
  assert.equal(relayView(agyText('  <ci-monitor-event pr="3">检查失败</ci-monitor-event>'), { host: 'agy' }).kind, 'ci');
  // 不是信封、标签夹在中间：不认成 CI
  const mid = relayView(codexText('说明：<ci-monitor-event>x</ci-monitor-event>'), { host: 'codex' });
  assert.notEqual(mid.kind, 'ci');
});
