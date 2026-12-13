#!/usr/bin/env node
// 全 agent 协作 · 回放台：不起服务、不花模型额度，把一串事件喂进【真的】协作 store（web/src/lib/collab/hub.svelte.js，
// 依赖换成桩，见 harness.mjs），每一拍把视图模型与动效事件打出来。给单测对形状、给界面那几包看「数据长什么样」。
//
//   node web/scripts/collab-qa/replay.mjs                 列出场景
//   node web/scripts/collab-qa/replay.mjs gallery         状态一览（状态映射表逐行各一例）
//   node web/scripts/collab-qa/replay.mjs play            剧本：样稿「播放演示」那一段改写成的事件序列
//   node web/scripts/collab-qa/replay.mjs play-split      同上，按老服务端的两条推送（工作组那条晚到）回放
//   node web/scripts/collab-qa/replay.mjs seen-head | empty-group | offline   主页通览的三个边角（头行单行、成员都已不在、冷启动没连上）
//   node web/scripts/collab-qa/replay.mjs act-names       有图形、没有对象的活动：第二行在图形后面写活动的名称
//   node web/scripts/collab-qa/replay.mjs pages [--agent codex]   四个分页里的工作组（页内视图）：成组、成员回报那一拍、全部回报后
//                                                          转为不活动、规划者空缺、两个文件夹同一空间——每一拍打出各页侧栏怎么摆（replay-pages.mjs）
// 打出来的树里带着界面的结论（web/src/components/collab/shape.js）：头行排成单行的标「单行」、有成员行可收的标「▾」、
// 卡头只在连上之后才有「＋」。
//   选项：--json    每一拍打出完整的视图对象（JSON；主页通览的组件吃的就是它）
//         --events  只打出这个场景给调试口的指令序列（JSON：[{ at, say, load? | feed? | ui? | viewed? }]）——端到端里注入：
//                   页面上 localStorage['bridge-collab-debug']='1' 刷新后 __bridgeCollab.freeze(true)，
//                   load 那一拍调 __bridgeCollab.load(o)，feed 那一拍调 __bridgeCollab.feed(ev)（player.mjs 的 playScene 就是这么放的）
//         --rebase  配合 --events：把时刻整体平移到现在（真实页面上的表是真实时间，不平移的话时长全是几千小时）
//         --quiet   只打最后一拍
// 时间是假时钟（node:test 的 mock.timers）：剧本里的毫秒数照走，不真等。
import { mock } from 'node:test';
import { SCENES } from './fixtures.mjs';
import { loadHub } from './harness.mjs';
import { T0 } from './make.mjs';
import { toCommands } from './player.mjs';
import { rowForm, groupHead, canAdd, lineOf } from '../../src/components/collab/shape.js';

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const name = args.find((a) => !a.startsWith('--'));

// 页内的剧本（四个分页里的工作组）另有一套打法：见 replay-pages.mjs
if (name === 'pages') {
  const { replayPages } = await import('./replay-pages.mjs');
  const i = args.indexOf('--agent');
  process.exit(await replayPages({ agent: i >= 0 ? args[i + 1] || '' : '', quiet: flag('--quiet') }));
}

if (!name || !SCENES[name]) {
  console.log('场景：');
  for (const [k, s] of Object.entries(SCENES)) console.log('  ' + k.padEnd(12) + s.label);
  console.log('  ' + 'pages'.padEnd(12) + '四个分页里的工作组：侧栏怎么摆、文件夹行与芯片上写什么（选项：--agent <哪一页>、--quiet）');
  console.log('\n用法：node web/scripts/collab-qa/replay.mjs <场景> [--json | --events [--rebase]] [--quiet]');
  process.exit(name ? 1 : 0);
}
const scene = SCENES[name];
const steps = scene.steps;

if (flag('--events')) {
  console.log(JSON.stringify(toCommands(steps, flag('--rebase') ? Date.now() : T0), null, 2));
  process.exit(0);
}

// —— 把视图打成一棵树 ——
const GLYPH = { shell: '❯', edit: '✎', read: '▤', search: '⌕', view: '▣', plan: '⑂', wait: '◷' };
// 有图形、没有对象时界面在图形后面写的名称（Row.svelte 的 ACTS，这里是中文原文）
const ACT_NAME = { shell: '运行命令', edit: '编辑', read: '读取', search: '检索', view: '查看媒体', plan: '规划', wait: '等待' };
const pad = (s, n) => { const w = [...String(s)].reduce((a, c) => a + (c.charCodeAt(0) > 255 ? 2 : 1), 0); return String(s) + ' '.repeat(Math.max(0, n - w)); };
function second(s) {
  if (s.st === 'need') return `[${s.need.kind === 'question' ? '待回复' : s.need.kind === 'vacant' ? '待接任' : '待批准'}] ${s.need.mono ? '`' + s.need.text + '`' : s.need.text}`;
  if (s.st === 'done') return `[已完成] ${s.result}`;
  if (s.st === 'err') return `[失败] ${s.result}`;
  if (s.st === 'seen') return s.result ? `✓ ${s.result}` : '✓';
  const l = lineOf(s);
  if (!l) return '';
  return `${GLYPH[l.k] || ' '} ${l.named ? ACT_NAME[l.k] : l.mono ? '`' + l.text + '`' : l.text}`;
}
function rowLine(view, sid, now, lead = false) {
  const s = view.sess[sid];
  if (!s) return `      ?? ${sid}`;
  // 右侧一栏照界面的取法（Row.svelte）：已回报 / 已读是对勾；头行有成员行才出「已回报 / 派出」；没有动静的空着；其余是时长
  const head = lead ? groupHead(view, view.groups[s.group]) : null;
  const right = s.st === 'seen' ? '✓' : head && head.progress ? head.progress : s.st === 'idle' || !s.t0 ? '' : Math.max(0, Math.floor((now - s.t0) / 60000)) + ' 分';
  const form = rowForm(s, lead);
  const shape = (form === 'single' ? ' 单行' : '') + (head && head.toggle ? ' ▾' : '');
  return `${pad(s.agent || '（空缺）', 9)} ${pad(s.st, 4)} ${pad(s.title.slice(0, 22), 26)} ${pad(form === 'full' ? second(s).slice(0, 44) : '', 46)} ${right}${shape}`;
}
function printView(view, now, on = true) {
  if (!view.spaces.length) { console.log('    （没有工作空间：主页上不产生任何节点）'); return; }
  for (const sp of view.spaces) {
    const st = sp.stats;
    const tally = [['need', '待处理'], ['err', '失败'], ['done', '已完成'], ['run', '运行中']].filter(([k]) => st[k]).map(([k, w]) => `${w} ${st[k]}`).join(' · ');
    console.log(`    ▌${sp.name}${sp.collab ? (canAdd(sp, on) ? '  [协作 ＋]' : '  [协作]') : ''}${sp.temp ? '  [临时]' : ''}${sp.live ? '' : '  （只有名字浮着）'}${sp.open ? '' : '  （收起）'}${tally ? '   ' + tally : ''}`);
    if (!sp.live || !sp.open) continue;
    for (const gid of sp.groups) {
      const G = view.groups[gid];
      console.log('      ◆ ' + rowLine(view, G.planner, now, true));
      if (!G.open) continue;
      for (const m of G.members) console.log('        └ ' + rowLine(view, m, now));
    }
    for (const sid of sp.loose) console.log('      · ' + rowLine(view, sid, now));
  }
}

mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: T0 });
const h = await loadHub({ lastKnown: scene.lastKnown || {} });
let clock = 0;
const advance = async (to) => {
  // 一小步一小步走：中途到点的定时器（新行等一等、活动的最短停留、回主页标已读）各自落在自己的时刻上
  while (clock < to) { const d = Math.min(50, to - clock); mock.timers.tick(d); clock += d; await h.settle(1); }
};
const stamp = (ms) => String(ms).padStart(6) + 'ms';
function show(at, say, last = false) {
  const fx = h.fx.splice(0);
  if (flag('--quiet') && !last) return;
  console.log(`\n[${stamp(at)}] ${say || ''}`);
  if (flag('--json')) console.log(JSON.stringify(h.view(), (k, v) => (k.startsWith('_') ? undefined : v), 2));
  else printView(h.view(), T0 + clock, h.m.collabOn());
  for (const f of fx) console.log('    fx  ' + (f.type === 'spawn' ? `飞滴 → ${f.sid}  从 ${f.from}${f.delay ? `  （晚 ${f.delay}ms）` : ''}` : f.type === 'report' ? `回报 ${f.from} → ${f.to}` : `敲一下 ${f.sid}`));
}

console.log(`场景：${name} — ${scene.label}`);
// 一拍 = 一个带说明的步骤加上紧跟着它的无说明步骤（老服务端晚到的那条工作组推送）：等这一拍的事件都到了再打
let beat = null;
for (const s of steps) {
  if (s.say && beat) { show(beat.at, beat.say); beat = null; }
  await advance(s.at);
  if (s.overview) h.api.ctl.overview = s.overview;
  if (s.hello) h.emit({ type: 'hello', collabV: s.hello });
  if (s.ev) h.emit(s.ev);
  if (s.viewed) h.m.noteViewed(s.viewed);
  if (s.ui) Object.assign(h.state.ui, s.ui);
  await h.settle();
  if (s.say) beat = s;
}
if (beat) show(beat.at, beat.say);
// 收尾：让还在排着的定时器走完（扣着的新行、最短停留、回主页后的已读）
const end = (steps.at(-1)?.at || 0) + 4000;
await advance(end);
show(end, '收尾（排着的定时器走完之后）', true);
const posts = h.api.calls.filter((c) => c.method === 'POST');
if (posts.length) console.log('\n发出的写请求：\n' + posts.map((c) => '  ' + c.path + ' ' + JSON.stringify(c.body)).join('\n'));
console.log(`\n拉总览 ${h.api.calls.filter((c) => c.path === '/api/collab/overview').length} 次。`);
h.dispose();
mock.timers.reset();
process.exit(0);
