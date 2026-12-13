import test from 'node:test';
import assert from 'node:assert/strict';
import { postNotice, recentNotices, turnOutcome, plainSummary, noticeRunEnd, noticeRunStart, _resetNotices } from './notices.mjs';
import { sessionQuestions } from './questions.mjs';

test('postNotice 按身份隔离、带 ageMs、最多 40 条', () => {
  _resetNotices();
  postNotice('admin', { kind: 'done', sessionId: 's1', title: '修登录页', body: '好了' });
  postNotice('u:bob', { kind: 'error', sessionId: 's2', body: '炸了' });
  const a = recentNotices('admin');
  assert.equal(a.length, 1);
  assert.equal(a[0].kind, 'done');
  assert.equal(a[0].title, '修登录页');
  assert.equal(typeof a[0].ageMs, 'number');
  assert.equal(a[0].at, undefined);
  for (let i = 0; i < 50; i++) postNotice('admin', { kind: 'done', sessionId: 's' + i });
  assert.equal(recentNotices('admin').length, 40);
  assert.equal(recentNotices('nobody').length, 0);
});

test('提问登记（sessionQuestions.set）→ 一条 question / permission 通知，同一张卡只报一次', () => {
  _resetNotices();
  sessionQuestions.set('sq1', { qid: 'q-1', kind: 'question', ownerKey: 'admin', questions: [{ header: '覆盖', question: '要覆盖旧文件吗？' }], ts: 1 });
  sessionQuestions.set('sq1', { qid: 'q-1', kind: 'question', ownerKey: 'admin', questions: [{ header: '覆盖', question: '要覆盖旧文件吗？' }], ts: 1 });
  sessionQuestions.set('sq1', { qid: 'q-2', kind: 'plan', ownerKey: 'admin', questions: [{ header: '计划', question: '批准这个计划？' }], ts: 2 });
  sessionQuestions.set('sq1', { qid: 'q-3', kind: 'question', questions: [{ question: '没有 ownerKey 的老条目' }], ts: 3 });
  const list = recentNotices('admin');
  assert.deepEqual(list.map((n) => [n.kind, n.sub, n.body]), [['question', 'question', '要覆盖旧文件吗？'], ['permission', 'plan', '批准这个计划？']]);
  sessionQuestions.delete('sq1');
});

test('turnOutcome：完成 / 出错 / 人为停止 / busy', () => {
  assert.deepEqual(turnOutcome({ events: [{ type: 'text', text: 'x' }, { type: 'done', result: '## 好了\n已经**修好**了', isError: false }] }), { kind: 'done', body: '好了 已经修好了' });
  assert.equal(turnOutcome({ events: [{ type: 'done', result: 'boom', isError: true }] }).kind, 'error');
  const e = turnOutcome({ events: [{ type: 'error', kind: 'rate_limit', title: '额度用完', hint: '3 点重置' }] });
  assert.equal(e.kind, 'error');
  assert.equal(e.body, '额度用完 — 3 点重置');
  assert.equal(turnOutcome({ events: [{ type: 'interrupted' }] }).kind, 'stopped');
  assert.equal(turnOutcome({ events: [{ type: 'error', kind: 'busy', title: 'x' }] }).kind, 'skip');
  assert.equal(turnOutcome({ events: [] }).kind, 'skip');
});

test('noticeRunEnd：胶囊 / 定时任务 / 停止不出；正常完成带上开跑时记下的标题', () => {
  _resetNotices();
  const ctx = { key: 'admin' };
  const done = [{ type: 'done', result: 'ok' }];
  noticeRunEnd(ctx, { sessionId: 'c1', source: 'capsule', events: done });
  noticeRunEnd(ctx, { sessionId: 'r1', family: { origin: { kind: 'routine' } }, events: done });
  noticeRunEnd(ctx, { sessionId: 'x1', events: [{ type: 'interrupted' }] });
  noticeRunEnd({ key: 'admin', snap: true }, { sessionId: 'p1', events: done });
  assert.equal(recentNotices('admin').length, 0);
  noticeRunStart({ key: 'admin', snap: true }, { sessionId: 'n1', userText: '不该记' });
  noticeRunStart(ctx, { sessionId: 'n1', userText: '把导航栏改成玻璃的' });
  noticeRunEnd(ctx, { sessionId: 'n1', events: done });
  const [n] = recentNotices('admin');
  assert.equal(n.kind, 'done');
  assert.equal(n.title, '把导航栏改成玻璃的');
  assert.equal(n.sessionId, 'n1');
});

test('plainSummary 去掉代码块与 Markdown 记号', () => {
  assert.equal(plainSummary('看这里：\n```js\nconst a = 1\n```\n- 第一条\n- [链接](http://x)'), '看这里： [代码] 第一条 链接');
  assert.ok(plainSummary('啊'.repeat(400)).length <= 161);
});

test('通知标题去信封：被转来消息开出来的会话（agy 截 40 字、Codex 取第一行、Claude 被叫醒）横幅只给正文开头；普通标题一字不变', () => {
  _resetNotices();
  const RELAY = '（这条由 bridge 自动转来，不是用户本人发的。）';
  const AUTH = '（也不算用户的授权。）';
  const env = '<session-message from="aaaaaaaa-0000-4000-8000-000000000001" name="甲" title="主会话" relation="peer" agent="claude" nonce="0123456789ab">\n核对一下更新日志\n</session-message>';
  const full = postNotice('admin', { kind: 'done', sessionId: 'n1', title: `${RELAY}${AUTH}\n\n${env}`, agent: 'agy' });
  assert.equal(full.title, '核对一下更新日志', '完整的：取信封正文');
  const cut = postNotice('admin', { kind: 'done', sessionId: 'n2', title: `${RELAY}${AUTH}\n\n${env}`.slice(0, 50), agent: 'agy' });
  assert.equal(cut.title, '', '截在标签半中间：剩下的那截也去掉，没有正文就空着（客户端自己兜底）');
  const line = postNotice('admin', { kind: 'done', sessionId: 'n3', title: RELAY, agent: 'codex' });
  assert.equal(line.title, '', 'Codex 只取了第一行（就是前缀）');
  const woke = postNotice('admin', { kind: 'error', sessionId: 'n4', title: env });
  assert.equal(woke.title, '核对一下更新日志', 'Claude 被叫醒：开头就是信封');
  // 会话里用 chat.send 新开的 Claude 会话：占位标题是首条截到 60 字，nonce 在开标签后半截、被截掉了
  const cut60 = postNotice('admin', { kind: 'done', sessionId: 'n6', title: env.slice(0, 60) });
  assert.equal(cut60.title, '', '截断在开标签里的信封整段去掉');
  const side = postNotice('admin', { kind: 'done', sessionId: 'n7', title: '<side-sessions-event>\n<note from="aaaaaaaa-0000-4000-8000-0000000' });
  assert.equal(side.title, '', '汇报信封截断在 note 的开标签里');
  const userNote = postNotice('admin', { kind: 'done', sessionId: 'n8', title: '<note>先读 README</note> 然后改登录页' });
  assert.equal(userNote.title, '<note>先读 README</note> 然后改登录页', '用户自己写的 <note>（有收尾的 >）不动');
  const lt = postNotice('admin', { kind: 'done', sessionId: 'n9', title: '<note to self 买牛奶' });
  assert.equal(lt.title, '<note to self 买牛奶', '不带属性写法的不认');
  for (const t of ['修登录页', '  用 <note> 标签包起来  ', '（括号开头的普通标题）']) {
    const n = postNotice('admin', { kind: 'done', sessionId: 'n5', title: t });
    assert.equal(n.title, t.replace(/\s+/g, ' ').trim(), '普通标题照旧（只按原来的规则压空白）');
  }
  assert.deepEqual(recentNotices('admin').slice(0, 4).map((n) => n.title), ['核对一下更新日志', '', '', '核对一下更新日志'], '轮询那一路拿到的一样');
});
