<script>
  // 「＋ 新建目标」表单（方案 4.d；样子照已拍板的样稿 collab-home-demo 的 Sheet 那一段）：
  //   ios27 Sheet（标题「新建目标」、✕ 取消、✓ 开始）里一个多行文本框，下面「规划者」三段（Claude / Codex / Antigravity，
  //   按总览给这个身份开着的、这个空间放行的取；只剩一家时不出这一段）。
  //   协作空间不止一个时多一行「协作空间」，推入一页换成别的（默认是点「＋」的那个；被通览收起来的空着的空间也在这里够得着）。
  // 提交：POST /api/collab/group { path, goal, agent }，服务端要等规划者会话开出来（最长 90 秒）。等的时候 ✓ 置灰、文本框只读、
  //   换空间 / 换规划者都不接，下面一行转圈加秒数；成功后表单收下去（同 Sheet 自己的离场），规划者那一行随推送长出来；
  //   失败表单不关，原因写在文本框下面（中性的话，见 sheetsCore.createErrorText）。
  //   等的途中用户自己关了表单：请求照常走完；成了不用再说，没成用提示条说一句（表单已经不在了）。
  // 入参：ws = 点「＋」的那个工作空间键；dark = 主页此刻画的明暗（CollabHome 传 renderedSlot 换算的那个）；
  //   onclose() 表单该卸下了（父级把挂载条件清掉）；oncreated({ ws, group, planner }) 建成了（父级可借此把那个空间展开）。
  // 系统返回：在「协作空间」那一页时退回上一页，否则收起表单（pushBackLayer，同主页「更多」）。
  import { setContext, untrack } from 'svelte';
  import Sheet from '../ios27/Sheet.svelte';
  import TextField from '../ios27/TextField.svelte';
  import Segmented from '../ios27/Segmented.svelte';
  import Sym from '../ios27/Sym.svelte';
  import '../ios27/ink.css';
  import { hub } from '../../lib/collab/hub.svelte.js';
  import { createGroup } from '../../lib/collab/api.js';
  import { pushBackLayer } from '../../lib/nav.js';
  import { ui } from '../../lib/state.svelte.js';
  import { showToast } from '../../lib/toast.svelte.js';
  import { calm } from './calm.js';
  import { t } from '../../lib/i18n.js';
  import {
    GOAL_MAX, goalProblem, SUBMIT_DEADLINE_MS, collabSpaces, plannerChoices, defaultPlanner, goalForm, goalStep, canSubmit, beginSubmit, withDeadline, goalRequest, createErrorText,
  } from './sheetsCore.js';

  let { ws = '', dark = false, autofocus = true, onclose, oncreated = null } = $props();
  setContext('ios27', { get dark() { return dark; }, ink: true });

  const spaces = $derived(collabSpaces(hub.workspaces));
  let f = $state(untrack(() => {
    const list = collabSpaces(hub.workspaces);
    const sp = list.find((w) => w.key === ws) || list[0] || null;
    return goalForm({ ws: sp ? sp.key : ws, planner: defaultPlanner(plannerChoices(hub.agents, sp)) });
  }));
  let text = $state('');
  let page = $state('main');        // 'main' | 'space'
  let leaving = $state(false);
  let elapsed = $state(0);
  let detached = false;             // 等的途中表单被关掉了
  let inflight = false;             // 请求在路上（同步置位：同一帧里连点两下也只发一次）

  const space = $derived(spaces.find((w) => w.key === f.ws) || null);
  const choices = $derived(plannerChoices(hub.agents, space));
  // 实际生效的规划者：选过的还在选项里就用它，否则落回 Claude / 第一家（总览晚到、换了空间都可能让选项变）
  const planner = $derived(defaultPlanner(choices, f.planner));
  const busy = $derived(f.phase === 'submitting');
  const ready = $derived(!!space && canSubmit({ ...f, goal: text, planner }));

  // 等的时候每秒走一格（写在定时器里，$effect 只起 / 撤）
  $effect(() => {
    if (!busy) return;
    const t0 = Date.now();
    untrack(() => { elapsed = 0; });
    const cap = Math.round(SUBMIT_DEADLINE_MS / 1000);
    const id = setInterval(() => { elapsed = Math.min(cap, Math.floor((Date.now() - t0) / 1000)); }, 1000);
    return () => clearInterval(id);
  });

  // 系统返回：只在主页看得见时挂这一层（表单开着时从通知横幅进了别的分页，第一下返回不能被看不见的表单吃掉）
  const shown = $derived(ui.screen === 'home' && !ui.settingsOpen);
  $effect(() => {
    if (!shown) return;
    return pushBackLayer(() => { if (page !== 'main') page = 'main'; else leave(); });
  });

  function leave() {
    if (leaving) return;
    if (busy) detached = true;
    leaving = true;
    setTimeout(() => onclose?.(), calm() ? 0 : 250);   // 系统减少动态效果、或用户关了转场：直接收
  }
  // Sheet 自己的关（✕、点压暗处、往下拖）：它已经演完离场了，这里只记下「是不是在等的途中关的」
  function closed() {
    if (busy) detached = true;
    onclose?.();
  }

  // 提交：服务端要等规划者会话开出来（最长 90 秒），前端到 SUBMIT_DEADLINE_MS 自己收场、按「结果未确认」说明。
  // 收场后原请求照常在后台走完：成了的话规划者那一行随推送出现；同一个目标再点一次，服务端等同一个结果或回 409「正在创建」。
  async function submit() {
    if (busy || inflight) return;
    const sp = space;
    if (!sp || page !== 'main') return;
    const next = beginSubmit(f, { goal: text, planner });
    if (!next) return;
    inflight = true;
    f = next;
    const body = goalRequest(f, sp);
    const t0 = Date.now();
    try {
      const r = await withDeadline(createGroup(body)).promise;
      f = goalStep(f, { type: 'done' });
      try { oncreated?.({ ws: sp.key, group: (r && r.group) || null, planner: (r && r.planner) || null }); } catch {}
      if (!detached) leave();
    } catch (e) {
      const msg = createErrorText(e, body.agent, { waitedMs: Date.now() - t0 });
      f = goalStep(f, { type: 'fail', error: msg });
      if (detached) showToast(msg, 'err');
    } finally {
      inflight = false;
    }
  }

  function pickSpace(w) {
    if (busy) return;
    f = goalStep(f, { type: 'space', ws: w.key, planner: defaultPlanner(plannerChoices(hub.agents, w), planner) });
    page = 'main';
  }
</script>

<div class="ios i27ink gs-wrap" class:dark class:leave={leaving}>
  <Sheet title={page === 'space' ? t('协作空间') : t('新建目标')} closeLabel={t('取消')} backLabel={t('返回')} confirmLabel={t('开始')}
    confirmDisabled={!ready || busy} onclose={closed}
    onback={page === 'space' ? () => (page = 'main') : null}
    onconfirm={page === 'main' ? submit : null}>
    {#if page === 'main'}
      <div class="gs">
        <TextField bind:value={text} multiline rows={3} readonly={busy} {autofocus}
          placeholder={t('在「{name}」中要达成的目标', { name: space?.name || '' })} aria-label={t('目标')}
          oninput={() => { if (f.error) f = goalStep(f, { type: 'input', value: text }); }} />
        {#if busy}
          <!-- 读屏只播一次「启动中」；秒数每秒在变，不进播报区 -->
          <div class="gs-wait">
            <span class="gs-spin" aria-hidden="true"></span>
            <span class="gs-wait-tx" role="status">{t('正在启动规划者会话…')}</span>
            <span class="gs-wait-n" aria-hidden="true">{t('{n} 秒', { n: elapsed })}</span>
          </div>
        {:else if goalProblem(text) === 'long'}
          <p class="gs-err" role="alert">{t('目标需为 1–{n} 字', { n: GOAL_MAX })}</p>
        {:else if f.error}
          <p class="gs-err" role="alert">{f.error}</p>
        {/if}
        {#if spaces.length > 1}
          <div class="ig gs-ig">
            <button type="button" class="r" disabled={busy} onclick={() => (page = 'space')}>
              <span class="r-main">
                <span class="r-tx">{t('协作空间')}</span>
                <span class="r-d">{space?.name || ''}</span>
                <Sym name="chevron.right" weight={600} size={13} class="chev" />
              </span>
            </button>
          </div>
        {/if}
        {#if space && !choices.length}
          <!-- 没有可选的规划者（如这个空间只放行了 dimensio）：「开始」灰着，说明出口在哪 -->
          <p class="gs-note">{t('此协作空间暂无可担任规划者的 agent。请在「设置 › 协作」中调整参与的 agent。')}</p>
        {:else if choices.length > 1}
          <div class="gs-l" id="gs-pl">{t('规划者')}</div>
          <Segmented options={choices} value={planner} disabled={busy} size="small" label={t('规划者')}
            onchange={(v) => (f = goalStep(f, { type: 'planner', value: v }))} />
        {/if}
      </div>
    {:else}
      <div class="ig gs-ig" role="radiogroup" aria-label={t('协作空间')}>
        {#each spaces as w (w.key)}
          <button type="button" class="r" role="radio" aria-checked={w.key === f.ws} onclick={() => pickSpace(w)}>
            <span class="r-main">
              <span class="r-tx">{w.name}<span class="r-sub gs-path">{w.path}</span></span>
              {#if w.key === f.ws}<Sym name="checkmark" weight={600} size={15} class="ck" />{/if}
            </span>
          </button>
        {/each}
      </div>
    {/if}
  </Sheet>
</div>

<style>
  @import '../settings/ios/kit.css';
  .gs-wrap { display: contents; }
  /* 建成后收下去：同 Sheet 自己的离场（样稿 .gs-wrap.leave）；离场途中不挡底下的主页 */
  .gs-wrap.leave :global(.sh) { transform: translateY(calc(100% + 24px)) !important; transition: transform 260ms cubic-bezier(.3, 0, .8, .15) !important; }
  .gs-wrap.leave :global(.sh-dim) { opacity: 0; }
  .gs-wrap.leave :global(.sh-root) { pointer-events: none; }
  .gs { display: flex; flex-direction: column; gap: 10px; padding-bottom: 6px; user-select: text; -webkit-user-select: text; }
  .gs :global(textarea) { min-height: 92px; }
  .gs :global(textarea[readonly]) { color: var(--i-label2); }
  .gs-l { margin: 8px 4px 0; font-size: 13px; line-height: 18px; color: var(--i-label2); }
  .gs-ig { margin: 4px 0 0; }
  .gs-path { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-family: var(--i-mono); font-size: 12px; }
  .gs-note { margin: 2px 4px 0; font-size: 14px; line-height: 20px; color: var(--i-label2); }
  .gs-err { margin: 2px 4px 0; font-size: 14px; line-height: 20px; color: var(--i-red); }
  .gs-wait { display: flex; align-items: center; gap: 8px; margin: 2px 4px 0; font-size: 14px; line-height: 20px; color: var(--i-label2); }
  .gs-wait-tx { flex: 1; min-width: 0; }
  .gs-wait-n { flex: none; font-variant-numeric: tabular-nums; }
  .gs-spin { flex: none; width: 14px; height: 14px; border-radius: 50%; box-sizing: border-box;
    border: 1.8px solid var(--i-fill2); border-top-color: var(--i-label2); animation: gs-rot .8s linear infinite; }
  @keyframes gs-rot { to { transform: rotate(360deg); } }
</style>
