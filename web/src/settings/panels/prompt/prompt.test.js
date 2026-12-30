import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { compose, full, noteOn, total } from './segs.js';
import { diff, lines } from './diff.js';

const NAME = { fix: '固定', body: '正文', edit: '改动', note: (id) => id, mine: (x) => x.kind };
const S = { off: [], tools: 'all', skills: true, mem: 'index' };
const view = (segs, sections = []) => ({ fixed: { text: 'x', tokens: 10 }, segs, sections });

test('微调的正文在图上分成官方与改动两块，合起来还是正文的长度', () => {
  const L = compose(view([{ kind: 'body', src: 'official', text: 'a', tokens: 30 }, { kind: 'body', src: 'custom', text: 'b', tokens: 5 }, { kind: 'body', src: 'official', text: 'c', tokens: 20 }]), S, NAME);
  assert.deepEqual(L.filter((x) => x.part === 'body').map((x) => [x.id, x.src, x.tok]), [['body', 'official', 50], ['edit', 'custom', 5]]);
  assert.equal(L[1].text, 'abc');
  assert.equal(total(L), 65);
});

test('全部重写时整段算自定义，没有单独的改动块', () => {
  const L = compose(view([{ kind: 'body', src: 'custom', text: 'b', tokens: 5 }]), S, NAME);
  assert.equal(L[1].src, 'custom');
  assert.equal(L[2].on, false);
  assert.equal(full(L, 100), 110);
});

test('关掉的说明不计入合计，但仍占整条的长度；换到用不上它的工具范围也算没带', () => {
  const sections = [{ id: 'identity', group: 'base', text: 't', tokens: 7 }, { id: 'browser', group: 'tools', text: 't', tokens: 9 }];
  const s = { ...S, off: ['identity'] }, L = compose(view([], sections), s, NAME);
  assert.equal(total(L), 19);
  assert.equal(full(L, 0), 26);
  assert.equal(noteOn('browser', { ...S, tools: 'none' }), false);
});

test('上一次有、这次没有的附加内容留一项关着的', () => {
  const a = compose(view([{ kind: 'append', src: 'custom', text: 'hi', tokens: 3 }]), S, NAME).filter((x) => x.part === 'mine');
  const b = compose(view([]), S, NAME, a).filter((x) => x.part === 'mine');
  assert.deepEqual(b.map((x) => [x.id, x.on, x.tok]), [['append', false, 0]]);
});

test('CLAUDE.md 与记忆单独一章，不算进自定义的附加内容', () => {
  const L = compose(view([{ kind: 'append', src: 'custom', text: 'hi', tokens: 3 }, { kind: 'md', src: 'custom', path: 'a/CLAUDE.md', text: 'm', tokens: 40 }, { kind: 'mem', src: 'custom', text: 'n', tokens: 60 }]), S, NAME);
  assert.deepEqual(L.filter((x) => x.part === 'local').map((x) => [x.id, x.src, x.tok]), [['md:a/CLAUDE.md', 'local', 40], ['mem', 'local', 60]]);
  assert.equal(total(L, (x) => x.src === 'custom'), 3);
});

test('按行对比能还原两边，长段没改的收成一条', () => {
  const a = Array.from({ length: 30 }, (_, i) => 'l' + i), b = [...a]; b[15] = '改过'; b.splice(20, 1);
  const L = lines(a.join('\n'), b.join('\n'));
  assert.deepEqual(L.filter((x) => x.k !== '+').map((x) => x.t), a);
  assert.deepEqual(L.filter((x) => x.k !== '-').map((x) => x.t), b);
  const d = diff(a.join('\n'), b.join('\n'));
  assert.deepEqual([d.add, d.del, d.same], [1, 2, false]);
  assert.equal(d.lines.reduce((n, x) => n + (x.k === '…' ? x.n : x.k === '+' ? 0 : 1), 0), 30);
  assert.equal(diff('a', 'a').same, true);
});

test('没有固定内容的不排「固定添加」；自带说明归官方，没有开关的 Bridge 段也计入合计', () => {
  const list = [{ id: 'cxSkills', group: 'official' }, { id: 'media', group: 'tools' }], dir = { list, usable: () => true };
  const v = { fixed: { text: '', tokens: 0 }, sections: list.map((x) => ({ ...x, text: 't', tokens: 5 })), segs: [{ kind: 'body', src: 'official', text: 'a', tokens: 30 }, { kind: 'section', src: 'bridge', id: 'media', text: 't', tokens: 5 }, { kind: 'section', src: 'bridge', id: 'cwd', text: 'w', tokens: 4 }] };
  const L = compose(v, { off: ['media'] }, NAME, [], { dir, loose: true });
  assert.deepEqual(L.filter((x) => x.on).map((x) => [x.id, x.part, x.src]), [['body', 'body', 'official'], ['cxSkills', 'given', 'official'], ['cwd', 'notes', 'bridge']]);
  assert.equal(L.some((x) => x.part === 'fix' || x.part === 'local'), false);
  assert.equal(total(L), 39);
  assert.equal(full(L, 0), 44);
  assert.equal(compose(v, { off: [], tools: 'all' }, NAME).some((x) => x.id === 'cwd'), false);
});

test('没有开关的段按来源归位，同一个 id 出现几次只排一项', () => {
  const seg = (src, id, text, tokens) => ({ kind: 'section', src, id, text, tokens });
  const v = { fixed: { text: '', tokens: 0 }, sections: [], segs: [{ kind: 'body', src: 'official', text: 'a', tokens: 30 }, seg('official', 'cxAgents', '甲', 3), seg('bridge', 'legacy', '旧', 2), seg('official', 'cxAgents', '乙', 4), seg('official', 'cxProject', '约定', 6)] };
  const L = compose(v, { off: [] }, NAME, [], { dir: { list: [], usable: () => true }, loose: true });
  assert.deepEqual(L.filter((x) => x.loose).map((x) => [x.id, x.part, x.src, x.tok, x.text]), [['cxAgents', 'given', 'official', 7, '甲\n\n乙'], ['cxProject', 'given', 'official', 6, '约定'], ['legacy', 'notes', 'bridge', 2, '旧']]);
  assert.equal(new Set(L.map((x) => x.id)).size, L.length);
  assert.equal(total(L), 45);
});

test('各节的行 id 都带本产品的前缀：写死一家的，别家就跳不过去', () => {
  for (const f of readdirSync(new URL('.', import.meta.url)).filter((x) => x.endsWith('.svelte'))) assert.doesNotMatch(readFileSync(new URL(f, import.meta.url), 'utf8'), /id="prompt\./, f);
});
