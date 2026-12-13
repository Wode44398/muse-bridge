// 回放台 · 页内：把页内的剧本（pages.mjs 的 pagePlay）喂进【真的】hub 与页内 store（依赖换成桩，见 harness.mjs），
// 每一拍打出四个分页的侧栏怎么摆——哪些会话收进块、块落在哪、展开不展开，文件夹行上的标识与计数，输入框上的芯片。
// 摆法走的是各页接入时要走的那一条路：planPage（先套摆法）→ arrangeRows（排成要画的东西，块算一行）→ groupOpen / chipOf / statsOf。
// 由 replay.mjs 调：
//   node web/scripts/collab-qa/replay.mjs pages                    四页都打
//   node web/scripts/collab-qa/replay.mjs pages --agent codex      只打一页（claude | codex | agy | dimensio）
//   node web/scripts/collab-qa/replay.mjs pages --quiet            只打每一拍「完整列表回来之后」的样子
// 每一拍打两次：推送刚到的那一下（完整列表还没重取），与完整列表回来之后（多走 1 秒）；两次一样的只打一次。
// 时间是假时钟（node:test 的 mock.timers），不真等。
import { mock } from 'node:test';
import { loadHub } from './harness.mjs';
import { T0 } from './make.mjs';
import { pagePlay } from './pages.mjs';
import { rowForm, groupHead, lineOf, metaKindOf, treeItems } from '../../src/components/collab/shape.js';
import { agentName, AGENT_ORDER } from '../../src/lib/collab/agents.js';

const GLYPH = { shell: '❯', edit: '✎', read: '▤', search: '⌕', view: '▣', plan: '⑂', wait: '◷' };
const ACT_NAME = { shell: '运行命令', edit: '编辑', read: '读取', search: '检索', view: '查看媒体', plan: '规划', wait: '等待' };
const TAG = { permission: '待批准', question: '待回复', pending: '待处理', vacant: '待接任', done: '已完成', err: '失败' };
const pad = (s, n) => { const w = [...String(s)].reduce((a, c) => a + (c.charCodeAt(0) > 255 ? 2 : 1), 0); return String(s) + ' '.repeat(Math.max(0, n - w)); };

// 行的第二行（界面的结论：shape.js 的 lineOf）
function second(s) {
  const l = lineOf(s);
  if (!l) return '';
  const text = l.mono ? '`' + l.text + '`' : l.text;
  if (l.tag) return `[${TAG[l.tag] || l.tag}]${text ? ' ' + text : ''}`;
  return `${GLYPH[l.k] || ' '} ${l.named ? ACT_NAME[l.k] : text}`;
}
// 块里的一行：谁 / 状态 / 标题 / 第二行 / 右侧一栏（页内的取法：头行有进度就写进度，已回报是对勾，其余是时长）
function rowLine(view, id, now, { lead = false, open = '' } = {}) {
  const s = view.sess[id];
  if (!s) return `?? ${id}`;
  const head = lead ? groupHead(view, view.groups[s.group]) : null;
  const kind = metaKindOf(s, { lead, progress: head ? head.progress : '', page: true });
  const right = kind === 'prog' ? head.progress : kind === 'check' ? '✓' : kind === 'time' ? Math.max(0, Math.floor((now - s.t0) / 60000)) + ' 分' : '';
  const line = rowForm(s, lead) === 'single' ? '' : second(s).slice(0, 38);
  return `${pad(s.agent ? agentName(s.agent) : '（空缺）', 12)} ${pad(s.st, 4)} ${pad(s.title.slice(0, 18), 22)} ${pad(line, 40)} ${pad(right, 5)}${open && s.sessionId === open ? ' ●' : ''}`;
}

function pageLines(P, agent, page, now) {
  const out = [];
  const view = P.pageView();
  const folders = page.folders;
  // ① 先套摆法：每个文件夹的全部会话一次交进去
  const plans = P.planPage(agent, folders.map((f) => ({ id: f.id, path: f.path, ids: f.rows.map((r) => r.id) })));
  const cur = folders.find((f) => f.rows.some((r) => r.id === page.open)) || null;
  const space = cur ? P.spaceOf(agent, { id: cur.id, path: cur.path }) : null;
  const chip = space ? P.chipOf(agent, page.open, space) : null;
  const tally = (st) => [st.need ? `${st.need} 项待处理` : '', st.run ? `${st.run} 项运行中` : ''].filter(Boolean).join('、');
  const chipText = !chip ? '没有（这个文件夹不是协作空间）'
    : chip.mode === 'group' ? `分段环 ${chip.done}/${chip.total}（${chip.segs.join(' ')}）` : '「协作」' + (tally(chip) ? ' ' + tally(chip) : '');
  const openRow = cur ? cur.rows.find((r) => r.id === page.open) : null;
  out.push(`  ── ${agentName(agent)} 页    打开着「${openRow ? openRow.title : ''}」    芯片：${chipText}`);
  folders.forEach((f, i) => {
    const plan = plans[i];
    let badge = '';
    if (plan.space) {
      const t = tally(P.statsOf(plan.space));
      badge = `    [与 ${P.sharedWith(plan.space, agent).map(agentName).join('、')} 共用${t ? '；收起时加上 ' + t : ''}]`;
    }
    out.push(`     ▌${f.name}${badge}`);
    // ② 照摆法排：块算一行
    for (const it of P.arrangeRows(plan, f.rows)) {
      if (it.kind === 'row') { out.push(`         · ${it.row.title}${it.row.id === page.open ? '  ●' : ''}`); continue; }
      const G = view.groups[it.gid];
      const shown = P.groupOpen(it.gid, agent, page.open);
      const where = it.key.startsWith('top:') ? '  （本页没有会话在组里：活动时排在文件夹最前）' : '';
      out.push(`       ◆ ${rowLine(view, G.planner, now, { lead: true, open: agent === view.sess[G.planner].agent ? page.open : '' })}${shown ? '' : '  （收成一行）'}${where}`);
      if (!shown) continue;
      for (const m of treeItems(view, G, false)) {
        if (m.fold) out.push(`         └ 已回报 ${m.n} 项（收成一行）`);
        else out.push(`         └ ${rowLine(view, m.sid, now, { open: agent === view.sess[m.sid].agent ? page.open : '' })}`);
      }
    }
  });
  return out;
}

export async function replayPages({ agent = '', quiet = false } = {}) {
  const play = pagePlay();
  const agents = agent ? [agent] : AGENT_ORDER;
  if (agent && !AGENT_ORDER.includes(agent)) { console.error('没有这一页：' + agent + '（可选：' + AGENT_ORDER.join(' | ') + '）'); return 1; }
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: T0 });
  const h = await loadHub({ pages: true });
  const P = h.pages;
  const off = P.usePages();               // 各页的侧栏 / 输入框挂载时调的那一下
  let clock = 0, pages = null;
  const advance = async (to) => { while (clock < to) { const d = Math.min(50, to - clock); mock.timers.tick(d); clock += d; await h.settle(1); } };
  const gets = () => h.api.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/api/collab/groups')).length;
  const snap = () => agents.flatMap((a) => pageLines(P, a, pages[a], T0 + clock)).join('\n');
  const stamp = (ms) => String(ms).padStart(6) + 'ms';
  const fxLines = () => h.pageFx.splice(0).map((f) => `  fx  回报 ${f.from} → ${f.to}（珠子沿树干回到头上的环）`);

  console.log(`场景：pages — ${play.label}`);
  for (const s of play.steps) {
    await advance(s.at);
    h.api.ctl.overview = s.overview;
    h.api.ctl.groups = s.groups;
    pages = s.pages;
    const before = gets();
    if (s.hello) h.emit({ type: 'hello', collabV: s.hello });
    if (s.ev) h.emit(s.ev);
    await h.settle();
    const first = snap(), fx1 = fxLines(), got1 = gets();
    await advance(s.at + 1000);            // 去抖 600ms 的重取走完
    const later = snap(), fx2 = fxLines(), got2 = gets();
    console.log(`\n[${stamp(s.at)}] ${s.say}`);
    const live = h.hub.groups.length, all = s.groups.length;
    const count = `总线上活动的组 ${live} 个，完整列表里 ${all} 个`;
    if (first !== later && !quiet) {
      console.log(`  · 推送刚到（${count}；这一下完整列表${got1 > before ? '取了' : '还没重取'}）`);
      console.log(first);
      for (const l of fx1) console.log(l);
      console.log(`  · 完整列表回来之后（这一拍取了 ${got2 - before} 次）`);
      console.log(later);
      for (const l of fx2) console.log(l);
    } else {
      console.log(`  · ${count}；这一拍完整列表${got2 > before ? `取了 ${got2 - before} 次` : '没有重取'}${first === later ? '，前后画面一样' : ''}`);
      console.log(later);
      for (const l of [...fx1, ...fx2]) console.log(l);
    }
  }
  console.log(`\n完整列表（GET /api/collab/groups）一共取了 ${gets()} 次，总览 ${h.api.calls.filter((c) => c.path === '/api/collab/overview').length} 次。`);
  off();
  h.dispose();
  mock.timers.reset();
  return 0;
}
