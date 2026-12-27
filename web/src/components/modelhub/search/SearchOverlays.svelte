<script>
  // 搜索资源的浮层容器（挂在 HubOverlays 内部）：
  //   宽屏（>=700px）：使用与 HubOverlays 一致的墨与象牙 22px 居中对话框（Bridge Serif 19px 顶栏）；
  //   窄屏（<700px）：提供完整 ios27 ink 上下文与 --i-* 令牌，直接使用真 ios27/Sheet 液态玻璃表单页。
  import { setContext, untrack } from 'svelte';
  import Sheet from '../../ios27/Sheet.svelte';
  import HsSearchEdit from './HsSearchEdit.svelte';
  import HsSearchAdd from './HsSearchAdd.svelte';
  import HsSearchAgent from './HsSearchAgent.svelte';
  import HsSearchBudget from './HsSearchBudget.svelte';
  import HsSearchSim from './HsSearchSim.svelte';
  import { ui } from '../../../lib/state.svelte.js';
  import { hubUi, closeHubSheet } from '../../../lib/modelHub.svelte.js';
  import { hubSearch } from '../../../lib/modelHubSearch.svelte.js';
  import { pushBackLayer } from '../../../lib/nav.js';
  import { activeRequest } from '../../../lib/dialogState.svelte.js';
  import { layered } from '../../../look/layers.js';
  import { hubConfirm } from '../confirm.svelte.js';
  import { provideHead } from '../head.js';
  import HubBar from '../HubBar.svelte';
  import HubHead from '../HubHead.svelte';
  import { t } from '../../../lib/i18n.js';

  const SEARCH_TYPES = new Set(['search-edit', 'search-add', 'search-agent', 'search-budget', 'search-sim']);
  const dark = $derived(ui.theme !== 'light');
  setContext('ios27', { get dark() { return dark; }, ink: true });

  const sheet = $derived(hubUi.sheet && SEARCH_TYPES.has(hubUi.sheet.type) ? hubUi.sheet : null);

  let narrow = $state(typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 699px)').matches);
  $effect(() => {
    const mq = window.matchMedia?.('(max-width: 699px)');
    if (!mq) return;
    const on = () => { narrow = mq.matches; };
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  });

  // 子表单注册的「确认提交」和「二步返回」回调（供窄屏 Sheet 顶栏 ✓ / ‹ 驱动）
  let submitFn = $state(null);
  let submitBusy = $state(() => false);
  let addHasBack = $state(false);
  let addBackFn = $state(null);
  let addTitle = $state('');

  function bindSubmit(fn, isBusy = () => false) {
    submitFn = fn;
    submitBusy = isBusy;
  }
  // 填过、改过还没保存的，新外壳里退出前问一句，和别的浮层一样
  let isDirty = () => false, asking = false;
  function bindDirty(fn) { isDirty = fn; }
  async function canLeave() {
    if (!hubUi.look || !isDirty()) return true;
    if (asking) return false;
    asking = true;
    try { return await hubConfirm(t('放弃未保存的更改？'), { danger: true, okLabel: t('放弃') }); } finally { asking = false; }
  }
  async function close() { if (await canLeave()) closeHubSheet(); }
  let scrollEl = $state();
  function bindStep(canBack, backFn, titleText) {
    if (hubUi.look && !!canBack !== untrack(() => addHasBack) && scrollEl) scrollEl.scrollTop = y = 0;   // 换了一步，从头看起
    addHasBack = !!canBack;
    addBackFn = backFn || null;
    addTitle = titleText || '';
  }

  // 新外壳、手机：和别的浮层一样是推入的一页，页名在正文里、返回钮浮在左上
  const page = $derived(narrow && hubUi.look);
  let y = $state(0);
  provideHead({ get on() { return page; }, get title() { return title; } });
  /** 退一步：添加的第二步回到选择，其余关掉 */
  async function back() { if (!(await canLeave())) return; if (sheet?.type === 'search-add' && addHasBack && addBackFn) addBackFn(); else closeHubSheet(); }

  let prevSheetKey = '';
  const sheetKey = $derived(sheet ? `${sheet.type}:${sheet.id || sheet.agent || ''}` : '');
  $effect.pre(() => {
    const k = sheetKey;
    if (k === prevSheetKey) return;
    prevSheetKey = k;
    y = 0;
    submitFn = null;
    submitBusy = () => false;
    addHasBack = false;
    addBackFn = null;
    addTitle = '';
    isDirty = () => false;
  });

  const AGENT_TITLE = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', dimensio: 'dimensio' };
  const title = $derived.by(() => {
    if (!sheet) return '';
    if (sheet.type === 'search-edit') {
      const s = hubSearch.sources.find((x) => x.id === sheet.id);
      return s?.name || t('搜索源配置');
    }
    if (sheet.type === 'search-add') return addTitle || t('添加搜索源');
    if (sheet.type === 'search-agent') return t('{name} 搜索接管', { name: AGENT_TITLE[sheet.agent] || sheet.agent });
    if (sheet.type === 'search-budget') return t('单次返回与超时预算');
    if (sheet.type === 'search-sim') return t('搜索与路由测试');
    return '';
  });

  $effect(() => {
    if (!sheet) return;
    return pushBackLayer(back);
  });

  $effect(() => {
    if (!sheet) return;
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || activeRequest() || layered()) return;
      e.preventDefault();
      back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  let downOnScrim = false;
  function scrimDown(e) { downOnScrim = e.target === e.currentTarget; }
  function scrimClick(e) {
    const hit = downOnScrim && e.target === e.currentTarget;
    downOnScrim = false;
    if (hit) close();
  }
</script>

{#snippet inner(isNarrow)}
  {#if sheet?.type === 'search-edit'}
    <HsSearchEdit sourceId={sheet.id} narrow={isNarrow} onClose={closeHubSheet} {bindSubmit} {bindDirty} />
  {:else if sheet?.type === 'search-add'}
    <HsSearchAdd narrow={isNarrow} onClose={closeHubSheet} {bindStep} {bindSubmit} {bindDirty} />
  {:else if sheet?.type === 'search-agent'}
    <HsSearchAgent agent={sheet.agent} narrow={isNarrow} onClose={closeHubSheet} {bindSubmit} {bindDirty} />
  {:else if sheet?.type === 'search-budget'}
    <HsSearchBudget narrow={isNarrow} onClose={closeHubSheet} {bindSubmit} />
  {:else if sheet?.type === 'search-sim'}
    <HsSearchSim narrow={isNarrow} />
  {/if}
{/snippet}

{#if sheet}
  {#if narrow && !hubUi.look}
    <div class="so-ios" class:dark>
      <Sheet
        {title}
        onclose={closeHubSheet}
        onback={sheet.type === 'search-add' && addHasBack ? addBackFn : null}
        onconfirm={submitFn}
        confirmDisabled={submitBusy()}
        closeLabel={t('关闭')}
        backLabel={t('返回')}
        confirmLabel={t('保存')}
      >
        {@render inner(true)}
      </Sheet>
    </div>
  {:else}
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
    <div class="so-ov ov-scrim" class:hbl={hubUi.look} class:look={hubUi.look} class:phone={hubUi.look && narrow} role="presentation" onpointerdown={scrimDown} onclick={scrimClick}>
      <div class="so-panel ov-panel" class:compact={sheet.type === 'search-budget'} role="dialog" aria-modal="true" aria-label={title} style:--lk-m={page ? Math.min(1, y / 40) : null}>
        {#if page}<HubBar {title} {y} onback={back} />{:else}<header class="so-top">
          {#if sheet.type === 'search-add' && addHasBack}
            <button type="button" class="so-hbtn" aria-label={t('返回')} onclick={back}>
              <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12.5 4.5 7 10l5.5 5.5" /></svg>
            </button>
          {/if}
          <h2 class="so-t1">{title}</h2>
          <button type="button" class="so-hbtn" aria-label={t('关闭')} onclick={close}>
            <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M5 5l10 10M15 5 5 15" /></svg>
          </button>
        </header>{/if}
        <div class="so-scroll" data-lk-scroll bind:this={scrollEl} onscroll={(e) => { y = e.currentTarget.scrollTop; }}><HubHead />
          {@render inner(false)}
        </div>
      </div>
    </div>
  {/if}
{/if}

<style>
  /* 窄屏 ios27/Sheet 外壳令牌（完整对齐 settings/ios/kit.css 的墨与象牙 v5） */
  .so-ios {
    --i-bg: #f2f0eb; --i-card: #fcfbf8; --i-label: #1d1b18;
    --i-label2: rgba(29, 27, 24, .56); --i-label3: rgba(29, 27, 24, .3); --i-label4: rgba(29, 27, 24, .13);
    --i-sep: rgba(29, 27, 24, .075);
    --i-fill1: rgba(29, 27, 24, .15); --i-fill2: rgba(29, 27, 24, .1); --i-fill3: rgba(29, 27, 24, .07); --i-fill4: rgba(29, 27, 24, .045);
    --i-press: rgba(29, 27, 24, .055);
    --i-seg-sel: #fff; --i-field: rgba(29, 27, 24, .06);
    --i-accent: #1d1b18; --i-on-accent: #f6f3ec; --i-knob: #fff; --i-knob-on: #fff;
    --i-ok: #4f8a5b; --i-warn: #b0741c; --i-red: #c4473b;
    position: fixed; inset: 0; z-index: 210;
    font-family: var(--font-brand-sans), -apple-system, BlinkMacSystemFont, system-ui, "PingFang SC", "Microsoft YaHei", sans-serif;
  }
  .so-ios.dark {
    --i-bg: #100f0d; --i-card: #1a1917; --i-label: #f1ece2;
    --i-label2: rgba(241, 236, 226, .54); --i-label3: rgba(241, 236, 226, .27); --i-label4: rgba(241, 236, 226, .11);
    --i-sep: rgba(241, 236, 226, .065);
    --i-fill1: rgba(241, 236, 226, .19); --i-fill2: rgba(241, 236, 226, .12); --i-fill3: rgba(241, 236, 226, .08); --i-fill4: rgba(241, 236, 226, .05);
    --i-press: rgba(241, 236, 226, .05);
    --i-seg-sel: rgba(241, 236, 226, .2); --i-field: rgba(241, 236, 226, .07);
    --i-accent: #ebe5d8; --i-on-accent: #151412; --i-knob: #f1ece2; --i-knob-on: #151412;
    --i-ok: #85b78f; --i-warn: #d9a441; --i-red: #e2725f;
  }

  /* 宽屏居中对话框（与 HubOverlays.svelte 同一套墨与象牙令牌和几何） */
  .so-ov {
    --pm-bg: #100f0d; --st-surface: #1a1917; --text: #f1ece2;
    --st-text2: rgba(241, 236, 226, .74); --st-muted: rgba(241, 236, 226, .5);
    --st-line: rgba(241, 236, 226, .1); --st-hair: rgba(241, 236, 226, .065);
    --st-hover: rgba(241, 236, 226, .05); --st-field: rgba(241, 236, 226, .05);
    --st-seg: rgba(241, 236, 226, .07); --st-thumb: rgba(241, 236, 226, .2);
    --st-accent: #ebe5d8; --st-primary: #ebe5d8; --st-primary-ink: #151412; --pm-knob-on: #151412;
    --i-ok: #85b78f; --pm-warn: #d9a441; --pm-red: #e2725f;
    --st-backdrop: rgba(0, 0, 0, .5);
    --st-menu-shadow: 0 24px 70px rgba(0, 0, 0, .45), 0 0 0 1px rgba(241, 236, 226, .08);
    position: fixed; inset: 0; z-index: 210; display: flex; align-items: center; justify-content: center; padding: 24px;
    background: var(--st-backdrop); color: var(--text);
    font-family: var(--font-brand-sans), -apple-system, BlinkMacSystemFont, system-ui, "PingFang SC", "Microsoft YaHei", sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  :global(html[data-theme="light"]) .so-ov {
    --pm-bg: #f2f0eb; --st-surface: #fcfbf8; --text: #1d1b18;
    --st-text2: rgba(29, 27, 24, .72); --st-muted: rgba(29, 27, 24, .5);
    --st-line: rgba(29, 27, 24, .1); --st-hair: rgba(29, 27, 24, .075);
    --st-hover: rgba(29, 27, 24, .04); --st-field: rgba(29, 27, 24, .04);
    --st-seg: rgba(29, 27, 24, .06); --st-thumb: #fff;
    --st-accent: #1d1b18; --st-primary: #1d1b18; --st-primary-ink: #f6f3ec; --pm-knob-on: #fff;
    --i-ok: #4f8a5b; --pm-warn: #b0741c; --pm-red: #c4473b;
    --st-backdrop: rgba(24, 21, 17, .3);
    --st-menu-shadow: 0 24px 70px rgba(24, 21, 17, .2), 0 0 0 1px rgba(29, 27, 24, .07);
  }
  .so-panel { display: flex; flex-direction: column; overflow: hidden; overflow: clip;
    width: min(640px, 100%); max-height: min(760px, 100%);
    background: var(--st-surface); color: var(--text); border-radius: 22px; box-shadow: var(--st-menu-shadow); }
  .so-panel.compact { width: min(500px, 100%); }
  .so-top { flex: none; display: flex; align-items: center; gap: 8px; height: 60px; padding: 0 14px 0 20px;
    border-bottom: 1px solid var(--st-hair); }
  .so-t1 { flex: 1; min-width: 0; margin: 0; font-family: var(--font-brand-serif), Georgia, serif;
    font-size: 19px; font-weight: 500; letter-spacing: -.01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .so-hbtn { width: 34px; height: 34px; flex: none; display: grid; place-items: center; border: 0; border-radius: 9px;
    background: transparent; color: var(--st-text2); cursor: pointer; }
  .so-hbtn svg { width: 18px; height: 18px; }
  @media (hover: hover) { .so-hbtn:hover { background: var(--st-hover); color: var(--text); } }
  .so-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 20px 22px 24px; }
</style>
