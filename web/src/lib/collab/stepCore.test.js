// 当前活动的归类与节奏（lib/collab/stepCore.js）：前缀归类表逐行；服务端给了 act / obj 时直接用；
// 节奏——一分钟的快手活换不超过 20 回、想 / 写不顶掉工具活动、开工立刻跟。
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyStep, nextShown, sameStep, MIN_DWELL_MS, YIELD_MS } from './stepCore.js';

const tool = (text, extra = {}) => ({ kind: 'tool', text, at: 1, ...extra });
const kt = (s) => (s ? [s.k, s.t, s.mono] : null);

test('Claude / dimensio：「<工具名>：<摘要>」按工具名分', () => {
  const cases = [
    ['Bash：npm test', ['shell', 'npm test', true]],
    ['Edit：E:\\proj\\src\\auth.mjs', ['edit', 'auth.mjs', true]],
    ['Write：/home/u/notes/plan.md', ['edit', 'plan.md', true]],
    ['MultiEdit：a/b/c.js', ['edit', 'c.js', true]],
    ['NotebookEdit：n.ipynb', ['edit', 'n.ipynb', true]],
    ['Read：design/协作方案.md', ['read', '协作方案.md', true]],
    ['Read：shots/主页.PNG', ['view', '主页.PNG', false]],
    ['Read：录屏/第 2 段.mp4', ['view', '第 2 段.mp4', false]],
    ['Grep：collabV', ['search', 'collabV', false]],
    ['Glob：**/*.svelte', ['search', '**/*.svelte', false]],
    ['WebSearch：view transitions', ['search', 'view transitions', false]],
    ['WebFetch：https://example.com/a', ['search', 'https://example.com/a', false]],
    ['ToolSearch：select:Read', ['search', 'select:Read', false]],
    ['TodoWrite', ['plan', '', false]],
    ['Task：拆成 3 项', ['plan', '拆成 3 项', false]],
    ['Agent：审查接口', ['plan', '审查接口', false]],
    ['ExitPlanMode', ['plan', '', false]],
    ['mcp__sessions__start_session：审查总览接口契约', ['plan', '审查总览接口契约', false]],
    ['SendMessage：补一下单测', ['plan', '补一下单测', false]],
    ['mcp__bridge__call：collab.board_set', ['plan', 'collab.board_set', false]],
    ['Skill：pdf', ['', 'pdf', false]],
    ['Browser', ['', 'Browser', false]],
    ['constructor：x', ['', 'x', false]],
  ];
  for (const [text, want] of cases) {
    assert.deepEqual(kt(classifyStep(tool(text), 'claude')), want, text);
    assert.deepEqual(kt(classifyStep(tool(text), 'dimensio')), want, text + '（dimensio）');
  }
  assert.equal(classifyStep(tool('Bash：ls'), 'claude').w, 'tool');
});

test('Codex：按中文短语分；认不出的不带图形', () => {
  const cases = [
    ['运行：node --test src/collab', ['shell', 'node --test src/collab', true]],
    ['改文件：ratings.csv 等 3 个', ['edit', 'ratings.csv 等 3 个', true]],
    ['改文件', ['edit', '', true]],
    ['搜索：11 月评分', ['search', '11 月评分', false]],
    ['更新计划', ['plan', '', false]],
    ['看图', ['view', '', false]],
    ['生成图片', ['', '生成图片', false]],
    ['bridge.collab_call', ['', 'bridge.collab_call', false]],
  ];
  for (const [text, want] of cases) assert.deepEqual(kt(classifyStep(tool(text), 'codex')), want, text);
});

test('Antigravity：标题是自由文本，不带图形', () => {
  assert.deepEqual(kt(classifyStep(tool('Read file'), 'agy')), ['', 'Read file', false]);
  assert.deepEqual(kt(classifyStep(tool('Running: npm test'), 'agy')), ['', 'Running: npm test', false]);
});

test('想 / 写 / 等：没有对象，w 标出是哪一种；服务端的口语默认文案不带出来', () => {
  assert.deepEqual(classifyStep({ kind: 'think', text: '在想', at: 1 }, 'claude'), { k: '', t: '', mono: false, w: 'think' });
  assert.deepEqual(classifyStep({ kind: 'write', text: '在写回答', at: 1 }, 'codex'), { k: '', t: '', mono: false, w: 'write' });
  assert.deepEqual(classifyStep({ kind: 'wait', text: '在等', at: 1 }, 'agy'), { k: 'wait', t: '', mono: false, w: 'wait' });
  assert.equal(classifyStep(null, 'claude'), null);
  assert.equal(classifyStep({ kind: 'tool', text: '' }, 'claude'), null);
  assert.equal(classifyStep({ kind: 'nope', text: 'x' }, 'claude'), null);
});

test('服务端给了 act / obj（补丁 S2）就直接用，不再猜前缀', () => {
  assert.deepEqual(kt(classifyStep(tool('Read file', { act: 'shell', obj: 'pnpm build' }), 'agy')), ['shell', 'pnpm build', true]);
  assert.deepEqual(kt(classifyStep(tool('运行：x', { act: 'read', obj: 'a.md' }), 'codex')), ['read', 'a.md', true]);
  assert.deepEqual(kt(classifyStep(tool('Bash：x', { act: 'view', obj: '图.png' }), 'claude')), ['view', '图.png', false]);
  assert.deepEqual(kt(classifyStep(tool('生成图片', { act: 'other', obj: '' }), 'codex')), ['', '生成图片', false]);
  assert.deepEqual(kt(classifyStep(tool('更新计划', { act: 'plan' }), 'codex')), ['plan', '', false]);
});

// —— 节奏 ——
const S = (k, t, w = 'tool') => ({ k, t, mono: false, w });
const THINK = { k: '', t: '', mono: false, w: 'think' };
const WRITE = { k: '', t: '', mono: false, w: 'write' };

test('开工立刻跟：头一个值不等', () => {
  const a = nextShown(null, S('read', 'a.md'), 1000);
  assert.deepEqual(a.cur, S('read', 'a.md'));
  assert.equal(a.due, 0);
  assert.equal(nextShown(null, null, 1000).cur, null, '这一轮还没有活动');
  assert.deepEqual(nextShown(null, THINK, 1000).cur, THINK, '还没用过工具：想也立刻显示');
});

test('最短停留：停留期间来的新值只记最后一个，到点再换', () => {
  let s = nextShown(null, S('read', 'a.md'), 0);
  s = nextShown(s, S('read', 'b.md'), 1000);
  assert.deepEqual(s.cur, S('read', 'a.md'));
  assert.equal(s.due, MIN_DWELL_MS);
  s = nextShown(s, S('shell', 'npm test'), 2000);
  assert.deepEqual(s.cur, S('read', 'a.md'));
  s = nextShown(s, S('shell', 'npm test'), MIN_DWELL_MS);       // 到点：换成最后记下的那个，中间的 b.md 跳过
  assert.deepEqual(s.cur, S('shell', 'npm test'));
  assert.equal(s.due, 0);
  // 同一类、对象也相同的不算换
  const same = nextShown(s, S('shell', 'npm test'), MIN_DWELL_MS + 5000);
  assert.equal(same.since, s.since);
  assert.equal(sameStep(S('shell', 'x'), S('shell', 'x')), true);
});

test('想 / 写不顶掉正在显示的工具活动，工具活动静了 8 秒才让位', () => {
  let s = nextShown(null, S('shell', 'npm test'), 0);
  s = nextShown(s, THINK, 4000);
  assert.deepEqual(s.cur, S('shell', 'npm test'), '过了最短停留也不让');
  assert.equal(s.due, YIELD_MS);
  s = nextShown(s, WRITE, 6000);
  assert.deepEqual(s.cur, S('shell', 'npm test'));
  s = nextShown(s, WRITE, YIELD_MS);
  assert.deepEqual(s.cur, WRITE, '到点让位给最后记下的那个');
  // 让位之后又来了工具活动：过了最短停留就换回工具
  s = nextShown(s, S('edit', 'a.js'), YIELD_MS + 500);
  assert.deepEqual(s.cur, WRITE);
  s = nextShown(s, S('edit', 'a.js'), YIELD_MS + MIN_DWELL_MS);
  assert.deepEqual(s.cur, S('edit', 'a.js'));
  // 想与写之间照最短停留换
  let t = nextShown(null, THINK, 0);
  t = nextShown(t, WRITE, 1000);
  assert.deepEqual(t.cur, THINK);
  t = nextShown(t, WRITE, MIN_DWELL_MS);
  assert.deepEqual(t.cur, WRITE);
});

test('停留期间先来了工具活动、紧跟着又来了一句想：到点先换上那个工具活动，想继续排着', () => {
  let s = nextShown(null, S('read', 'a.md'), 0);
  s = nextShown(s, S('shell', 'npm test'), 1000);
  s = nextShown(s, THINK, 1400);
  assert.equal(s.due, MIN_DWELL_MS);
  s = nextShown(s, null, MIN_DWELL_MS);
  assert.deepEqual(s.cur, S('shell', 'npm test'));
  assert.equal(s.due, 1000 + YIELD_MS, '想要等这个工具活动静满 8 秒');
  s = nextShown(s, null, 1000 + YIELD_MS);
  assert.deepEqual(s.cur, THINK);
  assert.equal(s.due, 0);
});

test('同一个工具活动被重推不刷新「最近的工具活动」时刻', () => {
  let s = nextShown(null, S('shell', 'ping'), 0);
  for (let t = 1000; t <= 7000; t += 1000) s = nextShown(s, S('shell', 'ping'), t);   // 每秒一推，内容没变
  s = nextShown(s, THINK, 7500);
  assert.equal(s.due, YIELD_MS, '从它头一次出现算 8 秒，不是从最后一次重推算');
  s = nextShown(s, THINK, YIELD_MS);
  assert.deepEqual(s.cur, THINK);
});

test('一分钟的快手活（每秒换一个工具，中间夹着想和写）：显示值换不超过 20 回', () => {
  let s = null, changes = 0, last = null;
  const feed = (inc, now) => {
    s = nextShown(s, inc, now);
    if (last && !sameStep(s.cur, last)) changes++;
    last = s.cur;
  };
  for (let sec = 0; sec < 60; sec++) {
    const now = sec * 1000;
    feed(S(['read', 'edit', 'shell', 'search'][sec % 4], 'f' + sec), now);
    feed(sec % 3 ? THINK : WRITE, now + 400);        // 工具之间的想 / 写
    if (s.due && s.due < now + 1000) feed(null, s.due);   // hub 到点再调一次（没有新值）
  }
  assert.ok(changes <= 20, `一分钟换了 ${changes} 回`);
  assert.ok(changes >= 10, `也不能卡住不动（${changes} 回）`);
  assert.notEqual(s.cur.w, 'think');
  assert.notEqual(s.cur.w, 'write');
});
