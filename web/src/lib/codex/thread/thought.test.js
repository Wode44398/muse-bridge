import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { thinkTitle, lastSentence, thinkHead, thinkHasBody, holdLatest } from './thought.js';
import { frontLabel } from './front.js';

const RAW = 'The user wants me to look at math.js and explain version 3.5. The **caller** may not expect that. 先说明原因，再给出改法。\n\n1. Read the file.\n2. Add a guard for `b === 0`.\n\nNow let me write';

test('thinkTitle：只认独占一行的小标题，句中的强调不算', () => {
  assert.equal(thinkTitle('**先读文件**\n\n细节\n\n**再改**\n\n…'), '再改');
  assert.equal(thinkTitle('**先读文件**\n\n细节\n\n**再改**'), '再改');   // 摘要的最后一段可能只有标题
  assert.equal(thinkTitle('**先读'), '');
  assert.equal(thinkTitle('The **caller** may not'), '');
  assert.equal(thinkTitle('先看一下。\n**注意**'), '');                    // 原文：这一行可能还没写完
  assert.equal(thinkTitle('先看一下。\n**分析**\n接着'), '分析');
});

test('lastSentence：只取写完的整句，小数、文件名、序号、代码块都不断错', () => {
  assert.equal(lastSentence('The user wants me to look at math.js'), '');
  assert.equal(lastSentence('Look at math.js and 3.5 first. Then'), 'Look at math.js and 3.5 first.');
  assert.equal(lastSentence('Look at 3.'), '');                            // 后面可能是 3.5
  assert.equal(lastSentence('先说明原因。再给'), '先说明原因。');
  assert.equal(lastSentence('Steps:\n\n1. '), 'Steps:');
  assert.equal(lastSentence('- The **caller** uses `b`.\n'), 'The caller uses b.');
  assert.equal(lastSentence('看代码：\n```js\nif (a !== b) throw x;\n'), '看代码：');
  assert.equal(lastSentence('x'.repeat(130) + '\n', 100).length, 100);
  assert.equal(lastSentence(''), '');
});

test('thinkHead / thinkHasBody：写完收成一行，有别的内容才让展开', () => {
  assert.equal(thinkHead('**先读文件**\n\n细节\n\n**再改**\n\n…'), '再改');
  assert.equal(thinkHead('第一段\n\n最后一段第一行\n第二行'), '最后一段第一行');
  assert.equal(thinkHead('先看\n\nThe **caller** may not expect that.'), 'The caller may not expect that.');
  assert.equal(thinkHead(''), '');
  assert.equal(thinkHead('x'.repeat(130), 100).length, 100);
  assert.equal(thinkHasBody('**只有标题**', '只有标题'), false);
  assert.equal(thinkHasBody('**标题**\n\n正文', '标题'), true);
  assert.equal(thinkHasBody('只有 **一** 句', thinkHead('只有 **一** 句')), false);
  assert.equal(thinkHasBody('x'.repeat(130), thinkHead('x'.repeat(130))), true);
});

test('原文思考逐字写进来：前沿只在写完一句时换字，不跟着每个字变', () => {
  const seen = [];
  for (let i = 1; i <= RAW.length; i++) {
    const { key, head } = frontLabel({ live: true, status: 'think', rows: [{ kind: 'think', text: RAW.slice(0, i) }] });
    if (seen.at(-1)?.head !== head) seen.push({ key, head });
  }
  assert.deepEqual(seen, [
    { key: 'think', head: '' },
    { key: 'line', head: 'The user wants me to look at math.js and explain version 3.5.' },
    { key: 'line', head: 'The caller may not expect that.' },
    { key: 'line', head: '先说明原因，再给出改法。' },
    { key: 'line', head: 'Read the file.' },
    { key: 'line', head: 'Add a guard for b === 0.' },
  ]);
});

test('holdLatest：第一句立刻出，之后停够再换成最新的；清空后重新立刻出', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const out = [];
    const h = holdLatest((s) => out.push(s), 1000);
    h.push('一'); h.push('二'); h.push('三');
    assert.deepEqual(out, ['一']);
    mock.timers.tick(999);
    assert.deepEqual(out, ['一']);
    mock.timers.tick(1);
    assert.deepEqual(out, ['一', '三']);
    mock.timers.tick(5000);
    h.push('四');
    assert.deepEqual(out, ['一', '三', '四']);
    h.push('五'); h.push('');
    mock.timers.tick(5000);
    assert.deepEqual(out, ['一', '三', '四', '']);
    h.push('六'); h.push('七'); h.stop();
    mock.timers.tick(5000);
    assert.deepEqual(out, ['一', '三', '四', '', '六']);
  } finally { mock.timers.reset(); }
});
