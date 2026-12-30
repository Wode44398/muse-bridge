import test from 'node:test';
import assert from 'node:assert/strict';
import { agentEnding, dropEchoedError, withFinal } from './agentTranscript.js';

const ERR = 'API Error: 400 指定的模型「nope」不存在，请求未发送。';
const text = (s) => ({ kind: 'text', text: s });
const tools = { kind: 'tools', tools: [{ name: 'Read' }] };

test('整段就是报错：正文那份去掉，前面的条目原样保留', () => {
  assert.deepEqual(dropEchoedError([text('先看一眼'), tools, text(ERR + '\n')], ERR), [text('先看一眼'), tools]);
  assert.deepEqual(dropEchoedError([text(ERR)], ERR), []);
});

test('报错接在正文后面并成了一段：只去掉报错，正文留着', () => {
  assert.deepEqual(dropEchoedError([text('已核对两处。\n\n' + ERR)], ERR), [text('已核对两处。')]);
});

test('对不上就不动：没有报错、末尾不是正文、红字是截短过的、正文只是提到了它', () => {
  const same = (list, err) => assert.equal(dropEchoedError(list, err), list);
  same([text(ERR)], '');
  same([text(ERR), tools], ERR);
  same([text(ERR)], ERR.slice(0, 12) + '…');
  same([text('原文是：' + ERR)], ERR);
  same([], ERR);
});

test('不改入参', () => {
  const list = [text('已核对两处。\n\n' + ERR)];
  dropEchoedError(list, ERR);
  assert.deepEqual(list, [text('已核对两处。\n\n' + ERR)]);
});

// —— 后台单个子 agent：CLI 只给一句模板「Agent "<描述>" failed: <报错>」，历史里落在 task.error，直播里落在 task.result ——
const SAID = `Agent "看一眼 "入口" 文件" failed: ${ERR}`;
const view = (task, entries) => { const e = agentEnding(task); return { error: e.error, shown: withFinal(dropEchoedError(entries, e.error), e.final) }; };

test('后台子 agent 失败：历史与直播两种来路，都只剩红字一份，不带 CLI 的模板前缀', () => {
  for (const task of [{ status: 'failed', error: SAID, summary: SAID }, { status: 'failed', result: SAID, summary: SAID }, { status: 'failed', error: SAID, result: SAID }]) {
    assert.deepEqual(view(task, [text(ERR)]), { error: ERR, shown: [] });
    assert.deepEqual(view(task, [text('先看一眼'), tools, text(ERR)]), { error: ERR, shown: [text('先看一眼'), tools] });
  }
});

test('接口报错：CLI 2.1.35x 另包一句开头和一个括号。前台后台、历史直播都只剩红字一份，括号留着', () => {
  const DETAIL = ' (error type unknown, HTTP 400, model sent to the API: main-pro)';
  const wrapped = `Agent terminated early due to an API error: ${ERR}${DETAIL}`;
  for (const said of [wrapped, `Agent "核对接口" failed: ${wrapped}`]) for (const task of [{ status: 'failed', error: said }, { status: 'failed', result: said }]) {
    assert.deepEqual(view(task, [text(ERR)]), { error: ERR + DETAIL, shown: [] });
    assert.deepEqual(view(task, [text('写到一半\n\n' + ERR)]), { error: ERR + DETAIL, shown: [text('写到一半')] });
  }
  // 有部分输出的，CLI 把它附在报错后面：那段正文里本来就有
  const partial = `${wrapped}\n\nEverything below is PARTIAL output recovered from the agent before it was cut off. The agent did NOT finish its task.\n\n写到一半`;
  assert.deepEqual(view({ status: 'failed', error: partial }, [text('写到一半'), tools, text(ERR)]), { error: ERR + DETAIL, shown: [text('写到一半'), tools] });
});

test('失败时已经写出来的结论照旧留着；报错与正文对不上时两份都在', () => {
  assert.deepEqual(view({ status: 'failed', error: ERR, result: '已核对两处' }, []), { error: ERR, shown: [text('已核对两处')] });
  assert.deepEqual(view({ status: 'failed', result: SAID }, [text('写到一半')]), { error: ERR, shown: [text('写到一半')] });
  assert.deepEqual(agentEnding({ status: 'failed', error: 'Agent "x" failed: ' }), { error: 'Agent "x" failed:', final: '' });
});

test('没失败：最终回复照原来的取法，正文里提到那句模板也不动', () => {
  assert.deepEqual(agentEnding({ status: 'completed', result: 'ok' }), { error: '', final: 'ok' });
  assert.deepEqual(agentEnding({ status: 'completed', summary: SAID }), { error: '', final: SAID });
  assert.deepEqual(agentEnding({ status: 'running', summary: 'x', error: 'y' }), { error: '', final: '' });
  assert.deepEqual(agentEnding(null), { error: '', final: '' });
});

test('withFinal：正文已经有就不重复，正文是截断的前一段就换成全文', () => {
  assert.deepEqual(withFinal([text('答复全文')], '答复…'), [text('答复全文')]);
  assert.deepEqual(withFinal([text('答复')], '答复全文'), [text('答复全文')]);
  assert.deepEqual(withFinal([tools], '答复'), [tools, text('答复')]);
  assert.deepEqual(withFinal([tools], ''), [tools]);
});
