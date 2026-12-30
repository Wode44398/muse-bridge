<script>
  // 工作组详情（方案 4.f）：ios27 Sheet，里面用设置页同一套分组列表（settings/ios/kit.css 的 .ig / .r，白色分组卡片、小节标题留在玻璃上）。
  //   目标     多行文本框，改了才出右上的 ✓（POST /api/collab/group/set { group, goal }）
  //   规划者   一行：标志、会话标题、哪一家；「接任…」推入一页，列出同一协作空间里可以接任的会话（组员在前，dimensio 不列）→ 确认框
  //            → POST /api/collab/group/handover { group, to }。规划者空缺的组一进来就落在这一页
  //   严格模式 「规划者只分派、不执行」开关：只有 Claude 规划者能开，别家与空缺时置灰、副标题写原因；project 类型的组恒开
  //   计划与决定、建议（只读）、分工（每个成员一行：标志、任务名、结果摘要、状态词；点一行 = 打开那条会话）
  //   暂停 / 继续全组  点了直接执行（groupActs.svelte.js）
  //   归档     确认框 → POST /api/collab/group/set { group, archived: true }，成了表单收下去
  // 数据：组本身取 hub.groups（推送随时更新）；看板全文打开时 GET /api/collab/board?group=，之后组的 board.rev 变了再拉。
  // 被拒（409 等）的原因写在那一组下面（中性的话，见 sheetsCore.groupErrorText），不用提示条。
  // 入参：group = 组 id；page = 'main' | 'handover'（菜单「设为规划者」与空缺那一行直接进接任页）；
  //       to = 预选的接任者 ref（菜单「设为规划者」：进来就弹接任确认）；dark = 主页此刻的明暗；onclose() 表单该卸下了。
  // 系统返回：在接任页时退回详情，否则收起表单。
  import { setContext, untrack } from 'svelte';
  import Sheet from '../ios27/Sheet.svelte';
  import TextField from '../ios27/TextField.svelte';
  import Toggle from '../ios27/Toggle.svelte';
  import Sym from '../ios27/Sym.svelte';
  import '../ios27/ink.css';
  import './tokens.css';
  import Mark from './Mark.svelte';
  import { hub, collabView } from '../../lib/collab/hub.svelte.js';
  import { getBoard, setGroup, handoverGroup } from '../../lib/collab/api.js';
  import { openAgentSession } from '../../lib/collab/open.js';
  import { agentName, markSrc, CLAWD } from '../../lib/collab/agents.js';
  import { findRow, segsOf } from '../../lib/collab/viewCore.js';
  import { uiConfirm } from '../../lib/dialogs.js';
  import { pushBackLayer } from '../../lib/nav.js';
  import { onMdClick } from '../../lib/linkNav.js';
  import { ui } from '../../lib/state.svelte.js';
  import { groupCtl } from '../../lib/collab/groupActs.svelte.js';
  import { calm } from './calm.js';
  import { relTime } from '../../lib/format.js';
  import { t } from '../../lib/i18n.js';
  import {
    GOAL_MAX, clipTitle, normGoal, goalProblem, isVacant, strictState, canHandover, handoverCandidates, memberState, byName, sortSuggestions, groupErrorText,
  } from './sheetsCore.js';

  let { group: gid = '', page: startPage = 'main', to = '', dark = false, onclose } = $props();
  setContext('ios27', { get dark() { return dark; }, ink: true });

  const live = $derived(hub.groups.find((g) => g && g.id === gid) || null);
  let loaded = $state.raw(null);    // GET /api/collab/board 的返回 { group, board }
  // 自己刚改成的值（接口已回、推送还没到）：推送到了（hub.groups 换了一份）就以推送为准
  let over = $state.raw(null);      // { base: 改时的那份 live, fields }
  const G = $derived.by(() => {
    const g = live || (loaded && loaded.group) || null;
    if (!g || !over) return g;
    return over.base === live ? { ...g, ...over.fields } : g;
  });
  const board = $derived((loaded && loaded.board) || null);

  let page = $state(untrack(() => (startPage === 'handover' || (live && isVacant(live)) ? 'handover' : 'main')));
  let moved = false;                // 用户自己切过页（看板晚到时别再把人拽去接任页）
  let busy = $state('');            // 'goal' | 'strict' | 'handover' | 'archive'
  let err = $state(null);           // { at, text }
  let edited = $state(null);        // 目标的草稿（null = 没动过；存好后清回 null，之后规划者改的目标照常显示）
  let leaving = $state(false);
  let renderMd = $state(null);

  const strict = $derived(strictState(G));
  const goalShown = $derived(edited ?? G?.goal ?? '');
  const dirty = $derived(edited !== null && normGoal(edited) !== normGoal(G?.goal ?? ''));
  const cands = $derived(G ? handoverCandidates(G, { runs: hub.runs, recent: hub.recent, groups: hub.groups }) : []);
  const view = $derived(collabView());
  const ctl = $derived(G && view.groups[gid] ? groupCtl(view, view.groups[gid]) : null);
  const plannerRow = $derived(G && !isVacant(G) ? findRow(view, { ref: G.planner.ref }) : null);
  const members = $derived(G && Array.isArray(G.members) ? G.members.filter((m) => m && m.ref) : []);
  const decisions = $derived(board && Array.isArray(board.decisions) ? [...board.decisions].reverse() : []);
  const suggestions = $derived(sortSuggestions(board && board.suggestions));

  // 看板：打开时拉一次；组的 board.rev 变了再拉（请求在回调里落，$effect 只发起）
  let boardRev = -1, first = true;
  function load() {
    getBoard(gid).then((r) => {
      loaded = r || null;
      if (first) {
        first = false;
        if (!moved && page === 'main' && r && isVacant(r.group)) page = 'handover';
      }
    }, (e) => { if (!loaded) err = { at: 'load', text: groupErrorText(e, 'load') }; });
  }
  $effect(() => {
    const rev = Number(live && live.board && live.board.rev) || 0;
    untrack(() => { if (rev !== boardRev) { boardRev = rev; load(); } });
  });
  // 计划的 markdown 渲染：用到才加载（marked + DOMPurify，Claude 页同一份）
  $effect(() => {
    if (!board || !board.plan || renderMd) return;
    import('../../lib/md.js').then((m) => { renderMd = m.renderMarkdown; }, () => {});
  });
  // 计划里的站内 / 相对 / 路径式链接没有可打开的去处（计划不挂在某一条会话上，解析不出是哪个文件）：去掉 href，
  // 显示成普通文字，不留一个点了没反应的链接。外链（http / https / mailto / tel）照常。参数只用来在计划变了之后重跑。
  function plainInternalLinks(node) {
    const run = () => { for (const a of node.querySelectorAll('a[href]')) if (!/^(https?:|mailto:|tel:)/i.test(a.getAttribute('href') || '')) a.removeAttribute('href'); };
    run();
    return { update: run };
  }

  // 菜单「设为规划者」进来：组到手就弹接任确认（只弹一次）
  let askedTo = false;
  $effect(() => {
    if (!to || askedTo || !G) return;
    askedTo = true;
    const c = untrack(() => cands.find((x) => x.ref === to));
    if (c && !c.blocked) queueMicrotask(() => ask(c));
    else untrack(() => { err = { at: 'handover', text: c ? t('规划者只分派时仅 Claude 可接任') : t('此会话无法接任') }; });
  });

  // 系统返回：只在主页看得见时挂这一层（表单开着时从通知横幅进了别的分页，第一下返回不能被看不见的表单吃掉）
  const shown = $derived(ui.screen === 'home' && !ui.settingsOpen);
  $effect(() => {
    if (!shown) return;
    return pushBackLayer(() => { if (page !== 'main') go('main'); else leave(); });
  });

  function go(p) { moved = true; err = null; page = p; }
  function leave() {
    if (leaving) return;
    leaving = true;
    setTimeout(() => onclose?.(), calm() ? 0 : 250);   // 系统减少动态效果、或用户关了转场：直接收
  }
  // 接口回来的那份组视图先顶上（live 在、推送还没到时叠在 live 上；live 不在就当看板那份的组）
  function applied(r, fields) {
    const g = r && r.group ? r.group : null;
    if (g && !live) loaded = { ...(loaded || {}), group: g };
    over = { base: live, fields: g || fields };
  }

  async function saveGoal() {
    const g = normGoal(edited ?? '');
    if (busy || goalProblem(g)) return;
    busy = 'goal'; err = null;
    try { const r = await setGroup({ group: gid, goal: g }); applied(r, { goal: g }); edited = null; }
    catch (e) { err = { at: 'goal', text: groupErrorText(e, 'goal') }; }
    finally { busy = ''; }
  }
  async function toggleStrict() {
    const s = strictState(G);
    if (busy || s.locked) return;
    const want = !s.on;
    busy = 'strict'; err = null;
    try { const r = await setGroup({ group: gid, strict: want }); applied(r, { strict: want }); }
    catch (e) { err = { at: 'strict', text: groupErrorText(e, 'strict') }; }
    finally { busy = ''; }
  }
  async function ask(c) {
    if (busy || !c || c.blocked) return;
    const ok = await uiConfirm(t('由 {agent}「{title}」接任规划者？', { agent: agentName(c.agent), title: c.title || '' }), {
      detail: t('组员将转由新的规划者管理。'), okLabel: t('接任'),
    });
    if (!ok) return;
    busy = 'handover'; err = null;
    try {
      const r = await handoverGroup({ group: gid, to: c.ref });
      applied(r, null);
      moved = true; page = 'main';
    } catch (e) { err = { at: 'handover', text: groupErrorText(e, 'handover', c.agent) }; }
    finally { busy = ''; }
  }
  async function archive() {
    if (busy || !G) return;
    const ok = await uiConfirm(t('归档工作组「{goal}」？', { goal: clipTitle(G.goal, 60) }), {
      detail: t('归档后不再显示在主页，组内会话保留。'), okLabel: t('归档'), danger: true,
    });
    if (!ok) return;
    busy = 'archive'; err = null;
    try { await setGroup({ group: gid, archived: true }); leave(); }
    catch (e) { err = { at: 'archive', text: groupErrorText(e, 'archive') }; }
    finally { busy = ''; }
  }
  // 分工表里点一行：表单先收（回到主页时不该还开着），再进那一家的分页、落在那条会话上
  function openMember(m) {
    if (!m || !m.agent) return;
    onclose?.();
    openAgentSession({ agent: m.agent, sessionId: m.sessionId || '' });
  }
</script>

{#snippet mark(agent)}
  <span class="gm" aria-hidden="true">
    {#if agent === 'claude'}
      <svg viewBox={CLAWD.viewBox} width="20" height="14"><path d={CLAWD.body} fill={CLAWD.fill} /><path d={CLAWD.eyes} fill={CLAWD.eyeFill} /></svg>
    {:else if markSrc(agent, dark)}
      <img src={markSrc(agent, dark)} alt="" draggable="false" />
    {/if}
  </span>
{/snippet}
{#snippet chev()}<Sym name="chevron.right" weight={600} size={13} class="chev" />{/snippet}
{#snippet errAt(at)}{#if err && err.at === at}<p class="gfoot err" role="alert">{err.text}</p>{/if}{/snippet}

<div class="ios i27ink collab-ink gp-wrap" class:dark class:leave={leaving}>
  <Sheet title={page === 'handover' ? t('接任') : t('工作组详情')} closeLabel={t('关闭')} backLabel={t('返回')} confirmLabel={t('保存')}
    confirmDisabled={!!busy || !!goalProblem(edited ?? '')} onclose={() => onclose?.()}
    onback={page === 'handover' ? () => go('main') : null}
    onconfirm={page === 'main' && dirty ? saveGoal : null}>
    {#if !G}
      {#if err}{@render errAt('load')}{:else}<div class="gp-load" role="status"><span class="gp-spin" aria-hidden="true"></span></div>{/if}
    {:else if page === 'handover'}
      {#if cands.length}
        <div class="ig">
          {#each cands as c (c.ref)}
            <button type="button" class="r" disabled={!!busy || !!c.blocked} onclick={() => ask(c)}>
              {@render mark(c.agent)}
              <span class="r-main">
                <span class="r-tx"><span class="gp-one">{c.title || agentName(c.agent)}</span>
                  {#if c.blocked}<span class="r-sub">{t('规划者只分派时仅 Claude 可接任')}</span>{:else if c.member}<span class="r-sub">{t('组员')}</span>{/if}</span>
                <span class="r-d">{agentName(c.agent)}</span>
              </span>
            </button>
          {/each}
        </div>
      {:else}
        <p class="gp-empty">{t('同一协作空间内暂无可接任的会话')}</p>
      {/if}
      {@render errAt('handover')}
    {:else}
      <p class="ghead">{t('目标')}</p>
      <div class="gp-goal">
        <TextField value={goalShown} multiline rows={3} readonly={busy === 'goal'} aria-label={t('目标')}
          oninput={(e) => { edited = e.currentTarget.value; if (err && err.at === 'goal') err = null; }} />
      </div>
      {#if goalProblem(goalShown) === 'long'}
        <p class="gfoot err" role="alert">{t('目标需为 1–{n} 字', { n: GOAL_MAX })}</p>
      {:else}
        {@render errAt('goal')}
      {/if}

      <p class="ghead">{t('规划者')}</p>
      <div class="ig">
        <div class="r">
          {#if isVacant(G)}
            <Mark agent="" st="need" size={26} {dark} />
            <span class="r-main"><span class="r-tx">{t('待接任')}</span></span>
          {:else}
            {@const ps = memberState(null, plannerRow)}
            <Mark agent={G.planner.agent} st={ps.st} size={26} {dark} segs={ps.st === 'bg' || ps.st === 'paused' ? segsOf(view, gid) : null} />
            <span class="r-main">
              <span class="r-tx"><span class="gp-one">{G.planner.title || G.goal}</span>
                <span class="r-sub">{agentName(G.planner.agent)}</span></span>
              {#if ps.word}<span class="r-d">{ps.word}</span>{/if}
            </span>
          {/if}
        </div>
        {#if canHandover(G)}
          <button type="button" class="r" disabled={!!busy} onclick={() => go('handover')}>
            <span class="r-main"><span class="r-tx">{t('接任…')}</span>{@render chev()}</span>
          </button>
        {/if}
      </div>
      {@render errAt('handover')}

      <div class="ig">
        <div class="r">
          <span class="r-main">
            <span class="r-tx">{t('规划者只分派、不执行')}{#if strict.why}<span class="r-sub">{strict.why}</span>{/if}</span>
            <Toggle checked={strict.on} disabled={strict.locked || !!busy} label={t('规划者只分派、不执行')} onchange={toggleStrict} />
          </span>
        </div>
      </div>
      {@render errAt('strict')}

      {#if board && board.plan}
        <p class="ghead">{t('计划')}</p>
        <div class="ig gp-plan">
          <!-- 计划里的链接：站内 / 相对 / 路径式的一律不让整页跳走（lib/linkNav.js 的约定，每个 markdown 容器都挂），并显示成普通文字（plainInternalLinks） -->
          {#if renderMd}<div class="gp-md" role="presentation" onclick={onMdClick} use:plainInternalLinks={board.plan}>{@html renderMd(board.plan)}</div>{:else}<div class="gp-md gp-pre">{board.plan}</div>{/if}
        </div>
      {/if}

      {#if decisions.length}
        <p class="ghead">{t('决定')}</p>
        <div class="ig">
          {#each decisions as d, i (i)}
            <div class="r"><span class="r-main"><span class="r-tx gp-wrapx">{d.text}<span class="r-sub">{relTime(d.at)} · {byName(d.by)}</span></span></span></div>
          {/each}
        </div>
      {/if}

      {#if suggestions.length}
        <p class="ghead">{t('建议')}</p>
        <div class="ig">
          {#each suggestions as s (s.id)}
            <div class="r" class:gp-done={s.done}>
              <span class="r-main">
                <span class="r-tx gp-wrapx">{s.text}<span class="r-sub">{relTime(s.at)} · {byName(s.by)}</span></span>
                {#if s.done}<Sym name="checkmark" weight={600} size={15} class="ck" />{/if}
              </span>
            </div>
          {/each}
        </div>
      {/if}

      {#if members.length}
        <p class="ghead">{t('分工')}</p>
        <div class="ig">
          {#each members as m (m.ref)}
            {@const ms = memberState(m, findRow(view, { ref: m.ref }))}
            {@const res = (m.answer && m.answer.text) || (m.call && m.call.result) || ''}
            <button type="button" class="r" class:ind={(Number(m.depth) || 2) > 2} disabled={!m.agent} onclick={() => openMember(m)}>
              <!-- 状态先画（同主页那一行的状态环），再写中性的字；字不上色 -->
              <Mark agent={m.agent} st={ms.st} size={26} {dark} />
              <span class="r-main">
                <span class="r-tx"><span class="gp-one">{m.title || m.name || agentName(m.agent)}</span>
                  {#if res}<span class="r-sub gp-two">{res}</span>{/if}</span>
                {#if ms.word}<span class="r-d">{ms.word}</span>{/if}
              </span>
            </button>
          {/each}
        </div>
      {/if}

      <div class="ig">
        {#if ctl}
          <button type="button" class="r" disabled={!!busy || ctl.busy} aria-busy={ctl.busy ? 'true' : undefined} onclick={ctl.run}>
            <span class="r-main center"><span class="r-tx">{ctl.act === 'resume' ? t('继续全组') : t('暂停全组')}</span></span>
          </button>
        {/if}
        <button type="button" class="r" disabled={!!busy} onclick={archive}>
          <span class="r-main center"><span class="r-tx red">{t('归档')}</span></span>
        </button>
      </div>
      {@render errAt('archive')}
    {/if}
  </Sheet>
</div>

<style>
  @import '../settings/ios/kit.css';
  .gp-wrap { display: contents; }
  .gp-wrap.leave :global(.sh) { transform: translateY(calc(100% + 24px)) !important; transition: transform 260ms cubic-bezier(.3, 0, .8, .15) !important; }
  .gp-wrap.leave :global(.sh-dim) { opacity: 0; }
  .gp-wrap.leave :global(.sh-root) { pointer-events: none; }
  .ghead { padding-top: 2px; }
  .gp-goal { margin-bottom: 26px; }
  .gp-goal:has(+ .gfoot) { margin-bottom: 0; }
  .gp-goal :global(textarea) { min-height: 92px; }
  .gm { flex: none; width: 22px; height: 22px; display: flex; align-items: center; justify-content: center; }
  .gm img { width: 18px; height: 18px; object-fit: contain; }
  .gp-one { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .gp-two { display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .gp-wrapx { white-space: pre-wrap; overflow-wrap: anywhere; }
  .gp-done .r-tx { color: var(--i-label2); }
  .gp-empty { margin: 8px 16px 0; font-size: 14px; line-height: 20px; color: var(--i-label2); }
  .gp-plan { padding: 12px 16px; }
  .gp-md { font-size: 15px; line-height: 22px; overflow-wrap: anywhere; user-select: text; -webkit-user-select: text; }
  .gp-pre { white-space: pre-wrap; }
  .gp-md :global(p), .gp-md :global(ul), .gp-md :global(ol) { margin: 0 0 8px; }
  .gp-md :global(:last-child) { margin-bottom: 0; }
  .gp-md :global(ul), .gp-md :global(ol) { padding-left: 20px; }
  .gp-md :global(h1), .gp-md :global(h2), .gp-md :global(h3), .gp-md :global(h4) { margin: 10px 0 6px; font-size: 15px; line-height: 22px; font-weight: 600; }
  .gp-md :global(code) { font-family: var(--i-mono); font-size: 13px; }
  .gp-md :global(pre) { margin: 0 0 8px; padding: 8px 10px; border-radius: 10px; background: var(--i-fill4); overflow-x: auto; }
  .gp-md :global(a) { color: inherit; }
  .gp-md :global(a:not([href])) { text-decoration: none; cursor: inherit; }
  .gp-load { display: flex; justify-content: center; padding: 28px 0; }
  .gp-spin { width: 18px; height: 18px; border-radius: 50%; box-sizing: border-box;
    border: 1.8px solid var(--i-fill2); border-top-color: var(--i-label2); animation: gp-rot .8s linear infinite; }
  @keyframes gp-rot { to { transform: rotate(360deg); } }
</style>
