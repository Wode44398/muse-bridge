import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffStat } from './session-page.mjs';
import { CHANGE_SIDE_CAP, CHANGES_BYTES, TOOL_FULL_CAP, changesOf, findTool, outlineOf, toolFull } from './session-views.mjs';
import { computeDiffLines } from '../../../web/src/lib/agy/diff.js';
import { buildActivityTimeline, extractSessionModifiedFiles } from '../../../web/src/lib/agy/workspace-logic.js';

const tool = (id, extra = {}) => ({ toolCallId: id, name: 'run_command', kind: 'execute', status: 'completed', title: '', args: {}, locations: [], output: '', exitCode: null, diffs: [], ...extra });
const ai = (tools, extra = {}) => ({ role: 'assistant', status: 'completed', text: '', tools, blocks: tools.map((x) => ({ type: 'tool', tool: x })), ...extra });
const user = (text) => ({ role: 'user', text });
const edit = (id, file, oldText, newText, extra = {}) => tool(id, { name: 'edit_file', kind: 'edit', locations: [{ path: file }], diffs: [{ type: 'diff', path: file, oldText, newText }], ...extra });

test('增删数与前端逐行对比一致', () => {
  const lines = (n, at) => Array.from({ length: n }, (_, i) => (i === at ? '改过' : `行 ${i}`)).join('\n') + '\n';
  for (const [a, b] of [['', 'x\ny\n'], ['x\ny\n', ''], ['a\nb\nc', 'a\nx\nc'], [lines(500, -1), lines(500, 40)], ['a\r\nb\r\n', 'a\nc\nb\n'], ['', '']]) {
    const want = computeDiffLines(a, b, 1);
    assert.deepEqual(diffStat(a, b), { added: want.added, removed: want.removed });
  }
});

test('取单个工具：以下标为准，下标差一条也找得到，重复且不相邻的不猜', () => {
  const msgs = [user('一'), ai([tool('a', { output: '第一次' })]), user('二'), user('三'), user('四'), ai([tool('a', { output: '第二次' }), tool('b', { output: '只此一个' })])];
  assert.equal(findTool(msgs, 'a', 1).output, '第一次');
  assert.equal(findTool(msgs, 'a', 5).output, '第二次');
  assert.equal(findTool(msgs, 'a', 4).output, '第二次');
  assert.equal(findTool(msgs, 'a', 3), null);
  assert.equal(findTool(msgs, 'a'), null);
  assert.equal(findTool(msgs, 'b', 0).output, '只此一个');
  assert.equal(findTool(msgs, '', 1), null);
  assert.equal(findTool([ai([], { tools: [tool('t')] })], 't', 0).toolCallId, 't');
});

test('工具全文：4MB 以内原样，超出的截断并标 partial', () => {
  const small = tool('a', { output: 'x'.repeat(100_000), command: 'ls', args: { Payload: 'y'.repeat(50_000) } });
  const r = toolFull(small);
  assert.equal(r.partial, false);
  assert.deepEqual(r.tool, { toolCallId: 'a', args: small.args, output: small.output, diffs: [], command: 'ls' });
  for (const big of [
    tool('b', { output: 'x'.repeat(TOOL_FULL_CAP + 5) }),
    tool('b', { args: { list: [{ v: 'x'.repeat(TOOL_FULL_CAP + 5) }] } }),
    tool('b', { diffs: [{ type: 'diff', path: 'p', oldText: '', newText: 'x'.repeat(TOOL_FULL_CAP + 5) }] }),
  ]) {
    const before = JSON.stringify(big).length;
    const full = toolFull(big);
    assert.equal(full.partial, true);
    assert.ok(JSON.stringify(full.tool).length < TOOL_FULL_CAP + 500);
    assert.equal(JSON.stringify(big).length, before, '不改内存里的原对象');
  }
});

test('活动概要：只留含工具的助手消息，去掉正文后分类与增删数不变', () => {
  const msgs = [
    user('开始'),
    ai([
      tool('c1', { args: { CommandLine: 'node build.js ' + 'x'.repeat(5000) }, output: 'o'.repeat(9000), exitCode: 1, durationMs: 1200 }),
      edit('e1', 'src/a.js', 'a\nb\n', 'a\nc\nd\n', { args: { TargetFile: 'src/a.js', ReplacementContent: 'z'.repeat(9000), nested: { deep: 'z'.repeat(9000) } } }),
      tool('s1', { name: 'mcp_bridge_start_session', kind: 'other', args: { title: '子任务', prompt: '做'.repeat(3000) } }),
      tool('g1', { name: 'swarm', kind: 'other', args: { action: 'add', name: '组', tasks: ['甲'.repeat(900), '乙', '丙'] } }),
    ]),
    { role: 'assistant', text: '只有文字', blocks: [{ type: 'text', text: '只有文字' }] },
    user('继续'),
    ai([tool('c2', { command: 'ls' })]),
  ];
  const out = outlineOf(msgs);
  assert.deepEqual([out.start, out.total, out.messages.map((m) => m.i)], [0, 5, [1, 4]]);
  assert.deepEqual(outlineOf(msgs, { before: 4 }).messages.map((m) => m.i), [1]);
  assert.ok(JSON.stringify(out).length < 4000, String(JSON.stringify(out).length));
  const pick = (list) => buildActivityTimeline(list).items.map((x) => [x.targetId, x.category, x.verb, x.icon, x.status, x.durationMs]);
  assert.deepEqual(pick(out.messages), pick(msgs.filter((m) => m.role === 'assistant' && m.tools)));
  const [c1, e1, , g1] = out.messages[0].blocks.map((b) => b.tool);
  assert.ok(c1.command.length <= 201 && c1.command.startsWith('node build.js'));
  assert.equal('output' in c1 || 'diffs' in c1, false);
  assert.deepEqual(e1.diffStat, { added: 2, removed: 1 });
  assert.equal('ReplacementContent' in e1.args, false);
  assert.equal(g1.args.tasks.length, 3);
  assert.deepEqual(e1.locations, [{ path: 'src/a.js' }]);
});

test('会话改动：口径与前端审阅面板一致', () => {
  const cwd = process.platform === 'win32' ? 'C:\\work' : '/work';
  const abs = process.platform === 'win32' ? 'c:/work/src/a.js' : '/work/src/a.js';
  const msgs = [
    ai([edit('1', 'src/a.js', 'v1\n', 'v2\n'), edit('2', 'src/b.js', '', 'new\n')]),
    ai([edit('3', abs, 'v2\n', 'v3\n'), edit('4', 'src/c.js', 'x', 'y', { status: 'failed' }), edit('5', 'src/c.js', 'x', 'y', { status: 'cancelled' })]),
    ai([tool('6', { diffs: [{ type: 'diff', oldText: 'x', newText: 'y' }] })]),
  ];
  const got = changesOf(msgs, { cwd });
  const want = extractSessionModifiedFiles(msgs, cwd);
  assert.equal(got.total, want.files.length);
  assert.deepEqual(got.files.map((f) => [f.editCount, f.lastToolCallId, f.added, f.removed]), want.files.map((f) => [f.editCount, f.lastToolCallId, f.added, f.removed]));
  assert.deepEqual([got.files[0].firstOldText, got.files[0].lastNewText, got.files[0].cut], ['v1\n', 'v3\n', undefined]);
});

test('会话改动：单侧与总量都有上限，超出的仍列出路径与次数', () => {
  const big = 'x'.repeat(CHANGE_SIDE_CAP + 10);
  const one = changesOf([ai([edit('1', 'a.txt', big, 'y')])]).files[0];
  assert.deepEqual([one.cut, one.firstOldText.length, one.lastNewText], [true, CHANGE_SIDE_CAP, 'y']);
  const side = '图'.repeat(CHANGE_SIDE_CAP - 10);   // 按字节算是字符数的三倍
  const many = changesOf([ai(Array.from({ length: 60 }, (_, i) => edit(String(i), `f${i}.txt`, '', side)))]);
  assert.equal(many.total, 60);
  assert.equal(many.files.length, 60);
  assert.ok(Buffer.byteLength(JSON.stringify(many)) <= CHANGES_BYTES + 60 * 400);
  const last = many.files.at(-1);
  assert.deepEqual([last.cut, last.path, last.editCount, 'firstOldText' in last], [true, 'f59.txt', 1, false]);
});
