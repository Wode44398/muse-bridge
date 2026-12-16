<script>
  // 全局「连接器请求」批准卡片：bridge 连接器（claude.ai、Claude App 等远程 MCP 客户端）发来的待办——
  // 连接请求（login，输 6 位数字确认）与会改东西的工具调用（tool）。数据面 lib/connector.svelte.js，后端 /api/connector/pending。
  //
  // 一次显示最早的一条，多条时标「1 / 3」；桌面宽度居中弹层，窄屏（< 700，同 DialogHost）从底部弹出。
  // 不能把人困住：右上角「收起」、Esc、系统返回、点遮罩都只是收成一颗小胶囊（点它再展开），绝不当成拒绝；
  // 有新的请求进来会自己再展开。卡片是自己冒出来的，刚出现（或换到下一条）的一小段时间里的点击一律不算，
  // 免得用户正点着底下的界面、一下点在「允许」上。
  // 配色是中性的「墨与象牙」（四个分页共用，不带任何一家的品牌色），层级 3400：压过设置、模型中心、DSelect，低于系统对话框 3500 与横幅 4100。
  import { untrack } from 'svelte';
  import { fade } from 'svelte/transition';
  import { me, pluginOn } from '../../lib/state.svelte.js';
  import { pending, watchPending, decidePending, dropPending, loadPending, serverNow } from '../../lib/connector.svelte.js';
  import { pushBackLayer } from '../../lib/nav.js';
  import { pushNativeOverlay } from '../../lib/nativeDesktop.js';
  import { showToast } from '../../lib/toast.svelte.js';
  import { t, tr } from '../../lib/i18n.js';
  import Ring from './Ring.svelte';
  import LoginBody from './LoginBody.svelte';
  import ToolBody from './ToolBody.svelte';

  const ARM_MS = 450;

  // 登录了、连接器插件开着才拉；换了身份（退出再登录别的账号）要重拉，所以按身份重挂
  const who = $derived((me.kind === 'admin' || me.kind === 'user') && pluginOn('connector') ? me.kind + ':' + (me.user || '') : '');
  $effect(() => { if (who) return untrack(() => watchPending()); });

  // 服务器口径的时钟：有待办时每秒走一格（圆环、过期判定都用它）
  let now = $state(serverNow());
  $effect(() => {
    if (!pending.list.length) return;
    now = serverNow();
    const timer = setInterval(() => { now = serverNow(); }, 1000);
    return () => clearInterval(timer);
  });
  const live = $derived(pending.list.filter((x) => !x.expiresAt || x.expiresAt > now));
  // 过期的先在本地摘掉，再找服务端核对一遍（时钟差由数据层按服务端的回复校正）
  // （判定用此刻的 serverNow：重拉回来、刚校正过时钟差的那一条不能拿上一秒的 now 再判一次，否则会来回摘、拉）
  $effect(() => {
    void now;
    const n = serverNow();
    const dead = pending.list.filter((x) => x.expiresAt && x.expiresAt <= n);
    if (!dead.length) return;
    untrack(() => { for (const x of dead) dropPending(x.id); loadPending(); });
  });
  const head = $derived(live[0] || null);

  // 收起：记下收起那一刻在场的几条；只要出现一条不在其中的新请求就自己展开
  let hidden = $state([]);
  const expanded = $derived(live.some((x) => !hidden.includes(x.id)));
  $effect(() => { if (!live.length && hidden.length) untrack(() => { hidden = []; }); });
  function collapse() { hidden = live.map((x) => x.id); }
  // 指针点的收起（遮罩、收起钮）同样过防误触的时间窗；Esc 与系统返回是有意的，不拦
  function collapseTap() { if (armed()) collapse(); }
  function expand() { hidden = []; }

  // 防误触：展开、换到下一条时重新起算
  let shownAt = 0;
  $effect.pre(() => {
    void head?.id; void expanded;
    shownAt = performance.now();
  });
  const armed = () => performance.now() - shownAt >= ARM_MS;

  $effect(() => { if (expanded) return pushBackLayer(collapse); });
  $effect(() => { if (expanded) return pushNativeOverlay(); });

  // 工具请求不自动聚焦任何按钮（回车不能变成「允许」）：焦点落在卡片本身，挡住底下输入框继续收字
  let cardEl = $state();
  $effect(() => {
    if (!expanded || !cardEl || head?.kind !== 'tool') return;
    void head.id;
    untrack(() => { try { cardEl.focus({ preventScroll: true }); } catch {} });
  });

  function onKey(e) {
    if (!expanded || e.key !== 'Escape' || e.defaultPrevented) return;
    e.preventDefault(); e.stopPropagation();
    collapse();
  }

  // 给两种卡身用：返回要就地显示的错误（原文，显示处再 tr）；这条已经不在了（过期、处理过、数字错太多次作废）就弹一句提示
  async function decide(item, allow, opts) {
    if (!armed()) return '';
    const r = await decidePending(item.id, allow, opts);
    if (r.ok) return '';
    if (r.gone) { if (r.error) showToast(tr(r.error), 'err'); return ''; }
    return r.error || t('操作失败');
  }

  const uid = $props.id();
  const pillLabel = $derived(head?.kind === 'login' ? t('连接请求') : t('待批准'));
</script>

<svelte:window onkeydowncapture={onKey} />

{#if head && expanded}
  <div class="ca ca-root" role="presentation" transition:fade={{ duration: 160 }}>
    <!-- 点遮罩只收起，不拒绝；键盘的 Esc 在 window 上接 -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="ca-scrim" onclick={collapseTap}></div>
    <div class="ca-card" role="alertdialog" aria-modal="true" aria-labelledby="{uid}-t" tabindex="-1" bind:this={cardEl}>
      <header class="ca-hd">
        <span class="ca-eyebrow">
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M6.2 9.8 9.8 6.2M7 4.6l1.2-1.2a2.6 2.6 0 0 1 3.7 3.7L10.7 8.3M9 11.4l-1.2 1.2a2.6 2.6 0 0 1-3.7-3.7l1.2-1.2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" /></svg>
          {t('Bridge 连接器')}
        </span>
        {#if live.length > 1}<span class="ca-count" aria-label={t('第 {i} 条，共 {n} 条', { i: 1, n: live.length })}>1 / {live.length}</span>{/if}
        <span class="ca-sp"></span>
        <Ring start={head.createdAt} end={head.expiresAt} {now} />
        <button type="button" class="ca-min" title={t('收起')} aria-label={t('收起')} onclick={collapseTap}>
          <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
      </header>
      <div class="ca-body">
        {#key head.id}
          {#if head.kind === 'login'}
            <LoginBody item={head} busy={pending.busy === head.id} titleId="{uid}-t" onDecide={(allow, opts) => decide(head, allow, opts)} />
          {:else}
            <ToolBody item={head} busy={pending.busy === head.id} titleId="{uid}-t" onDecide={(allow, opts) => decide(head, allow, opts)} />
          {/if}
        {/key}
      </div>
    </div>
  </div>
{:else if head}
  <button type="button" class="ca ca-pill" data-native-float onclick={expand} transition:fade={{ duration: 160 }}
    aria-label={live.length > 1 ? t('{label}，共 {n} 条，点按展开', { label: pillLabel, n: live.length }) : t('{label}，点按展开', { label: pillLabel })}>
    <Ring start={head.createdAt} end={head.expiresAt} {now} size={16} />
    <span>{pillLabel}</span>
    {#if live.length > 1}<span class="ca-pill-n">{live.length}</span>{/if}
  </button>
{/if}

<style>
  /* 「墨与象牙」令牌：自带一套（挂在 App 根上，不在任何设置外壳里）。暗色是默认，亮色看 <html data-theme> */
  .ca {
    --ca-surface: #1a1917; --ca-raised: #22211e; --ca-text: #f1ece2;
    --ca-text2: rgba(241, 236, 226, .74); --ca-muted: rgba(241, 236, 226, .5);
    --ca-line: rgba(241, 236, 226, .1); --ca-hair: rgba(241, 236, 226, .065);
    --ca-field: rgba(241, 236, 226, .06); --ca-seg: rgba(241, 236, 226, .08); --ca-hover: rgba(241, 236, 226, .12);
    --ca-primary: #ebe5d8; --ca-primary-ink: #151412;
    --ca-ok: #85b78f; --ca-warn: #d9a441; --ca-red: #e2725f;
    --ca-shadow: 0 24px 70px rgba(0, 0, 0, .45), 0 2px 8px rgba(0, 0, 0, .25);
    --ca-mono: ui-monospace, "Cascadia Code", SFMono-Regular, Menlo, Consolas, "PingFang SC", "Microsoft YaHei UI", monospace;
    font-family: var(--sans, system-ui, sans-serif); color: var(--ca-text);
    -webkit-tap-highlight-color: transparent;
  }
  :global(html[data-theme="light"]) .ca {
    --ca-surface: #fcfbf8; --ca-raised: #ffffff; --ca-text: #1d1b18;
    --ca-text2: rgba(29, 27, 24, .72); --ca-muted: rgba(29, 27, 24, .5);
    --ca-line: rgba(29, 27, 24, .1); --ca-hair: rgba(29, 27, 24, .075);
    --ca-field: rgba(29, 27, 24, .045); --ca-seg: rgba(29, 27, 24, .06); --ca-hover: rgba(29, 27, 24, .1);
    --ca-primary: #1d1b18; --ca-primary-ink: #f6f3ec;
    --ca-ok: #4f8a5b; --ca-warn: #b0741c; --ca-red: #c4473b;
    --ca-shadow: 0 24px 70px rgba(24, 21, 17, .2), 0 2px 8px rgba(24, 21, 17, .08);
  }

  .ca-root {
    position: fixed; inset: 0; z-index: 3400;
    display: grid; grid-template: minmax(0, 1fr) / minmax(0, 1fr); place-items: center;
    padding: calc(var(--sat, 0px) + 24px) 24px calc(var(--sab, 0px) + 24px);
  }
  .ca-scrim { position: absolute; inset: 0; background: rgba(0, 0, 0, .42); touch-action: none; }

  .ca-card {
    position: relative; grid-area: 1 / 1;
    width: min(440px, 100%); max-height: min(86vh, 100%); box-sizing: border-box;
    display: flex; flex-direction: column; outline: none;
    background: var(--ca-surface); border: 1px solid var(--ca-line); border-radius: 18px;
    box-shadow: var(--ca-shadow);
    animation: ca-in 260ms cubic-bezier(.2, .9, .3, 1) both;
  }
  @keyframes ca-in { from { opacity: 0; transform: translateY(10px) scale(.985); } }

  .ca-hd {
    flex: none; display: flex; align-items: center; gap: 8px;
    padding: 14px 14px 0 20px;
  }
  .ca-eyebrow { display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; line-height: 18px; font-weight: 500; color: var(--ca-muted); }
  .ca-count {
    padding: 0 7px; border-radius: 999px; font-size: 11.5px; line-height: 18px; font-weight: 500; font-variant-numeric: tabular-nums;
    color: var(--ca-text2); background: var(--ca-seg);
  }
  .ca-sp { flex: 1; }
  .ca-min {
    width: 28px; height: 28px; border: 0; border-radius: 8px; padding: 0; cursor: pointer;
    display: inline-flex; align-items: center; justify-content: center;
    background: transparent; color: var(--ca-muted);
    transition: background-color .15s ease, color .15s ease;
  }
  .ca-min:hover { background: var(--ca-seg); color: var(--ca-text); }
  .ca-min:focus-visible { outline: 2px solid color-mix(in srgb, var(--ca-text) 55%, transparent); outline-offset: 1px; }

  .ca-body {
    min-height: 0; overflow-y: auto; overscroll-behavior: contain;
    padding: 10px 20px 20px;
    display: flex; flex-direction: column;
  }

  /* —— 两种卡身共用的排版（LoginBody / ToolBody 的元素，作用域外，挂 :global）—— */
  .ca-body :global(.ca-title) { margin: 0 0 12px; font-size: 18px; line-height: 25px; font-weight: 600; letter-spacing: -.1px; text-wrap: balance; overflow-wrap: anywhere; }
  .ca-body :global(.ca-who) { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
  .ca-body :global(.ca-name) { min-width: 0; font-size: 16px; line-height: 22px; font-weight: 600; overflow-wrap: anywhere; user-select: text; }
  .ca-body :global(.ca-badge) {
    display: inline-flex; align-items: center; gap: 4px; padding: 1px 8px 1px 6px; border-radius: 999px;
    font-size: 12px; line-height: 18px; font-weight: 500; color: var(--ca-text2); box-shadow: inset 0 0 0 1px var(--ca-line);
  }
  .ca-body :global(.ca-badge svg) { color: var(--ca-muted); }
  .ca-body :global(.ca-badge.ok svg) { color: var(--ca-ok); }
  .ca-body :global(.ca-note) { margin: 6px 0 0; font-size: 13px; line-height: 19px; color: var(--ca-text2); }
  .ca-body :global(.ca-note.warn) { color: var(--ca-warn); }
  .ca-body :global(.ca-line) { margin: 10px 0 0; font-size: 13.5px; line-height: 20px; color: var(--ca-text2); overflow-wrap: anywhere; }
  .ca-body :global(.ca-mono) { font-family: var(--ca-mono); font-size: 13px; color: var(--ca-text); user-select: text; }

  .ca-body :global(.ca-perms) { margin: 16px 0 0; border-radius: 12px; background: var(--ca-field); box-shadow: inset 0 0 0 1px var(--ca-hair); }
  .ca-body :global(.ca-perm) { position: relative; display: flex; align-items: center; gap: 12px; padding: 10px 12px 10px 14px; }
  .ca-body :global(.ca-perm + .ca-perm)::before { content: ''; position: absolute; top: 0; left: 14px; right: 0; height: 1px; background: var(--ca-line); }
  .ca-body :global(.ca-perm-tx) { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .ca-body :global(.ca-perm-t) { font-size: 14px; line-height: 20px; font-weight: 500; }
  .ca-body :global(.ca-perm-d) { font-size: 12.5px; line-height: 18px; color: var(--ca-muted); }
  .ca-body :global(.ca-perm-ck) { flex: none; color: var(--ca-text2); }
  .ca-body :global(.ca-sw) {
    position: relative; flex: none; width: 38px; height: 22px; padding: 0; border: 0; border-radius: 999px; cursor: pointer;
    background: var(--ca-hover); transition: background-color .2s ease;
  }
  .ca-body :global(.ca-sw span) {
    position: absolute; top: 2px; left: 2px; width: 18px; height: 18px; border-radius: 50%;
    background: #fff; box-shadow: 0 1px 2.5px rgba(0, 0, 0, .3);
    transition: transform .22s cubic-bezier(.3, 1.3, .5, 1);
  }
  .ca-body :global(.ca-sw.on) { background: var(--ca-primary); }
  .ca-body :global(.ca-sw.on span) { transform: translateX(16px); background: var(--ca-primary-ink); }
  .ca-body :global(.ca-sw:focus-visible) { outline: 2px solid color-mix(in srgb, var(--ca-text) 55%, transparent); outline-offset: 2px; }

  .ca-body :global(.ca-code-l) { display: block; margin: 18px 0 8px; font-size: 13px; line-height: 18px; color: var(--ca-text2); }
  .ca-body :global(.ca-err) { margin: 8px 0 0; font-size: 13px; line-height: 19px; color: var(--ca-red); overflow-wrap: anywhere; }

  .ca-body :global(.ca-what) { margin: 0; display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 8px; font-size: 15px; line-height: 22px; font-weight: 500; }
  .ca-body :global(.ca-tool) { font-family: var(--ca-mono); font-size: 12px; font-weight: 400; color: var(--ca-muted); }
  .ca-body :global(.ca-sum), .ca-body :global(.ca-detail) {
    margin: 10px 0 0; padding: 10px 12px; border-radius: 10px;
    font-family: var(--ca-mono); font-size: 13px; line-height: 19px; color: var(--ca-text);
    background: var(--ca-field); box-shadow: inset 0 0 0 1px var(--ca-hair);
    white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; -webkit-user-select: text;
  }
  .ca-body :global(.ca-sum) { max-height: 140px; overflow-y: auto; }
  .ca-body :global(.ca-detail) { max-height: 240px; overflow: auto; font-size: 12.5px; line-height: 18px; color: var(--ca-text2); }
  .ca-body :global(.ca-more) {
    align-self: flex-start; display: inline-flex; align-items: center; gap: 6px; margin: 8px 0 0; padding: 4px 2px;
    border: 0; background: none; cursor: pointer; font: inherit; font-size: 13px; color: var(--ca-text2);
  }
  .ca-body :global(.ca-more:hover) { color: var(--ca-text); }
  .ca-body :global(.ca-more svg) { transition: transform .2s ease; }
  .ca-body :global(.ca-more svg.up) { transform: rotate(180deg); }

  .ca-body :global(.ca-acts) { display: flex; justify-content: flex-end; gap: 8px; margin-top: 20px; }
  .ca-body :global(.ca-btn) {
    min-width: 76px; height: 36px; padding: 0 16px; border: 0; border-radius: 10px; cursor: pointer;
    font: inherit; font-size: 14px; line-height: 20px; font-weight: 500; white-space: nowrap;
    color: var(--ca-text); background: var(--ca-seg);
    transition: background-color .15s ease, opacity .15s ease, transform .12s ease;
  }
  .ca-body :global(.ca-btn:hover:not(:disabled)) { background: var(--ca-hover); }
  .ca-body :global(.ca-btn:active:not(:disabled)) { transform: scale(.98); }
  .ca-body :global(.ca-btn.primary) { color: var(--ca-primary-ink); background: var(--ca-primary); }
  .ca-body :global(.ca-btn.primary:hover:not(:disabled)) { background: var(--ca-primary); opacity: .9; }
  .ca-body :global(.ca-btn:disabled) { opacity: .4; cursor: default; }
  .ca-body :global(.ca-btn:focus-visible) { outline: 2px solid color-mix(in srgb, var(--ca-text) 55%, transparent); outline-offset: 2px; }
  /* 三颗按钮在桌面宽度也排不下时（英文更长）换行，主按钮留在最右 */
  .ca-body :global(.ca-acts.three) { flex-wrap: wrap; }

  /* —— 收起后的小胶囊：桌面在右下角，窄屏在顶部居中 —— */
  .ca-pill {
    position: fixed; z-index: 3400; right: 18px; bottom: calc(var(--sab, 0px) + 18px);
    display: inline-flex; align-items: center; gap: 8px; height: 36px; padding: 0 14px 0 10px;
    border: 0; border-radius: 999px; cursor: pointer; font-size: 13.5px; font-weight: 500;
    background: var(--ca-surface); box-shadow: var(--ca-shadow), inset 0 0 0 1px var(--ca-line);
    animation: ca-pill-in 240ms cubic-bezier(.2, .9, .3, 1) both;
  }
  .ca-pill:hover { background: var(--ca-raised); }
  .ca-pill:focus-visible { outline: 2px solid color-mix(in srgb, var(--ca-text) 55%, transparent); outline-offset: 2px; }
  .ca-pill-n {
    min-width: 18px; padding: 0 5px; border-radius: 999px; box-sizing: border-box; text-align: center;
    font-size: 11.5px; line-height: 18px; font-variant-numeric: tabular-nums;
    color: var(--ca-primary-ink); background: var(--ca-primary);
  }
  @keyframes ca-pill-in { from { opacity: 0; transform: translateY(6px) scale(.96); } }

  /* —— 窄屏：底部弹出的整宽卡，按钮加高到可点区 44 —— */
  @media (max-width: 699px) {
    .ca-root { place-items: end stretch; padding: calc(var(--sat, 0px) + 24px) 0 0; }
    .ca-card {
      width: 100%; max-height: 100%; border-radius: 22px 22px 0 0; border-width: 1px 0 0;
      padding-bottom: var(--sab, 0px);
      animation: ca-up 320ms cubic-bezier(.2, .9, .3, 1) both;
    }
    @keyframes ca-up { from { transform: translateY(100%); } }
    .ca-hd { padding: 14px 12px 0 18px; }
    .ca-body { padding: 10px 18px 18px; }
    .ca-body :global(.ca-acts) { flex-direction: row; }
    .ca-body :global(.ca-btn) { flex: 1 1 0; min-width: 0; height: 46px; border-radius: 12px; font-size: 15px; }
    .ca-body :global(.ca-acts.three) { flex-direction: column-reverse; }
    .ca-body :global(.ca-acts.three .ca-btn) { flex: none; }
    .ca-pill { right: auto; left: 50%; bottom: auto; top: calc(var(--sat, 0px) + 8px); transform: translateX(-50%); animation: none; }
  }

  @media (prefers-reduced-motion: reduce) {
    .ca-card, .ca-pill { animation: none; }
  }
</style>
