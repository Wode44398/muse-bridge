// 用了没引入的名字：查得出哪几种，哪几种不该报。跑法：node --test scripts/check/names.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { missingNames } from './names.mjs';

const names = (file, source) => missingNames([{ file, source }]).map((x) => `${x.name}:${x.line}`);

test('脚本里：漏引用的函数、对象简写都查得出，行号对得上', () => {
  assert.deepEqual(names('src/a.mjs', "import { a } from './a.mjs';\nexport const f = (x) => a(x) + gone(x);\nexport const o = { short };\n"), ['gone:2', 'short:3']);
});

test('组件里：脚本、模板、控件名、事件处理都查，按源码报行号', () => {
  const src = "<script>\n  let { v } = $props();\n  const go = () => helper(v);\n</script>\n\n{#if v}\n  <button onclick={() => open(v, late)}>{label}</button>\n  <Btn>{v}</Btn>\n{/if}\n";
  assert.deepEqual(names('web/src/A.svelte', src).sort(), ['Btn:8', 'helper:3', 'label:7', 'late:7']);
  assert.deepEqual(names('web/src/b.svelte.js', 'let q = $state(1);\nexport const g = () => q + zed;\n'), ['zed:2']);
});

test('不该报的：自带的名字、JSDoc 里的类型、模板里现声明的、只试探有没有的', () => {
  assert.deepEqual(names('src/a.mjs', "/** @param {Foo} x @returns {import('./b.mjs').Bar} */\nexport const f = (x) => structuredClone(x) && process.env.X && Buffer.from('') && new URL('x:') && setImmediate(f);\n"), []);
  assert.deepEqual(names('web/src/A.svelte', '<script>\n  let { list } = $props();\n</script>\n{#snippet row(a)}{a.name}{/snippet}\n{#each list as a, i (a.id)}{@const n = i + 1}{@render row(a)}{n}{/each}\n<svelte:window onresize={() => window.scrollTo(0, 0)} />\n'), []);
  assert.deepEqual(names('src/a.mjs', "export const has = typeof maybeThere !== 'undefined';\n"), []);
});

test('编不过的单列出来，不当成查过了', () => {
  const r = missingNames([{ file: 'web/src/A.svelte', source: '<script>let a = ;</script>' }, { file: 'src/a.mjs', source: 'gone();\n' }]);
  assert.deepEqual([r.length, r.broken], [1, ['web/src/A.svelte']]);
});
