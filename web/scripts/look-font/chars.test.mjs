import test from 'node:test';
import assert from 'node:assert/strict';
import { audit, charsIn, faces } from './chars.mjs';

test('只收会显示出来的字：注释、样式不算，地址里的双斜杠不当注释', () => {
  const s = [...charsIn("<!-- 注 -->\n/* 释 */\n// 行\nconst a = t('页名？'), u = 'https://x/甲'; // 尾\n<style>.a::before { content: '样'; }</style>")].sort().join('');
  assert.equal(s, [...'页名？甲'].sort().join(''));
});

test('漏字：首屏与分片里都没有才算；只在分片里的另列', () => {
  const list = faces('@font-face { src: url(./core.woff2) format("woff2"); unicode-range: U+9875, U+540D; }\n@font-face { src: url(./01.woff2); unicode-range: U+4E00-4E02; }');
  assert.deepEqual(list.map((f) => [f.file, f.has.size]), [['core.woff2', 2], ['01.woff2', 3]]);
  const r = audit(new Map([['页', 'a'], ['一', 'b'], ['龘', 'c']]), list); assert.deepEqual(r, { missing: [['龘', 'c']], late: [['一', 'b']] });
});
