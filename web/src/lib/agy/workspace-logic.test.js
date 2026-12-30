// 分页之后的活动时间线与会话改动：消息只有末尾一段、工具内容可能被裁过，数字以服务端给的为准。
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeDiffLines, diffStatOf, toolDiffLines, normalizeHistoryMessages } from './logic.js';
import { buildActivityTimeline, joinTimelines, extractSessionModifiedFiles, sessionChangesView, changeLines } from './workspace-logic.js';
import { summarizeSteps } from './step-summary.js';

const lines = (n, f = (i) => `line ${i}`) => Array.from({ length: n }, (_, i) => f(i + 1)).join('\n') + '\n';
const edit = (toolCallId, path, oldText, newText, rest = {}) => ({ toolCallId, name: 'replace_file_content', kind: 'edit', status: 'completed', locations: [{ path }], diffs: [{ path, oldText, newText, ...rest }] });
const ai = (...tools) => ({ role: 'assistant', status: 'completed', blocks: tools.map((tool) => ({ type: 'tool', tool })) });
const live = (id, ...tools) => ({ id, role: 'assistant', status: 'streaming', blocks: tools.map((x) => ({ type: 'tool', toolCallId: x.toolCallId })), toolsById: Object.fromEntries(tools.map((x) => [x.toolCallId, x])) });

test('折叠其余行时从第一处改动前几行显示起', () => {
  const oldText = lines(1000);
  const newText = oldText.replace('line 700\n', 'changed 700\n');
  const d = computeDiffLines(oldText, newText, 360);
  assert.deepEqual([d.added, d.removed, d.truncated, d.totalLines, d.lines.length], [1, 1, true, 1001, 305]);
  assert.deepEqual([d.lines[0].oldNo, d.lines[3].type, d.lines[3].oldNo], [697, 'del', 700]);
  // 改动就在开头时与原来一样
  const top = computeDiffLines(oldText, 'new\n' + oldText, 360);
  assert.deepEqual([top.lines.length, top.lines[0].type, top.lines[0].newNo], [360, 'add', 1]);
});

test('增删行数：先用服务端给的，没有才按正文数', () => {
  assert.deepEqual(diffStatOf({ diffStat: { added: 7, removed: 2 } }), { added: 7, removed: 2 });
  assert.deepEqual(diffStatOf({ diffs: [{ oldText: '', newText: '', added: 40, removed: 3, cut: true }, { oldText: 'a\n', newText: 'a\nb\n' }] }), { added: 41, removed: 3 });
  assert.deepEqual(diffStatOf({}), { added: 0, removed: 0 });
  const sum = summarizeSteps([{ blk: { type: 'tool' }, tool: edit('1', 'a.js', '', '', { added: 40, removed: 3, cut: true }) }]);
  assert.deepEqual([sum.added, sum.removed], [40, 3]);
});

test('剥过公共行的 diff 按原文件的行号显示', () => {
  const d = toolDiffLines({ oldText: 'c1\nold\nc2\n', newText: 'c1\nnew\nmore\nc2\n', oldStart: 98, newStart: 98, added: 2, removed: 1, trimmed: true });
  assert.deepEqual([d.added, d.removed], [2, 1]);
  assert.deepEqual(d.lines.map((x) => [x.type, x.oldNo, x.newNo]), [['ctx', 98, 98], ['del', 99, null], ['add', null, 99], ['add', null, 100], ['ctx', 100, 101]]);
  assert.deepEqual(toolDiffLines({ oldText: 'a\n', newText: 'b\n' }).lines.map((x) => [x.oldNo, x.newNo]), [[1, null], [null, 1]]);
});

test('活动时间线：位置用整条会话里的下标，翻页前后同一条的 id 不变', () => {
  const raw = [{ role: 'user', text: '一' }, ai(edit('e1', 'a.js', 'x\n', 'y\n')), { role: 'user', text: '二' }, ai(edit('e2', 'b.js', '', 'z\n'))];
  const all = buildActivityTimeline(normalizeHistoryMessages(raw, 's'));
  const tail = buildActivityTimeline([...normalizeHistoryMessages(raw.slice(2), 's', 2), { role: 'user', text: '三' }, live('a-1', edit('e3', 'c.js', '', 'q\n'))]);
  assert.equal(tail.items[0].id, all.items[1].id);
  assert.deepEqual(tail.items.map((x) => [x.targetId, x.turnIndex]), [['e2', 3], ['e3', 5]]);
});

test('更早的记录接在前面，计数相加', () => {
  const outline = normalizeHistoryMessages([{ role: 'assistant', status: 'completed', blocks: [{ type: 'tool', tool: { toolCallId: 'o1', name: 'replace_file_content', kind: 'edit', status: 'completed', diffStat: { added: 5, removed: 4 } } }] }], 's', 9);
  const got = joinTimelines(buildActivityTimeline(outline), buildActivityTimeline([live('a-1', edit('e3', 'c.js', '', 'q\n'))]));
  assert.deepEqual(got.items.map((x) => [x.targetId, x.added, x.removed]), [['o1', 5, 4], ['e3', 2, 0]]);
  assert.deepEqual([got.counts.total, got.counts.edit, got.counts.execute], [2, 2, 0]);
  const only = buildActivityTimeline(outline);
  assert.equal(joinTimelines(buildActivityTimeline([]), only), only);
});

test('会话改动：服务端清单与正在进行的一轮合在一起', () => {
  const files = [
    { path: 'C:\\w\\src\\a.js', editCount: 2, lastToolCallId: 't2', added: 1, removed: 1, firstOldText: 'v1\n', lastNewText: 'v3\n' },
    { path: 'C:\\w\\big.txt', editCount: 1, lastToolCallId: 't3', added: 900, removed: 0, firstOldText: '', lastNewText: 'part\n', cut: true },
    { path: 'C:\\w\\huge.txt', editCount: 4, lastToolCallId: 't4', added: 50, removed: 60, cut: true },
  ];
  const idle = sessionChangesView(files, [], 'C:\\w');
  assert.deepEqual(idle.files.map((f) => [f.path, f.absPath, f.added, f.removed, f.editCount]), [['src/a.js', 'C:\\w\\src\\a.js', 1, 1, 2], ['big.txt', 'C:\\w\\big.txt', 900, 0, 1], ['huge.txt', 'C:\\w\\huge.txt', 50, 60, 4]]);
  assert.deepEqual(idle.total, { add: 951, del: 61 });
  assert.deepEqual(changeLines(idle.files[0]).lines.map((x) => x.type), ['del', 'add']);
  assert.deepEqual(changeLines(idle.files[2]).lines, []);

  const now = [live('a-1',
    edit('n1', 'c:/w/src/a.js', 'v3\n', 'v3\nv4\n'),
    edit('n2', 'huge.txt', 'h\n', 'h\nk\n'),
    edit('n3', 'new.js', '', 'one\ntwo'),
    { ...edit('n4', 'no.js', '', 'x\n'), status: 'failed' })];
  const got = sessionChangesView(files, now, 'C:\\w');
  assert.deepEqual(got.files.map((f) => [f.path, f.added, f.removed, f.editCount]), [['src/a.js', 2, 1, 3], ['big.txt', 900, 0, 1], ['huge.txt', 51, 60, 5], ['new.js', 2, 0, 1]]);
  assert.deepEqual(got.total, { add: 955, del: 61 });
  assert.deepEqual(files[0].lastNewText, 'v3\n', '不改传入的清单');
});

test('会话改动：服务端已经算进去的编辑不重复加', () => {
  const files = [{ path: '/w/a.js', editCount: 2, lastToolCallId: 't2', added: 2, removed: 0, firstOldText: '', lastNewText: '1\n2' }];
  const now = [live('a-1', edit('t1', '/w/a.js', '', '1\n'), edit('t2', '/w/a.js', '1\n', '1\n2\n'), edit('t3', '/w/a.js', '1\n2', '1\n2\n3'))];
  assert.deepEqual(sessionChangesView(files, now, '/w').files.map((f) => [f.editCount, f.added, f.removed]), [[3, 3, 0]]);
});

test('本地汇总遇到剥过公共行的 diff：数字用各次之和，不拿两个片段硬比', () => {
  const msgs = normalizeHistoryMessages([ai(
    edit('1', '/w/a.js', 'c\nx\nd\n', 'c\ny\nd\n', { oldStart: 10, newStart: 10, added: 1, removed: 1, trimmed: true }),
    edit('2', '/w/a.js', 'p\nq\n', 'p\nq\nr\n', { oldStart: 500, newStart: 500, added: 1, removed: 0, trimmed: true }),
  )], 's');
  const f = extractSessionModifiedFiles(msgs, '/w').files[0];
  assert.deepEqual([f.added, f.removed, f.editCount], [2, 1, 2]);
  assert.deepEqual(changeLines(f).lines.filter((x) => x.type !== 'ctx').map((x) => [x.type, x.oldNo ?? x.newNo]), [['del', 11], ['add', 11], ['add', 502]]);
});
