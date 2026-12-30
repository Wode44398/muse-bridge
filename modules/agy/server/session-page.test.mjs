import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PAGE_BYTES, PAGE_MAX, TOOL_TEXT_CAP,
  wireTool, wireMessage, messageKey, pageOf, wireDetail, requestFp, clampLimit,
} from './session-page.mjs';
import { computeDiffLines } from '../../../web/src/lib/agy/diff.js';
import { clippedOutput, normalizeHistoryMessages, spawnTargetOf } from '../../../web/src/lib/agy/logic.js';

const freeze = (v) => { if (v && typeof v === 'object' && !Object.isFrozen(v)) { Object.freeze(v); Object.values(v).forEach(freeze); } return v; };
const aiMsg = (tools, text = '') => ({ role: 'assistant', text, thinking: '', tools, blocks: tools.map((tool) => ({ type: 'tool', tool })) });
const userMsg = (text, images = []) => ({ role: 'user', text, images, blocks: [{ type: 'text', text }, ...images.map((i) => ({ type: 'image', ...i }))] });
const countOf = (s, x) => s.split(x).length - 1;
const lines = (n, f = (i) => `line ${i}`) => Array.from({ length: n }, (_, i) => f(i)).join('\n') + '\n';

test('同一段工具输出只出网一次，content 不出网，入参不被改动', (c) => {
  const tool = { toolCallId: 't1', name: 'run_command', kind: 'execute', status: 'completed', args: { CommandLine: 'ls' }, command: 'ls', output: 'ONLY-ONCE', content: [{ type: 'content', content: { type: 'text', text: 'ONLY-ONCE' } }] };
  const detail = freeze({ sessionId: 's', fp: 'agy2:abc', title: 'x', messages: [userMsg('hi'), aiMsg([tool], 'ok')] });
  const wire = wireDetail(detail);
  const json = JSON.stringify(wire);
  assert.equal(countOf(json, 'ONLY-ONCE'), 1);
  assert.equal('content' in wire.messages[1].blocks[0].tool, false);
  assert.equal('tools' in wire.messages[1], false);
  assert.equal(wire.fp, 'agy2:abc');
  assert.equal('start' in wire, false);
  assert.equal('clipped' in wire.messages[1].blocks[0].tool, false);
  // 前端还原出来的消息与没瘦身时一样；没带时间的消息用当前时间，两次还原可能跨毫秒
  c.mock.timers.enable({ apis: ['Date'] });
  assert.deepEqual(normalizeHistoryMessages(wire.messages, 's'), normalizeHistoryMessages(detail.messages, 's'));
});

test('只有 tools 没有 blocks 的消息保留 tools', () => {
  const m = wireMessage(freeze({ role: 'assistant', text: 'a', tools: [{ toolCallId: 't', name: 'x', output: 'o', content: [1] }] }));
  assert.deepEqual(m.tools, [{ toolCallId: 't', name: 'x', output: 'o' }]);
});

test('用户图片的 base64 只在 images 里出网一份', () => {
  const m = freeze(userMsg('看图', [{ mimeType: 'image/png', data: 'QkFTRTY0' }]));
  const w = wireMessage(m);
  assert.equal(countOf(JSON.stringify(w), 'QkFTRTY0'), 1);
  assert.equal(w.images[0].data, 'QkFTRTY0');
  assert.deepEqual(w.blocks[1], { type: 'image', mimeType: 'image/png' });
});

test('小 diff：不分页原样给，分页剥公共前后缀并带行号与增删数', () => {
  const oldText = lines(100);
  const newText = oldText.replace('line 50\n', 'line 50 changed\nline 50 b\n');
  const tool = freeze({ toolCallId: 't', name: 'edit_file', args: {}, diffs: [{ type: 'diff', path: 'a.js', oldText, newText }] });
  assert.equal(wireTool(tool).diffs[0], tool.diffs[0]);

  const d = wireTool(tool, { paged: true }).diffs[0];
  assert.equal(d.oldText, lines(7, (i) => `line ${47 + i}`));
  assert.equal(d.oldStart, 48);
  assert.equal(d.newStart, 48);
  assert.equal(d.trimmed, true);
  assert.equal('cut' in d, false);
  const full = computeDiffLines(oldText, newText);
  const part = computeDiffLines(d.oldText, d.newText);
  assert.deepEqual([d.added, d.removed], [full.added, full.removed]);
  assert.deepEqual([part.added, part.removed], [full.added, full.removed]);
  assert.deepEqual([d.oldLines, d.newLines], [100, 101]);
  assert.equal('clipped' in wireTool(tool, { paged: true }), false, '剥掉公共行不算内容缺失');
});

test('剥前后缀后的增删数与前端逐行算出来的一致（换行、空行、整段增删、只差结尾换行）', () => {
  const base = lines(20).trimEnd();
  const cases = [
    ['', lines(9)], [lines(9), ''], [base, base + '\n'], [base + '\n', base],
    [lines(20), lines(20).replace('line 9\n', '\n\n')],
    [lines(20).replace(/\n/g, '\r\n'), lines(20).replace('line 3', 'x')],
    [lines(20), 'head\n' + lines(20) + 'tail\n'],
    ['\n\n\n\n\n\na\n\n\n\n\n\n', '\n\n\n\n\n\nb\n\n\n\n\n\n'],
  ];
  for (const [oldText, newText] of cases) {
    const d = wireTool({ name: 'edit_file', diffs: [{ oldText, newText }] }, { paged: true }).diffs[0];
    const full = computeDiffLines(oldText, newText);
    const part = computeDiffLines(d.oldText, d.newText);
    assert.deepEqual([part.added, part.removed], [full.added, full.removed], JSON.stringify([oldText, newText]).slice(0, 80));
    if (d.trimmed) assert.deepEqual([d.added, d.removed], [full.added, full.removed]);
  }
});

test('大 diff：不分页也剥，剥完仍超限才截断并标 clipped', () => {
  const oldText = lines(6000);
  const near = wireTool({ name: 'edit_file', diffs: [{ oldText, newText: oldText.replace('line 3000\n', 'x\n') }] });
  assert.equal(near.diffs[0].trimmed, true);
  assert.equal('cut' in near.diffs[0], false);
  assert.equal('clipped' in near, false);

  const t = wireTool({ name: 'edit_file', diffs: [{ oldText: '', newText: oldText }] });
  assert.equal(t.diffs[0].cut, true);
  assert.equal(t.diffs[0].added, computeDiffLines('', oldText).added);
  assert.ok(t.diffs[0].newText.length <= TOOL_TEXT_CAP && t.diffs[0].newText.endsWith('\n'));
  assert.deepEqual(t.clipped, { diffs: true });
});

test('超长输出留头尾；开会话的工具输出不裁，前端仍认得出会话 id', () => {
  const output = 'HEAD' + 'x'.repeat(100_000) + 'TAIL';
  const w = wireTool({ name: 'run_command', output }, { paged: true });
  assert.ok(w.output.startsWith('HEAD') && w.output.endsWith('TAIL'));
  assert.ok(w.output.length < TOOL_TEXT_CAP + 100);
  assert.deepEqual(w.clipped, { output: output.length, at: 24 * 1024 });
  assert.match(w.output, /^HEADx+\n\n…\n\nx+TAIL$/, '省略处只放与语言无关的记号，说明文字由前端画');
  assert.match(clippedOutput(w), /x\n\n…… 已省略中间 67240 个字符 ……\n\nx/);
  assert.equal(clippedOutput({ output: '…' }), '…');

  const spawn = {
    toolCallId: 's', name: 'mcp_bridge_0a1b2c3d_sessions', status: 'completed', args: { action: 'start', title: '写文档' },
    output: `${'前置说明 '.repeat(10_000)}已开出 Claude 子会话「写文档」（id: 1b2c-3d，name: docs）${'尾'.repeat(20_000)}`,
  };
  assert.equal(wireTool(spawn, { paged: true }).output, spawn.output);
  assert.equal(spawnTargetOf(wireTool(spawn, { paged: true }))?.sessionId, '1b2c-3d');
  assert.ok(wireTool({ ...spawn, args: { action: 'read' } }, { paged: true }).clipped);
});

test('不分页时输出与参数给全文：旧前端没有取回全文的入口', () => {
  const big = 'x'.repeat(100_000);
  const w = wireTool(freeze({ name: 'run_command', args: { prompt: big }, output: big, content: [big] }));
  assert.deepEqual(w, { name: 'run_command', args: { prompt: big }, output: big });
});

test('切点不劈开代理对', () => {
  const w = wireTool({ name: 'x', output: 'a' + '😀'.repeat(40_000) }, { paged: true });
  assert.equal(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(w.output), false);
});

test('参数：show_widget 整个不裁；命令、路径、标题类不裁；其余超限截断；已在 diff 里的正文只留开头', () => {
  const big = 'w'.repeat(40 * 1024);
  for (const name of ['show_widget', 'mcp_bridge_show_widget', 'mcp_bridge_0a1b2c3d_show_widget']) {
    const w = wireTool({ name, args: { title: 'x', widget_code: big } }, { paged: true });
    assert.equal(w.args.widget_code, big);
    assert.equal('clipped' in w, false);
  }
  const keep = { CommandLine: big, command: big, Path: big, AbsolutePath: big, title: big, job: big, action: big, name: big, toolSummary: big };
  assert.deepEqual(wireTool({ name: 'x', args: keep }, { paged: true }).args, keep);

  const other = wireTool(freeze({ name: 'x', args: { prompt: big, nested: { text: big, n: 1 }, list: [{ text: big }], ok: true } }), { paged: true });
  assert.equal(other.args.prompt.length, TOOL_TEXT_CAP + 1);
  assert.equal(other.args.nested.text.length, TOOL_TEXT_CAP + 1);
  assert.equal(other.args.list[0].text.length, TOOL_TEXT_CAP + 1);
  assert.equal(other.args.nested.n, 1);
  assert.deepEqual(other.clipped, { args: true });

  const body = 'b'.repeat(5000);
  const edit = wireTool(freeze({ name: 'multi_replace_file_content', args: { ReplacementChunks: [{ TargetContent: body, ReplacementContent: 'n' }], CodeContent: 'c'.repeat(5000) }, diffs: [{ oldText: body, newText: 'n' }] }), { paged: true });
  assert.equal(edit.args.ReplacementChunks[0].TargetContent.length, 201);
  assert.equal(edit.args.ReplacementChunks[0].ReplacementContent, 'n');
  assert.equal(edit.args.CodeContent.length, 5000, 'diff 里没有的正文不动');
  assert.equal('clipped' in edit, false, '正文在 diffs 里，不算缺失');
});

test('pageOf：起点对齐到用户消息、最多多带 20 条；逐页拼起来下标无缺无重', () => {
  const msgs = [];
  for (let i = 0; i < 250; i++) msgs.push(i % 5 === 0 ? userMsg(`q${i}`) : aiMsg([], `a${i}`));
  freeze(msgs);
  const last = pageOf(msgs, { limit: 80 });
  assert.equal(last.start, 170);
  assert.equal(last.total, 250);
  assert.equal(last.truncated, true);
  const odd = pageOf(msgs, { limit: 83 });
  assert.equal(odd.start, 165);
  assert.equal(odd.messages[0].text, 'q165');

  const seen = [];
  let before;
  for (let guard = 0; guard < 50; guard++) {
    const p = pageOf(msgs, { limit: 33, before });
    seen.unshift(...p.messages.map((m) => m.text));
    before = p.start;
    if (!p.truncated) break;
  }
  assert.deepEqual(seen, msgs.map((m) => m.text));

  const noUser = Array.from({ length: 100 }, (_, i) => aiMsg([], `a${i}`));
  assert.equal(pageOf(noUser, { limit: 10 }).start, 90, '20 条内没有用户消息就不多带');
  assert.deepEqual(pageOf([], { limit: 10 }), { messages: [], start: 0, total: 0, truncated: false });
  assert.deepEqual(pageOf(msgs, { limit: 10, before: 0 }).messages, []);
});

test('pageOf：累计超过一页字节上限就提前停；单条超限时清输出与 diff，不动参数', () => {
  const text = 'z'.repeat(3 * 1024 * 1024);
  const p = pageOf([userMsg(text), userMsg(text), userMsg('q'), aiMsg([], 'a')], { limit: 80 });
  assert.equal(p.start, 1);
  assert.ok(JSON.stringify(p.messages).length <= PAGE_BYTES + 100);

  const widget = { toolCallId: 'w', name: 'show_widget', args: { widget_code: 'h'.repeat(40_000) }, output: 'x' };
  const spawn = { toolCallId: 'sp', name: 'mcp_bridge_start_session', args: { title: 't' }, output: 'id: 1b2c-3d' };
  const tools = [widget, spawn, ...Array.from({ length: 400 }, (_, i) => ({ toolCallId: 't' + i, name: 'run_command', args: { CommandLine: 'c' + i }, output: 'o'.repeat(32_000) }))];
  const one = pageOf(freeze([userMsg('q'), aiMsg(tools)]), { limit: 80 });
  assert.ok(JSON.stringify(one.messages).length <= PAGE_BYTES + 100);
  const got = one.messages.at(-1).blocks.map((b) => b.tool);
  assert.equal(got.length, tools.length);
  assert.equal(got[0].args.widget_code.length, 40_000);
  assert.equal(got[1].output, spawn.output);
  assert.equal(got[2].output, '');
  assert.deepEqual(got[2].clipped, { output: 32_000 });
  assert.equal(got.at(-1).output.length, 32_000, '最近的工具优先保留');
});

test('pageOf：单条超限清掉的 diff 仍留着路径与增删行数', () => {
  const edits = Array.from({ length: 400 }, (_, i) => ({ toolCallId: 'e' + i, name: 'replace_file_content', kind: 'edit', status: 'completed', diffs: [{ type: 'diff', path: `src/f${i}.js`, oldText: 'a\n', newText: lines(3000, (n) => `${i}-${n} xxxx`) }] }));
  const got = pageOf(freeze([userMsg('q'), aiMsg(edits)]), { limit: 80 }).messages.at(-1).blocks[0].tool;
  assert.deepEqual(got.diffs, [{ path: 'src/f0.js', oldText: '', newText: '', added: 3000, removed: 1, cut: true }]);
  assert.deepEqual(got.clipped, { diffs: true });
});

test('messageKey：同内容同键，文字 / 图片数 / 工具变了键就变，瘦身不影响', () => {
  const m = aiMsg([{ toolCallId: 't1', output: 'o', content: [1] }], 'hello');
  assert.match(messageKey(m), /^a:5:[0-9a-f]{12}$/);
  assert.equal(messageKey(m), messageKey(structuredClone(m)));
  assert.notEqual(messageKey(m), messageKey({ ...m, text: 'hellp' }));
  assert.notEqual(messageKey(m), messageKey({ ...m, tools: [{ toolCallId: 't2' }] }));
  assert.notEqual(messageKey(userMsg('')), messageKey(userMsg('', [{ path: 'a.png' }])));
  assert.equal(messageKey(undefined), '');
});

test('wireDetail：带 limit 时多出页信息，指纹带后缀；unchanged 也带后缀', () => {
  const messages = freeze(Array.from({ length: 10 }, (_, i) => userMsg('q' + i)));
  const w = wireDetail({ sessionId: 's', fp: 'agy2:abc', messages }, { limit: 3 });
  assert.deepEqual([w.messages.length, w.start, w.total, w.truncated, w.fp], [3, 7, 10, true, 'agy2:abc.p3']);
  assert.equal(w.headKey, messageKey(messages[7]));
  assert.deepEqual(wireDetail({ sessionId: 's', unchanged: true, fp: 'agy2:abc' }, { limit: 80 }), { sessionId: 's', unchanged: true, fp: 'agy2:abc.p80' });
  const live = wireDetail({ sessionId: 's', live: true, messages }, { limit: 3 });
  assert.equal(live.total, 10);
  assert.equal('fp' in live, false);
  assert.equal(wireDetail({ messages: [] }, { limit: 3 }).headKey, '');
});

test('requestFp / clampLimit：后缀与 limit 对不上当没带', () => {
  assert.equal(requestFp('agy2:abc', 0), 'agy2:abc');
  assert.equal(requestFp('agy2:abc.p80', 80), 'agy2:abc');
  assert.equal(requestFp('agy2:abc.p80', 0), '');
  assert.equal(requestFp('agy2:abc.p80', 40), '');
  assert.equal(requestFp('agy2:abc', 80), '');
  assert.equal(requestFp('', 80), '');
  assert.deepEqual(['80', '0', '-1', 'x', '', null, '1.5', '9999'].map(clampLimit), [80, 0, 0, 0, 0, 0, 0, PAGE_MAX]);
});
