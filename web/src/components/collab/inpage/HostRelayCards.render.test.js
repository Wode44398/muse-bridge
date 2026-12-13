// node --test web/src/components/collab/inpage/HostRelayCards.render.test.js
// dimensio 页的往来卡包装层（HostRelayCards.svelte，宿主经 setCollabHost 交给 harness 的那一层）真编真渲染一遍（服务端渲染，不起浏览器）。
// 编法同 inpage.render.test.js：组件、Row、Mark 与纯函数用原件；换成桩的是词条、长按手势、calm.js、数据来源（wiring.js）。
// 数据来源用「数据层没连上」的空壳——往来卡只认信封，这时也要照样画（方案第 6 节）。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { createRawSnippet } from 'svelte';
import { briefText, reportText, GOAL, BRIEF, BACKGROUND } from '../../../../scripts/collab-qa/pages.mjs';
import { outItem, sentItem } from '../../../lib/collab/relayCore.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const COLLAB = join(HERE, '..');
const SRC = join(COLLAB, '..', '..');

const dir = mkdtempSync(join(tmpdir(), 'collab-hostrelay-ssr-'));
after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch {} });
writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
mkdirSync(join(dir, 'stubs'));
writeFileSync(join(dir, 'stubs', 'i18n.js'), `const fill = (s, p) => String(s).replace(/\\{(\\w+)\\}/g, (m, k) => (p && p[k] != null ? String(p[k]) : m));
export const t = (s, p) => fill(s, p);
export const tc = (ctx, s, p) => fill(s, p);`);
writeFileSync(join(dir, 'stubs', 'long-press.js'), 'export const longPress = () => ({});');
writeFileSync(join(dir, 'stubs', 'fade-overflow.js'), 'export const fadeOverflow = () => ({});');
writeFileSync(join(dir, 'stubs', 'calm.js'), 'export const calm = () => false;');
// 数据层没连上：视图是空的、台账是空的；能跳（不是聊天快照的访客）
writeFileSync(join(dir, 'stubs', 'wiring.js'), `export const opened = [];
export const pageSource = { on: false, now: 0, view: () => ({ spaces: [], groups: {}, sess: {}, gmeta: {} }), use: () => () => {},
  useCalls: () => () => {}, callsOf: () => [], canOpen: true, open: (o) => { opened.push(o); }, opening: null };`);
const stub = (f) => pathToFileURL(join(dir, 'stubs', f)).href;
const STUB = new Map([
  [join(SRC, 'lib', 'i18n.js'), stub('i18n.js')], [join(SRC, 'lib', 'longPress.js'), stub('long-press.js')], [join(SRC, 'lib', 'fadeOverflow.js'), stub('fade-overflow.js')],
  [join(COLLAB, 'calm.js'), stub('calm.js')], [join(HERE, 'wiring.js'), stub('wiring.js')],
]);
const PURE = new Set([
  join(COLLAB, 'shape.js'), join(HERE, 'route.js'), join(HERE, 'place.js'),
  ...['viewCore.js', 'pagesCore.js', 'relayCore.js', 'agents.js'].map((f) => join(SRC, 'lib', 'collab', f)),
]);
const PARTS = ['Mark.svelte', 'Row.svelte', 'inpage/Glyph.svelte', 'inpage/RelayCard.svelte', 'inpage/HostRelayCards.svelte'];
const outOf = (rel) => join(dir, rel.replace(/[\\/]/g, '__') + '.js');
for (const rel of PARTS) {
  const file = join(COLLAB, rel);
  const out = compile(readFileSync(file, 'utf8'), { filename: rel, generate: 'server' });
  assert.deepEqual(out.warnings.map((w) => w.code), [], `${rel} 编译没有警告`);
  const code = out.js.code
    .replace(/^import\s+['"][^'"]+\.css['"];?\s*$/gm, '')
    .replace(/(from\s+|import\s+)(['"])([^'"]+)\2/g, (m, head, q, spec) => {
      if (spec === 'svelte' || spec.startsWith('svelte/')) return `${head}'${import.meta.resolve(spec)}'`;
      const abs = resolve(dirname(file), spec);
      if (STUB.has(abs)) return `${head}'${STUB.get(abs)}'`;
      if (abs.endsWith('.svelte')) {
        const r = relative(COLLAB, abs).replace(/\\/g, '/');
        if (!PARTS.includes(r)) throw new Error(`${rel} 引了测试没备的组件：${spec}`);
        return `${head}'${pathToFileURL(outOf(r)).href}'`;
      }
      if (!PURE.has(abs)) throw new Error(`${rel} 引了测试没备的模块：${spec}`);
      return `${head}'${pathToFileURL(abs).href}'`;
    });
  writeFileSync(outOf(rel), code);
}
const HostRelayCards = (await import(pathToFileURL(outOf('inpage/HostRelayCards.svelte')).href)).default;
const html = (props) => render(HostRelayCards, { props }).body.replace(/<!--.*?-->/g, '');
const squash = (s) => s.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, '');
const restSnippet = createRawSnippet((s) => ({ render: () => `<div class="rest">${s()}</div>` }));
const md = (s) => `<p>${s.length}</p>`;
const HOST = { agent: 'dimensio', sessionId: 'dddddddd-0000-4000-8000-000000000001' };

test('信封原文：一张转来卡，组头不上卡（只在「详情」里留工作组与规划者）；正文走 harness 给的 Markdown 渲染', () => {
  const out = html({ ...HOST, text: briefText('dimensio'), md, onopen: () => {}, rest: restSnippet });
  assert.match(out, /^<div class="hrc[^"]*"><div class="rc co-page[^"]*" data-k="in">/);
  assert.equal((out.match(/data-k=/g) || []).length, 1);
  assert.equal(squash(/<div class="hd[\s\S]*?<\/div>/.exec(out)[0]), `转来Claude${GOAL}打开来源`);
  assert.match(out, new RegExp(`<div class="tx[^"]*\\bmd\\b[^"]*"><p>${BRIEF.dimensio.text.length}</p></div>`));
  assert.doesNotMatch(out, /你是工作组|【背景】|【任务】|session-hint|grp_/, '写给模型的话不上卡');
  assert.match(out, />详情</);
  assert.doesNotMatch(out, /class="rest"/, '只给模型看的提示块拆掉了，没有剩下的文字');
  assert.ok(BACKGROUND);
});

test('回报（几条并在一个信封里）：一张回报卡、几个卡头；没有信封的文字整段交回 harness 自己画；什么都没有时不产生节点', () => {
  const back = html({ ...HOST, text: reportText(['codex', 'agy']), rest: restSnippet });
  assert.match(back, /data-k="back"/);
  assert.equal((back.match(/<div class="hd/g) || []).length, 2);
  // 普通文字：没有卡，交回 rest
  assert.match(html({ ...HOST, text: '普通的一段话', rest: restSnippet }), /^<div class="hrc[^"]*">\s*<div class="rest">普通的一段话<\/div><\/div>$/);
  // 没给 rest 片段、又没有卡：空串
  assert.equal(html({ ...HOST, text: '普通的一段话' }), '');
  assert.equal(html({ ...HOST, text: '' }), '');
  // 只有给模型看的块：没有卡、没有剩下的文字
  assert.equal(html({ ...HOST, text: '<session-hint>只给模型</session-hint>', rest: restSnippet }), '');
});

test('现成的条目：派出卡（harness 交开成了的目标，宿主 outItem 换算）与成员这一侧的「已回报」一行', () => {
  const item = outItem([
    { agent: 'claude', sessionId: 'cccccccc-0000-4000-8000-000000000001', title: '审查接口', hint: { busy: true, pending: false } },
    { agent: 'dimensio', sessionId: 'dddddddd-0000-4000-8000-000000000002', title: '补词条' },
  ]);
  const out = html({ ...HOST, item, text: briefText('dimensio') });
  assert.match(out, /data-k="out"/);
  assert.doesNotMatch(out, /data-k="in"/, '给了 item 就不看 text');
  assert.equal((out.match(/<div class="row[ "]/g) || []).length, 2);
  assert.match(squash(/<div class="hd[\s\S]*?<\/div>/.exec(out)[0]), /^派出2项0\/2$/);
  const sent = sentItem({ agent: 'claude', sessionId: 'cccccccc-0000-4000-8000-000000000009', title: GOAL, at: 1 });
  const line = html({ ...HOST, item: sent });
  assert.match(line, /<p class="rs co-page[^"]*">/);
  assert.equal(squash(line), `已回报Claude${GOAL}`);
  assert.equal(html({ ...HOST, item: sentItem(null) ?? undefined }), '');
});
