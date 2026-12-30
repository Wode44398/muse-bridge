import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffLines, splitPath, bar5 } from './diff.js';
import { fmtDur, fmtSecs, clock, fmtUntil, summaryLine, exploreText, approvalTag, outLines, toolView, nsKey, mediaFromText, mediaKindOf, isWidgetRow, agentVerb, reviewOf, pickAccount, switchText, firstLine, sessionTargetOf, spawnedRows, spawnedInThread } from './words.js';
import { rowsSummary } from '../turns.js';
import { track, hitsIn } from './streamFade.js';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (...p) => readFileSync(join(src, ...p), 'utf8');

test('unified diff 拆成带行号的行，段与段之间一个分隔', () => {
  const d = [
    'diff --git a/src/math.js b/src/math.js',
    '--- a/src/math.js',
    '+++ b/src/math.js',
    '@@ -12,3 +12,6 @@ export',
    ' export function divide(a, b) {',
    '-  return a / b',
    '+  if (b === 0) {',
    '+    throw new RangeError()',
    '+  }',
    '+  return a / b',
    ' }',
    '@@ -40,1 +43,1 @@',
    '-x',
    '+y',
    '\\ No newline at end of file',
  ].join('\n');
  const { lines, more } = diffLines(d);
  assert.equal(more, 0);
  assert.deepEqual(lines.slice(0, 3), [
    { n: 12, s: ' ', t: 'export function divide(a, b) {' },
    { n: 13, s: '-', t: '  return a / b' },
    { n: 13, s: '+', t: '  if (b === 0) {' },
  ]);
  assert.deepEqual(lines[6], { n: 17, s: ' ', t: '}' });
  assert.deepEqual(lines[7], { n: null, s: '@', t: '' });
  assert.deepEqual(lines.slice(8), [{ n: 40, s: '-', t: 'x' }, { n: 43, s: '+', t: 'y' }]);
});

test('新建 / 删除文件给的是整份内容：全是加或全是减；超出上限只计数', () => {
  assert.deepEqual(diffLines('a\nb\n', 'add').lines, [{ n: 1, s: '+', t: 'a' }, { n: 2, s: '+', t: 'b' }]);
  assert.deepEqual(diffLines('a', 'delete').lines, [{ n: 1, s: '-', t: 'a' }]);
  const big = diffLines(Array.from({ length: 10 }, (_, i) => 'l' + i).join('\n'), 'add', 4);
  assert.equal(big.lines.length, 4);
  assert.equal(big.more, 6);
  assert.deepEqual(diffLines('').lines, []);
});

test('路径拆目录与文件名、增删五格', () => {
  assert.deepEqual(splitPath('C:\\work\\proj\\src\\math.js'), { dir: 'proj/src/', name: 'math.js' });
  assert.deepEqual(splitPath('math.js'), { dir: '', name: 'math.js' });
  assert.deepEqual(bar5(4, 1), ['a', 'a', 'a', 'a', 'd']);
  assert.deepEqual(bar5(10, 2), ['a', 'a', 'a', 'a', 'd']);
  assert.deepEqual(bar5(3, 5), ['a', 'a', 'd', 'd', 'd']);
  assert.deepEqual(bar5(7, 0), ['a', 'a', 'a', 'a', 'a']);
  assert.deepEqual(bar5(0, 0), ['', '', '', '', '']);
});

test('时长与计时', () => {
  assert.equal(fmtDur(72_000), '1 分 12 秒');
  assert.equal(fmtDur(300), '1 秒');
  assert.equal(fmtSecs(800), '0.8s');
  assert.equal(fmtSecs(125_000), '2m 5s');
  assert.equal(fmtSecs(null), '');
  assert.equal(clock(12_500), '0:12');
  assert.equal(clock(3_723_000), '1:02:03');
  const now = new Date(2026, 10, 25, 14, 0).getTime();
  assert.equal(fmtUntil(new Date(2026, 10, 25, 16, 20).getTime(), now), '16:20');
  assert.equal(fmtUntil(Math.floor(new Date(2026, 10, 25, 16, 20).getTime() / 1000), now), '16:20');
  assert.equal(fmtUntil(new Date(2026, 10, 26, 9, 5).toISOString(), now), '11/26 09:05');
  assert.equal(fmtUntil(null, now), '');
});

test('收起后那一行', () => {
  const sum = { commands: 4, explored: 3, files: [{ a: 20, d: 2 }, { a: 4, d: 4 }, { a: 0, d: 0 }], a: 24, d: 6, ms: 72_000 };
  assert.deepEqual(summaryLine('done', sum), { text: '用时 1 分 12 秒 · 4 条命令 · 已更改 3 个文件', a: 24, d: 6 });
  assert.equal(summaryLine('stopped', { ...sum, files: [], commands: 0, explored: 0 }).text, '已停止 · 用时 1 分 12 秒');
  assert.equal(summaryLine('done', { commands: 0, explored: 2, files: [], a: 0, d: 0, ms: null }).text, '已查看 2 个文件');
  assert.equal(summaryLine('done', rowsSummary([{ kind: 'compact', status: 'ok' }], { ms: 8000 })).text, '用时 8 秒 · 已压缩上下文');
  assert.equal(summaryLine('done', { commands: 0, explored: 0, files: [], a: 0, d: 0, ms: null }).text, '工作记录');
  // 成员换过号的：收起来以后也写着换到了谁的
  assert.equal(summaryLine('done', { commands: 1, explored: 0, files: [], a: 0, d: 0, ms: 2000, moved: { crossed: 'shared' } }).text, '用时 2 秒 · 已改用服务器账号 · 1 条命令');
  assert.equal(summaryLine('done', { commands: 0, explored: 0, files: [], a: 0, d: 0, ms: 2000, moved: { crossed: '', chose: 'own' } }).text, '用时 2 秒 · 已改用自己的账号');
  assert.equal(summaryLine('done', { commands: 0, explored: 0, files: [], a: 0, d: 0, ms: 2000, moved: { crossed: '', back: 'own' } }).text, '用时 2 秒 · 已恢复使用自己的账号');
  assert.equal(summaryLine('error', { commands: 1, explored: 0, files: [], a: 0, d: 0, ms: 2000 }).text, '发生错误 · 用时 2 秒 · 1 条命令');
});

test('同类合并的「查看了」：同一文件只算一次', () => {
  const items = [
    { type: 'read', name: 'a.js', path: 'src/a.js' },
    { type: 'read', name: 'a.js', path: 'src/a.js' },
    { type: 'read', name: 'b.js', path: 'src/b.js' },
    { type: 'search', query: 'divide(', path: 'src' },
  ];
  assert.equal(exploreText(items), '2 个文件，1 次搜索');
  assert.equal(exploreText([{ type: 'list', path: 'src' }]), '1 个目录');
});

test('审批后缀、命令输出只留尾巴', () => {
  assert.equal(approvalTag('once'), '已允许一次');
  assert.equal(approvalTag('always'), '已在此对话中始终允许');
  assert.equal(approvalTag(undefined), '');
  const o = outLines('a\nb\nc\nd\n', 2);
  assert.deepEqual(o, { lines: ['c', 'd'], cut: 2 });
  assert.deepEqual(outLines(''), { lines: [], cut: 0 });
});

test('bridge 工具写成人话', () => {
  assert.equal(nsKey('bridge_browser'), 'browser');
  assert.equal(nsKey('bridge'), 'bridge');
  const b = toolView({ kind: 'tool', ns: 'bridge_browser', tool: 'browser', args: { action: 'navigate', url: 'http://localhost:5173/calc' }, status: 'ok', images: 1 });
  assert.equal(b.verb, '已使用浏览器');
  assert.equal(b.pre, '打开页面');
  assert.equal(b.obj, 'localhost:5173/calc');
  assert.equal(b.post, '截图 1 张');
  assert.deepEqual(b.link, { label: '在工作区查看', view: 'browser' });
  const term = toolView({ kind: 'tool', ns: 'bridge_terminal', tool: 'terminal', args: { command: 'npm test' }, status: 'ok' });
  assert.equal(term.verb, '已使用终端');
  assert.equal(term.obj, 'npm test');
  assert.equal(term.link.view, 'term');
  const legacy = toolView({ kind: 'mcp', server: 'bridge_browser', tool: 'screenshot', status: 'ok' });
  assert.equal(legacy.pre, '截取页面');
  const other = toolView({ kind: 'mcp', server: 'github', tool: 'create_issue', status: 'ok' });
  assert.equal(other.verb, '已调用');
  assert.equal(other.obj, 'github.create_issue');
  const chart = { kind: 'tool', ns: 'bridge_visualize', tool: 'show_widget', args: { title: '覆盖率', widget_code: '<svg/>' }, status: 'ok' };
  assert.equal(toolView(chart).verb, '已绘制图表');
  assert.equal(isWidgetRow(chart), true);
  assert.equal(isWidgetRow({ ...chart, args: { title: 'x' } }), false);
});

test('生成的媒体从回执里认出作品 id', () => {
  const row = {
    kind: 'tool', ns: 'bridge_media', tool: 'generate_image', status: 'ok', args: { prompt: '一只猫' },
    text: '已生成 · 实际 2048×2048\nC:\\Users\\x\\media\\3f2a1b4c-1111-4222-8333-944445555666.png\n同一次另外生成的 1 件：\nC:\\Users\\x\\media\\aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.JPG\n3f2a1b4c-1111-4222-8333-944445555666.png',
  };
  assert.equal(mediaKindOf(row), 'image');
  const segs = mediaFromText('image', row.text, '一只猫');
  assert.equal(segs.length, 2);
  assert.equal(segs[0].id, '3f2a1b4c-1111-4222-8333-944445555666');
  assert.equal(segs[1].ext, 'jpg');
  assert.equal(segs[0].prompt, '一只猫');
  assert.equal(toolView(row).verb, '已生成 2 张图片');
  assert.equal(toolView({ ...row, status: 'run', text: '' }).verb, '正在生成图片');
});

test('子智能体、自动审查、换号、原文第一行', () => {
  assert.equal(agentVerb('spawnAgent'), '已启动子智能体');
  assert.equal(agentVerb('wait'), '等待子智能体');
  assert.deepEqual(reviewOf({ review: { status: 'approved', rationale: '只装开发依赖' } }), { verdict: 'allow', reason: '只装开发依赖' });
  assert.deepEqual(reviewOf({ decision: 'denied', reason: '要删项目外的文件' }), { verdict: 'deny', reason: '要删项目外的文件' });
  assert.deepEqual(reviewOf(null), { verdict: '', reason: '' });
  const now = Date.now();
  const pool = { accounts: [
    { id: 'a', label: 'A' },
    { id: 'b', label: 'B', disabled: true },
    { id: 'c', label: 'C', cooling: { until: now + 60_000 } },
    { id: 'd', label: 'D', loggedIn: false },
    { id: 'e', label: 'E', cooling: { until: now - 1000 } },
  ] };
  assert.equal(pickAccount(pool, 'a', now).id, 'e');
  assert.equal(pickAccount({ accounts: [{ id: 'a' }] }, 'a', now), null);
  assert.equal(pickAccount(null, 'a'), null);
  // 当前账号优先；冻着的不给；和原账号是同一个 ChatGPT 账号的（本机登录的那份）没别的可换才给
  const three = { activeId: 'c', accounts: [{ id: 'local' }, { id: 'b' }, { id: 'c' }] };
  assert.equal(pickAccount(three, 'gone', now).id, 'c');
  assert.equal(pickAccount({ ...three, activeId: 'b' }, 'b', now).id, 'local');
  assert.equal(pickAccount({ accounts: [{ id: 'local', frozen: true }, { id: 'b' }] }, 'gone', now).id, 'b');
  const twins = { activeId: 'local', accounts: [{ id: 'local' }, { id: 'x', sameAsLocal: true }, { id: 'b' }] };
  assert.equal(pickAccount(twins, 'x', now).id, 'b'); assert.equal(pickAccount(twins, 'local', now).id, 'b');
  assert.equal(pickAccount({ accounts: twins.accounts.slice(0, 2) }, 'x', now).id, 'local');
  // 因为额度用尽换的：和它是同一个 ChatGPT 账号的那份不给；别的号撞了线，它的另一份登录也不给
  assert.equal(pickAccount({ accounts: twins.accounts.slice(0, 2) }, 'x', now, { quota: true }), null);
  const hot = (reason) => ({ accounts: [{ id: 'local', cooling: { until: now + 1000, reason } }, { id: 'x', sameAsLocal: true }, { id: 'b' }] });
  assert.equal(pickAccount({ ...hot('rate-limit'), activeId: 'x' }, 'c', now).id, 'b');
  assert.equal(pickAccount({ ...hot('auth'), activeId: 'x' }, 'c', now).id, 'x');
  // 进沙箱的成员：先在同一边找，这一边没有了才给另一边；冻着的、在冷却的都不给
  const boxed = { boxed: true, accounts: [{ id: 's1' }, { id: 's2' }, { id: 'o1', own: true }, { id: 'o2', own: true, frozen: true }, { id: 'o3', own: true, cooling: { until: now + 1000 } }, { id: 'o4', own: true }] };
  assert.equal(pickAccount(boxed, 'o1', now).id, 'o4'); assert.equal(pickAccount(boxed, 's1', now).id, 's2');
  assert.equal(pickAccount({ boxed: true, accounts: boxed.accounts.slice(0, 5) }, 'o1', now).id, 's1');
  // 从模型中心换回来：用他选着的那个，不替他挑到服务器的账号上
  assert.equal(pickAccount({ ...boxed, activeId: 'o1' }, 'hub', now).id, 'o1');
  assert.equal(firstLine('error[E0063]: missing\n  --> v2.rs'), 'error[E0063]: missing');
});

test('换号那一行：成员换了边的写清从谁的换到谁的，自己的账号之间换的写原因；管理员的照旧', () => {
  const m = (d) => switchText({ reason: 'member', ...d }, '公用');
  assert.equal(m({ crossed: 'shared', because: '已达用量上限' }), '自己的账号不可用（已达用量上限），已改用服务器账号');
  assert.equal(m({ crossed: 'own', own: true, label: '工作', because: '额度已用尽' }), '服务器账号不可用（额度已用尽），已改用自己的账号「工作」');
  assert.equal(m({ own: true, label: '工作', because: '登录已失效' }), '登录已失效，已切换至「工作」继续运行');
  assert.equal(m({ because: '原账号已冻结' }), '原账号已冻结，已切换至「公用」继续运行');
  assert.equal(m({ back: 'own', own: true, label: '工作' }), '已恢复使用自己的账号「工作」');
  assert.equal(m({ back: 'shared' }), '已恢复使用服务器账号');
  assert.equal(m({ chose: 'shared' }), '已改用服务器账号');
  assert.equal(m({ chose: 'own', own: true, label: '工作' }), '已改用自己的账号「工作」');
  assert.equal(m({ own: true, label: '工作' }), '已切换至「工作」继续运行');
  assert.equal(switchText({ reason: 'rate-limit' }, '乙'), '额度已用尽，已切换至 乙 继续运行');
  assert.equal(switchText({ reason: 'frozen' }, '乙'), '原账号已被冻结，已切换至 乙 继续运行');
  assert.equal(switchText({ reason: 'removed' }, '乙'), '原账号已被移除，已切换至 乙 继续运行');
  assert.equal(switchText({ reason: 'auth' }, '乙'), '原账号登录已失效，已切换至 乙 继续运行');
  assert.equal(switchText({ reason: 'picked' }, '模型中心'), '已切换至 模型中心 继续运行');
  assert.deepEqual(['rate-limit', 'auth', 'picked'].map((reason) => switchText({ reason }, '')), ['额度已用尽，已切换账号继续运行', '原账号登录已失效，已切换账号继续运行', '已切换账号继续运行']);
});

test('新字渐显：只记新长出来的那一截，过时的丢掉，变短时收回', () => {
  const st = { len: 0, chunks: [] };
  track(st, 5, 0);
  track(st, 9, 100);
  assert.deepEqual(st.chunks, [{ start: 0, end: 5, born: 0 }, { start: 5, end: 9, born: 100 }]);
  track(st, 9, 300);
  assert.deepEqual(st.chunks, [{ start: 5, end: 9, born: 100 }]);
  track(st, 7, 320);
  assert.deepEqual(st.chunks, [{ start: 5, end: 7, born: 100 }]);
  track(st, 7, 400);
  assert.deepEqual(st.chunks, []);
  assert.deepEqual(hitsIn([{ start: 5, end: 9, born: 100 }, { start: 2, end: 4, born: 150 }], 3, 8, 200), [
    { a: 0, b: 1, age: 50 },
    { a: 2, b: 5, age: 100 },
  ]);
});

test('占位拆段、文件大小', async () => {
  const { fillParts, fmtSize } = await import('./words.js');
  assert.deepEqual(fillParts('{from} 暂不可用，这一轮用了 {to}', { from: 'A', to: 'B' }), [
    { text: 'A', key: 'from' }, { text: ' 暂不可用，这一轮用了 ' }, { text: 'B', key: 'to' },
  ]);
  assert.deepEqual(fillParts('{x} y', {}), [{ text: '{x}' }, { text: ' y' }]);
  assert.equal(fmtSize(2048), '2 KB');
  assert.equal(fmtSize(3.4 * 1024 * 1024), '3.4 MB');
  assert.equal(fmtSize(0), '');
});

test('回执里的媒体文件路径', async () => {
  const { mediaPaths } = await import('./words.js');
  assert.deepEqual(
    mediaPaths('已保存到 D:\\proj\\assets\\hero.png ，另存 /tmp/out/x.mp4 和 D:\\proj\\assets\\hero.png、C:/x/y.JPG'),
    ['D:\\proj\\assets\\hero.png', '/tmp/out/x.mp4', 'C:/x/y.JPG'],
  );
  assert.deepEqual(mediaPaths('没有文件'), []);
});

test('正文里就地摆出来的文件：Codex 生图与只回了路径的媒体产物，收尾产物区据此去重', async () => {
  const { inlinePaths, pathKey } = await import('./words.js');
  const rows = [
    { kind: 'image', gen: true, id: 'g1', status: 'ok', path: 'C:\\Users\\a\\generated_images\\t\\exec-1.png' },
    { kind: 'image', gen: true, id: 'g2', status: 'run', path: '' },
    { kind: 'image', gen: false, id: 'v1', path: 'C:\\seen.png' },
    { kind: 'tool', ns: 'bridge_media', tool: 'generate_image', status: 'ok', text: '已保存到 D:\\proj\\hero.png' },
  ];
  const set = inlinePaths(rows);
  assert.ok(set.has(pathKey('c:/users/a/generated_images/t/EXEC-1.png')), '大小写、斜杠不同也算同一个');
  assert.ok(set.has(pathKey('D:\\proj\\hero.png')));
  assert.ok(!set.has(pathKey('C:\\seen.png')), '看图不算产物');
  assert.equal(set.size, 2);
});

test('回答正文用 ![]() 摆出来的图片，收尾产物区不再列第二遍；普通链接、代码里的写法不算', async () => {
  const { answerShows, pathKey } = await import('./words.js');
  const md = ['![对比](Renders/A/Compare.png)', '![b](<./out dir/b (1).png> "图")', '![c](C:/tmp/c%20d.png)', '![e](file:///D:/x/e.png)',
    '[数据](Renders/A/report.png)', '`![x](x.png)`', '```md', '![y](y.png)', '```', '![z](https://a.com/z.png)'].join('\n');
  const yes = ['D:\\P\\renders\\A\\Compare.png', 'D:\\P\\out dir\\b (1).png', 'C:\\tmp\\c d.png', 'D:\\x\\e.png'];
  const no = ['D:\\P\\Renders\\A\\report.png', 'D:\\P\\x.png', 'D:\\P\\y.png', 'D:\\P\\z.png', 'D:\\P\\Renders\\A\\OtherCompare.png'];
  assert.deepEqual([...answerShows(md, [...yes, ...no])].sort(), yes.map(pathKey).sort());
  assert.equal(answerShows('![a](Compare.png)', ['D:\\P\\Compare.png', 'D:\\P\\other\\Compare.png']).size, 0, '同名的分不清是哪张，都留着');
});

test('渲染回答、进度说明与计划的容器都要换本机图片的地址，漏一处就裂图', () => {
  for (const f of ['Answer', 'LogRow', 'TurnFoot']) {
    const tags = read('components', 'codex', f + '.svelte').match(/<div class="[^"]*\bmd\b[^>]*sel-text"[^\n]*renderMarkdown\(|<div class="md answer[^\n]*/g) || [];
    assert.ok(tags.length, f);
    for (const tag of tags) assert.ok(tag.includes('use:codexImages={sid}'), f + '：' + tag.slice(0, 80));
  }
});

test('会话协作工具那一行联系的会话：start_session 开出来的、send_message 的目标；认不出 / 调用号 / 别的工具不可点', () => {
  const links = [
    { id: 'c-3', agent: 'claude', parent: 'cx-1', parentAgent: 'codex', title: '写文档', name: 'docs' },
    { id: 'a-2', agent: 'agy', parent: 'cx-1', parentAgent: 'codex', title: '画图', name: 'draw' },
  ];
  const row = (tool, args, extra = {}) => ({ kind: 'tool', ns: 'bridge_sessions', tool, args, status: 'ok', text: '', ...extra });
  // 实时：结果里有 id
  assert.deepEqual(sessionTargetOf(row('start_session', { agent: 'agy', title: '画图' }, { text: '已开出 Antigravity 会话「画图」（id: a-9，name: draw）' }), { sid: 'cx-1', links }), { agent: 'agy', sessionId: 'a-9' });
  // 历史：没有结果，按父子关系认
  assert.deepEqual(sessionTargetOf(row('start_session', { title: '写文档' }), { sid: 'cx-1', links }), { agent: 'claude', sessionId: 'c-3' });
  assert.equal(sessionTargetOf(row('start_session', { title: '写文档' }, { status: 'fail' }), { sid: 'cx-1', links }), null, '没开出来的不可点');
  assert.deepEqual(sessionTargetOf(row('send_message', { to: 'draw', message: 'x' }), { sid: 'cx-1', links }), { agent: 'agy', sessionId: 'a-2' });
  assert.deepEqual(sessionTargetOf(row('send_message', { to: 'dimensio:d-1' }), { links }), { agent: 'dimensio', sessionId: 'd-1' });
  assert.equal(sessionTargetOf(row('send_message', { to: 'call_0a1b2c3d' }), { links }), null);
  assert.equal(sessionTargetOf(row('list_sessions', {}), { links }), null);
  assert.equal(sessionTargetOf({ kind: 'tool', ns: 'bridge_browser', tool: 'navigate', args: { to: 'c-3' } }, { links }), null);
  assert.equal(sessionTargetOf({ kind: 'cmd', cmd: 'ls' }, { links }), null);
  // 行上写的对象：send_message 没有标题时写目标
  assert.equal(toolView(row('send_message', { to: 'draw', message: 'x' })).obj, 'draw');
});

test('派出卡：这一轮里开成了的 start_session 合成一张（从工作记录里拿掉）；在跑、失败、认不出目标的、发消息的照旧是工具行', () => {
  const links = [{ id: 'c-3', agent: 'claude', parent: 'cx-1', parentAgent: 'codex', title: '写文档', name: 'docs' }];
  const row = (id, tool, args, extra = {}) => ({ id, kind: 'tool', ns: 'bridge_sessions', tool, args, status: 'ok', text: '', ...extra });
  const rows = [
    { id: 'c0', kind: 'cmd', cmd: 'ls', status: 'ok' },
    row('t1', 'start_session', { agent: 'agy', title: '画图' }, { text: '已开出 Antigravity 会话「画图」（id: a-9，name: draw）' }),
    row('t2', 'start_session', { title: '写文档' }),
    row('t3', 'start_session', { title: '还在开' }, { status: 'run' }),
    row('t4', 'start_session', { title: '没开成' }, { status: 'fail', text: 'id: x-1' }),
    row('t5', 'start_session', { title: '认不出' }),
    row('t6', 'send_message', { to: 'docs', message: '再补一句' }),
    row('t7', 'start_session', { agent: 'codex', title: '同一条' }, { text: '（id: cx-9）' }),
    row('t8', 'start_session', { agent: 'codex', title: '同一条' }, { text: '（id: cx-9）' }),
  ];
  const hintOf = (agent, sid) => (agent === 'codex' ? { busy: sid === 'cx-9', pending: false } : null);
  const out = spawnedRows(rows, { sid: 'cx-1', links, hintOf });
  assert.deepEqual([...out.ids], ['t1', 't2', 't7', 't8'], '这几行从工作记录里拿掉');
  assert.deepEqual(out.rows, [
    { agent: 'agy', sessionId: 'a-9', title: '画图' },
    { agent: 'claude', sessionId: 'c-3', title: '写文档' },
    { agent: 'codex', sessionId: 'cx-9', title: '同一条', hint: { busy: true, pending: false } },
  ], '同一会话只留一行；页面知道的状态带在 hint 上');
  assert.deepEqual(spawnedRows([], { sid: 'cx-1', links }), { ids: new Set(), rows: [] });
  assert.equal(spawnedRows(rows, { sid: 'cx-1', links: [] }).ids.has('t2'), false, '历史里没有结果、链接还没到：先是工具行');
});

test('对话里的往来（读源码断言）：转来 / 回报换成共用往来卡、正文走这一页的 Markdown；派出卡在记录之后、回答之前；已回报在回答之后', () => {
  const log = read('components', 'codex', 'LogRow.svelte');
  assert.match(log, /\{#if row\.relay && row\.items\?\.length\}[\s\S]{0,200}<RelayCard \{item\} agent="codex" sessionId=\{sid\} \{dark\} md=\{renderMarkdown\} onopen=\{openOwn\} \/>/);
  assert.ok(!log.includes("t('来自会话')") && !log.includes("t('来自其他会话的消息')"), '旧的抬头不再用');
  const turn = read('components', 'codex', 'Turn.svelte');
  const at = (s) => turn.indexOf(s);
  assert.match(turn, /<WorkLog\b[^>]*hide=\{spawned\.ids\}/, '开成了的那几行从记录里拿掉');
  assert.ok(at('{#if outCard}<RelayCard item={outCard}') > at('<WorkLog '), '派出卡在记录之后');
  assert.ok(at('{#if outCard}<RelayCard item={outCard}') < at('<Answer {turn} {sid} />'), '回答之前');
  assert.ok(at('{#each sent as item, i (i)}<RelayCard {item}') > at('<Answer {turn} {sid} />'), '已回报在回答之后');
  assert.match(turn, /\{#if turn\.relay\}<LogRow row=\{turn\.relay\} \{turn\} \{sid\} \/>\{\/if\}/, '轮头那条不随记录收起，位置不动');
  const wl = read('components', 'codex', 'WorkLog.svelte');
  assert.match(wl, /logRows\(turn\)\.filter\(\(r\) => !hide\.has\(r\.id\)\)/);
});

test('拉取请求检查结果的框与改之前逐字相同（结构、文字、样式；正文不保留换行）', () => {
  const log = read('components', 'codex', 'LogRow.svelte');
  const frame = log.slice(log.indexOf('{:else if row.relay}'), log.indexOf('{:else}', log.indexOf('{:else if row.relay}')));
  // 改之前（463c9acc）检查结果走的那一支：认不出来源（relayKnown 为假）时的画法
  assert.match(frame, /<div class="row" use:enter>\s*<div class="relay sq">\s*<div class="hd">\s*(?:<!--[^>]*-->\s*)?<Icon name="msg" class="mi-ico" \/>\s*<span class="rl-h" title=\{head\.full\}><span class="rl-lead">\{head\.lead\}<\/span>\{#if head\.title\}<span class="rl-ti">\{head\.title\}<\/span>\{\/if\}<\/span>\s*<\/div>\s*\{#if row\.text\}<p class="sel-text">\{row\.text\}<\/p>\{\/if\}\s*<\/div>\s*<\/div>/);
  assert.match(frame, /relayHeadParts\(\{ kind: row\.rk, from: null \}/);
  const css = log.slice(log.indexOf('<style>'));
  assert.ok(css.includes('.relay .rl-h { flex: 0 1 auto; min-width: 0; display: flex; align-items: baseline; }'));
  assert.ok(css.includes('.relay .rl-lead { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }'));
  assert.ok(!/\.relay p\b/.test(css), '框的正文不另设换行规则（原来就是压平的）');
  assert.ok(!/\.relay p\b/.test(read('components', 'codex', 'theme.css').replace(/\.relay p \{ margin: 0; color: var\(--fg2\); font-size: 13px; \}/, '')), 'theme.css 里只有原来那一条');
});

test('派出卡：同标题的派活按整条线程的先后各对各的会话（历史里工具行不带结果，只能按标题找）；没开成的回话不顶替', () => {
  const links = [
    { id: 'c-5', agent: 'claude', parent: 'cx-1', parentAgent: 'codex', title: '代码审查', name: 'r2', at: 50 },
    { id: 'c-1', agent: 'claude', parent: 'cx-1', parentAgent: 'codex', title: '代码审查', name: 'r1', at: 10 },
    { id: 'c-7', agent: 'claude', parent: 'cx-1', parentAgent: 'codex', title: '代码审查', name: 'r3', at: 70 },
  ];
  const row = (id, extra = {}) => ({ id, kind: 'tool', ns: 'bridge_sessions', tool: 'start_session', args: { title: '代码审查' }, status: 'ok', text: '', ...extra });
  const turns = [
    { key: 't1', rows: [row('a')] },
    { key: 't2', rows: [{ id: 'x', kind: 'cmd', cmd: 'ls', status: 'ok' }] },
    { key: 't5', rows: [row('b'), row('c')] },
  ];
  const opts = { sid: 'cx-1', links };
  assert.deepEqual(spawnedInThread(turns, turns[0], opts).rows.map((r) => r.sessionId), ['c-1'], '第 1 轮认最早的那条');
  assert.deepEqual(spawnedInThread(turns, turns[2], opts).rows.map((r) => r.sessionId), ['c-5', 'c-7'], '第 5 轮跳过第 1 轮认走的；同一轮两个同标题的各认各的');
  assert.deepEqual([...spawnedInThread(turns, turns[2], opts).ids], ['b', 'c']);
  assert.deepEqual(spawnedInThread(turns, { key: 'zz', rows: [row('d')] }, opts).rows.map((r) => r.sessionId), ['c-1'], '不在列表里的轮只看它自己');
  // 结果里带 id 的先认走，后面按标题找的不再拿它
  const live = [{ key: 'k1', rows: [row('e', { text: '已开出子会话「代码审查」（id: c-1，name: r1）' }), row('f')] }];
  assert.deepEqual(spawnedInThread(live, live[0], opts).rows.map((r) => r.sessionId), ['c-1', 'c-5']);
  // 没开成的回话（以「没有开」开头，里面可能列着项目的 id）不算，也不去按标题找
  const refused = [{ key: 'k2', rows: [row('g', { text: '没有开：没有叫「x」的项目。能用的项目：「web」（id: p-1）' })] }];
  assert.deepEqual(spawnedInThread(refused, refused[0], opts).rows, []);
});

test('一轮：用户气泡显示过 stripBootNote（重试仍发原文）；派出卡菜单的「重命名」确认还是那条线程才改', async () => {
  const turn = read('components', 'codex', 'Turn.svelte');
  assert.match(turn, /const userShown = \$derived\(stripBootNote\(turn\.user\?\.text \|\| ''\)\);/);
  assert.match(turn, /\{#if userShown\}<div class="msg-user sq sel-text" use:rise>\{userShown\}<\/div>\{\/if\}/);
  assert.ok(!turn.includes('{turn.user.text}'), '气泡里不再直接画原文');
  assert.match(turn, /await tick\(\);\s*if \(codex\.sessionId !== id\) return;[^\n]*\s*renameInTop\(\);/);
  assert.match(read('components', 'codex', 'TurnFoot.svelte'), /send\(turn\.user\.text,/, '重试发的仍是原文');
  const { stripBootNote } = await import('../../collab/envelope.js');
  const raw = '把登录页做完\n\n（bridge：上面是用户在主页开的一个工作目标，工作组 grp_0a1b2c3d。你是这个组的规划者：先拆计划再派活。）';
  assert.equal(stripBootNote(raw), '把登录页做完');
});
