// 记忆板的模型（model.js）与版面（layout.js）：三层索引分版、dimensio 的分类、三种排列、搜索、常驻上下文；
// 版面的三条规矩（版等宽、一版不超过一屏、栏数跟长宽比走）与续页连成一块。界面语言在 node 里是中文（t 原样返回）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBoardModel, whoOf, ageClass, fmtTok } from './model.js';
import { layoutBoard, L, overviewTall } from './layout.js';

const f = (label, extra = {}) => ({ label, hook: label + ' 的钩子', type: 'project', mtime: Date.now() - 864e5 * 40, size: 100, dead: [], in: 0, out: 0, ...extra });
const leaf = (ref) => ({ id: 'f:' + ref, kind: 'file', ref, children: [] });
const group = (id, label, children) => ({ id, kind: 'group', label, children });

// 三层索引：MEMORY.md → 「分区索引」小节下两个分区索引（各自又有小节）+ 「纪律」小节直挂单篇
function threeLayer(n = 30) {
  const files = { 'MEMORY.md': f('Memory Index'), 'MEMORY-a.md': f('Claude 分页'), 'MEMORY-b.md': f('Codex 分页') };
  const a1 = [], a2 = [], b = [], rules = [];
  for (let i = 0; i < n; i++) { files[`a1_${i}.md`] = f(`A1 第 ${i} 篇`); a1.push(leaf(`a1_${i}.md`)); }
  for (let i = 0; i < 4; i++) { files[`a2_${i}.md`] = f(`A2 第 ${i} 篇`, { type: 'reference' }); a2.push(leaf(`a2_${i}.md`)); }
  for (let i = 0; i < 5; i++) { files[`b_${i}.md`] = f(`B 第 ${i} 篇`, { by: 'codex' }); b.push(leaf(`b_${i}.md`)); }
  for (let i = 0; i < 3; i++) { files[`r_${i}.md`] = f(`纪律 ${i}`, { type: 'feedback', mtime: Date.now() - 3600e3 }); rules.push(leaf(`r_${i}.md`)); }
  files['a1_0.md'].edit = { by: 'agy', at: 1, sure: true };
  const tree = { id: 'f:MEMORY.md', kind: 'file', ref: 'MEMORY.md', children: [
    group('g:MEMORY.md#分区索引', '分区索引', [
      { id: 'f:MEMORY-a.md', kind: 'file', ref: 'MEMORY-a.md', children: [group('g:a#1', '驱动', a1), group('g:a#2', '界面', a2)] },
      { id: 'f:MEMORY-b.md', kind: 'file', ref: 'MEMORY-b.md', children: b },
    ]),
    group('g:MEMORY.md#纪律', '纪律', rules),
  ] };
  return { tree, files, rootRel: 'MEMORY.md', links: [{ from: 'a1_1.md', to: 'b_0.md', kind: 'wiki' }, { from: 'b_0.md', to: 'MEMORY.md', kind: 'md' }], stats: {} };
}

test('照索引分版：分区索引的小节成一版里的小节，版头上面写来路；索引篇不上板但打得开', () => {
  const m = buildBoardModel(threeLayer(), null, { host: 'claude' });
  const { sheets } = m.arrange('index');
  assert.deepEqual(sheets.map((s) => s.title), ['Claude 分页', 'Codex 分页', '纪律']);
  assert.equal(sheets[0].eyebrow, '分区索引');
  assert.deepEqual(sheets[0].trays.map((t) => t.title), ['驱动', '界面']);
  assert.equal(sheets[0].ref, 'm:MEMORY-a.md');
  assert.equal(m.notes.get('m:MEMORY-a.md').index, true);
  assert.equal(m.notes.get('m:MEMORY.md').index, true);
  assert.equal(m.rootId, 'm:MEMORY.md');
  assert.equal(m.stats.notes, 30 + 4 + 5 + 3);
  // 每版一个色相，卡片带上它所在的版、节
  const n = m.notes.get('m:a2_1.md');
  assert.equal(n.sheet, 'Claude 分页');
  assert.equal(n.tray, '界面');
  assert.equal(n.hue, sheets[0].hue);
});

test('谁改的：台账优先、其次 frontmatter；筛选按家', () => {
  const m = buildBoardModel(threeLayer());
  assert.equal(m.notes.get('m:a1_0.md').whoKey, 'agy');
  assert.equal(m.notes.get('m:a1_0.md').who.sure, true);
  assert.equal(m.notes.get('m:b_0.md').whoKey, 'codex');
  assert.equal(m.notes.get('m:b_0.md').who.sure, false);
  assert.equal(whoOf(null), null);
  const r = m.search('', { types: new Set(), by: new Set(['codex']), age: 0, issue: '' });
  assert.equal(r.list.length, 5);
});

test('三种排列：按时间分桶（最近的在前）、按类型分版；没有记忆时留一块空版', () => {
  const m = buildBoardModel(threeLayer());
  const time = m.arrange('time').sheets.map((s) => s.title);
  assert.equal(time[0], '24 小时内');
  assert.ok(time.includes('30 天内') || time.some((x) => /年/.test(x)));
  const type = m.arrange('type').sheets.map((s) => s.title);
  assert.deepEqual(type, ['反馈', '项目', '参考']);
  const empty = buildBoardModel(null, { books: [{ id: 'b0', name: 'CLAUDE.md', path: '/p/CLAUDE.md', dir: '/p', scope: 'project', readers: ['claude'], tok: 10, lines: 2 }], load: {} });
  assert.deepEqual(empty.arrange('index').sheets.map((s) => s.kind), ['books', 'ghost']);
});

test('搜索：标题打头 > 标题含 > 名字 > 钩子 > 服务端给的正文；关联去掉指回总索引的', () => {
  const m = buildBoardModel(threeLayer());
  const r = m.search('B 第', null, new Map([['a2_0.md', '…提到 B 第几篇…']]));
  assert.equal(r.list[0].score, 100);
  assert.ok(r.list.some((x) => x.id === 'm:a2_0.md' && x.score === 20 && x.snip));
  assert.deepEqual(m.related('m:b_0.md'), { out: [], in: ['m:a1_1.md'] });
  assert.equal(m.resolve('b_0'), 'm:b_0.md');
});

test('dimensio 的图：四类各成一版，一类里按类型再分的成小节', () => {
  const files = {};
  const lane = (k, items) => group('g:lane#' + k, k, items);
  const items = (p, n) => Array.from({ length: n }, (_, i) => { files[p + i] = f(p + i); return leaf(p + i); });
  const tree = { id: 'root', kind: 'root', label: 'proj', children: [lane('生效', [group('g:active#user', '偏好', items('u', 4)), group('g:active#project', '项目', items('p', 5))]), lane('待确认', items('q', 2))] };
  const m = buildBoardModel({ tree, files, links: [], rootRel: null, stats: {} });
  const s = m.arrange('index').sheets;
  assert.deepEqual(s.map((x) => x.title), ['生效', '待确认']);
  assert.deepEqual(s[0].trays.map((t) => t.title), ['偏好', '项目']);
});

test('常驻上下文：手册按服务端给的顺序；总索引就是板上这一份时能直接打开', () => {
  const books = {
    books: [{ id: 'b0', name: 'CLAUDE.md', group: 'CLAUDE.md', path: '/h/.claude/CLAUDE.md', dir: '/h/.claude', show: '~/.claude/CLAUDE.md', scope: 'user', readers: ['claude'], tok: 850, lines: 41, outline: [{ d: 2, t: '一节' }] }],
    load: { claude: [{ kind: 'book', id: 'b0', tok: 850 }, { kind: 'memory', dir: 'E:\\mem\\', rel: 'MEMORY.md', show: 'mem/MEMORY.md', tok: 4100, lines: 60, what: 'index' }], codex: [] },
  };
  const m = buildBoardModel(threeLayer(), books, { memoryDir: 'e:/mem' });
  const c = m.loadChain('claude');
  assert.deepEqual(c.map((x) => x.id), ['h:b0', 'm:MEMORY.md']);
  assert.equal(c[1].what, '记忆总索引');
  assert.deepEqual(c[0].open, { ws: '/h/.claude', rel: 'CLAUDE.md' });
  assert.deepEqual(m.loadChain('agy'), []);
  // 手册是第一版，按组分节；大纲进搜索
  assert.equal(m.arrange('index').sheets[0].kind, 'books');
  assert.ok(m.search('一节').list.some((x) => x.id === 'h:b0'));
});

test('版面：一版不超过一屏、同一版的续页在同一栏紧贴；栏数随长宽比变', () => {
  const m = buildBoardModel(threeLayer(120));
  const spec = m.arrange('index');
  const phone = layoutBoard(spec, { w: 393, h: 714 });
  const wide = layoutBoard(spec, { w: 1400, h: 760 });
  assert.equal(phone.cap, 3);
  assert.ok(wide.cap >= 5);
  for (const lay of [phone, wide]) {
    // 每页的卡片行数不超过 maxRows
    for (const p of lay.parts) assert.ok(p.segs.reduce((s, sg) => s + sg.rows.length, 0) <= lay.maxRows + 1);
    // 续页：同一栏里紧贴上一页（上一页底 = 这一页顶）
    lay.parts.forEach((p, i) => { if (p.joined) { const prev = lay.parts[i - 1]; assert.equal(prev.sheet, p.sheet); assert.equal(Math.round(prev.y + prev.h), Math.round(p.y)); } });
    // 每张卡都排到了，且不重叠在同一位置
    assert.equal(lay.cards.size, m.stats.notes);
    assert.equal(new Set([...lay.cards.values()].map((c) => c.x + ',' + c.y)).size, m.stats.notes);
  }
  // 横宽的卡片：栏更多、整体更宽
  assert.ok(wide.cols >= phone.cols);
  assert.ok(wide.W / wide.H > phone.W / phone.H);
  assert.equal(overviewTall(393), 2.6);
  assert.equal(L.CW, 232);
});

test('小工具：墨色档、token 写法', () => {
  const now = Date.now();
  assert.equal(ageClass(now - 3600e3, now), 'a0');
  assert.equal(ageClass(now - 3 * 864e5, now), 'a1');
  assert.equal(ageClass(now - 100 * 864e5, now), 'a3');
  assert.equal(fmtTok(4132), '4.1k');
  assert.equal(fmtTok(850), '850');
});
