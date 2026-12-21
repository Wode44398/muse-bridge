<script>
  // 模型菜单：「Models」小节标题 + 主力四模型（当前项右侧 ✓）+ More models 子列表。
  // 尺寸与进退场是全站菜单那一套（app.css 的 --mm-*、lib/menuMotion.js）。Effort 已拆去 EffortPanel（拉条面板）。
  // 自定义 API 的模型（设置 › Claude › 模型服务，custom:<服务>:<模型>）一律收进 More models、按服务分组（2026-10-21）；
  // 服务关了「显示在模型列表」就不列。当前模型不在主列表里时（自定义 / 官方次要 / 已隐藏的服务），照官方做法
  // 在 Models 下第一行插一个打勾行，切走后就消失。
  import { tick } from 'svelte';
  import { caps, settings } from '../lib/state.svelte.js';
  import { splitClaudeModels, claudeDefaultModel } from '../lib/caps.js';
  import { rememberCurrentPrefs } from '../lib/chat.svelte.js';
  import { pushBackLayer } from '../lib/nav.js';
  import { menuPop, menuNav, backdropOut, MENU_T } from '../lib/menuMotion.js';
  import { reduced } from '../lib/motion.js';
  import { clampX } from '../lib/clampx.js';
  import { t } from '../lib/i18n.js';
  import { cp, ensureCustomModels, isCustomModel, effortsFor, modelSpeeds } from '../lib/claudeProviders.svelte.js';
  import { tiersOf, effectiveTier, TIER_NAME } from '../lib/speedTier.js';
  import SpeedSwitch from './SpeedSwitch.svelte';
  // 受控模式（设置 › Claude › 子 agent 调用策略 的档位自定义，2026-11）：给了 onpick 就只回调、不读写全局 settings，
  // 也不调 rememberCurrentPrefs。下面这些参数都不传时，输入栏里的行为与外观和原来完全一样。
  //   value          当前选中的模型 id（claude-* 或 custom:…）；空 = 哪个都不打勾
  //   onpick(id)     选了一个模型（随后照常 onClose）
  //   showFast       false = 不出底部的「Speed」速度档一行（它改的是当前会话）
  //   includeHidden  连「不显示在模型列表」的服务也列出来（子 agent 照样派得到它们）
  //   filter(m)      只留返回真的模型（m 是 caps 的官方模型或 cp.models 的条目）
  //   anchor         触发按钮的视口矩形（getBoundingClientRect）。给了就改用 fixed 定位贴着它展开——
  //                  调用方把本组件挪到 body 上时用（设置页的面板带 transform / 滚动裁切，absolute 弹层出不来）
  //   speed / onspeed  受控的速度档（定时任务表单：档存在任务里，不是当前会话的）：'standard' | 'fast' | 'ultrafast'。
  //                  给了 onspeed 才生效，不给就和原来一样读写当前会话的 settings.speed
  //   fast / onfast  老写法的受控 Fast 开关（布尔）：照样能用，Fast / Ultrafast 都回 true
  let { onClose, dir = 'up', value = undefined, onpick = null, showFast = true, includeHidden = false, filter = null, anchor = null,
    speed = undefined, onspeed = null, fast = undefined, onfast = null } = $props();
  const controlled = $derived(typeof onpick === 'function');
  // 速度档记的是「想要的档」：受控时是调用方给的，否则是当前会话的 settings.speed
  const speedWant = $derived(typeof onspeed === 'function' ? (speed || 'standard') : typeof onfast === 'function' ? (fast ? 'fast' : 'standard') : settings.speed);

  let view = $state('main');
  let q = $state('');

  // 安卓系统返回：子视图先回上一层，再关闭；卸载自动出栈。
  $effect(() => pushBackLayer(() => {
    if (view.startsWith('prov:')) { view = 'more'; return; }
    if (view !== 'main') { view = 'main'; q = ''; return; }
    onClose?.();
  }));
  // 桌面 Esc（use:menuNav 在 window 捕获阶段接）：子视图里先退回上一层（同上面返回键的规矩），退到主列表再按一次才关
  function onEscape() {
    if (view.startsWith('prov:')) { view = 'more'; return; }
    if (view !== 'main') { view = 'main'; q = ''; return; }
    onClose?.();
  }
  ensureCustomModels();   // 清单平时由总线 hello 带来；没到（老服务端 / 同源跟随页）才补拉一次
  const split = $derived.by(() => {
    const s = splitClaudeModels(caps.data);
    return filter ? { primary: s.primary.filter(filter), rest: s.rest.filter(filter) } : s;
  });
  const curModelId = $derived(controlled ? (value || '') : (settings.model || claudeDefaultModel(caps.data)));
  const kfmt = (n) => (!n ? '' : n >= 1_000_000 ? (n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0).replace(/\.0$/, '') + 'M' : n >= 1000 ? Math.round(n / 1000) + 'K' : String(n));
  // 自定义模型的上下文徽章：内置型号表 / 按名字猜 / 兜底默认的值前面加「≈」（同模型服务编辑器），别让 200K 兜底看着像实测值
  const ctxBadge = (m) => { const k = kfmt(m.contextWindow); return k && ['table', 'public', 'guess', 'inherit', 'default'].includes(m.ctxSource) ? '≈' + k : k; };
  // 本机模型（插件标了 local）：小字后面拼一句此刻的状态——已在显卡上写「已加载」，没加载写「用时加载」（选了以后第一条消息要等它加载）
  const localState = (m) => (!m.local ? '' : m.loaded ? t('已加载') : t('按需加载'));
  const withState = (sub, m) => [sub, localState(m)].filter(Boolean).join(' · ');
  // 自定义模型按服务分组（只列显示在模型列表里的服务）；★ 默认模型排本组第一
  const groups = $derived.by(() => {
    const g = new Map();
    for (const m of cp.models) {
      if (m.hidden && !includeHidden) continue;
      if (filter && !filter(m)) continue;
      // 管理员共享过来的服务（managed）：组名后面标一句，免得成员以为是自己加的
      if (!g.has(m.provider)) g.set(m.provider, { id: m.provider, name: m.managed ? `${m.providerName} · ${t('管理员共享')}` : m.providerName, models: [] });
      g.get(m.provider).models.push(m);
    }
    for (const x of g.values()) x.models.sort((a, b) => (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0));
    return [...g.values()];
  });
  const GROUP_INLINE = 8;   // 一个服务超过这么多模型就收成一行，点进第三层
  const moreCount = $derived(split.rest.length + groups.reduce((n, g) => n + g.models.length, 0));
  const inPrimary = $derived(split.primary.some((m) => m.id === curModelId));
  // 当前模型的显示信息（不在主列表里时插在最前面）
  const curInfo = $derived.by(() => {
    if (inPrimary) return null;
    if (isCustomModel(curModelId)) {
      const m = cp.models.find((x) => x.id === curModelId);
      return m ? { id: m.id, name: m.name, sub: m.hidden ? t('已隐藏') : withState(m.providerName, m), hidden: !!m.hidden } : null;
    }
    const m = split.rest.find((x) => x.id === curModelId);
    return m ? { id: m.id, name: m.name, sub: '' } : null;
  });
  // More models 行的副文字：当前模型在里面 → 它的名字；否则 → 条目数
  const moreSub = $derived(curInfo && !curInfo.hidden ? curInfo.name : moreCount ? String(moreCount) : '');
  // 搜索（条目多时才出现）：同时匹配型号名与服务名
  const searchable = $derived(moreCount > 15);
  const ql = $derived(q.trim().toLowerCase());
  const hit = (m, gname = '') => !ql || (m.name + ' ' + m.id + ' ' + gname).toLowerCase().includes(ql);
  const restShown = $derived(split.rest.filter((m) => hit(m)));
  const groupsShown = $derived(groups.map((g) => ({ ...g, shown: g.models.filter((m) => hit(m, g.name)) })).filter((g) => g.shown.length));
  const subGroup = $derived(view.startsWith('prov:') ? groups.find((g) => 'prov:' + g.id === view) : null);
  // 速度档：菜单底部一行「Speed」+ 一枚拨档（SpeedSwitch）。整行是它的点按范围，所以这一行自己是菜单项。
  // 型号有速度档才出（官方 Opus 按 caps.claude.fast、官方 Anthropic 服务按探测结果：两段；模型中心的官方 OpenAI 按 speeds：两段或三段）。
  // 记住的是「想要的档」，拨档画的是这个型号上实际生效的档；切去档少 / 没有档的型号不清记住的档，只是不显示也不发（服务端同一判定）
  const tiers = $derived(showFast ? tiersOf(modelSpeeds(curModelId, caps.data)) : []);
  const tierNow = $derived(effectiveTier(speedWant, modelSpeeds(curModelId, caps.data)));
  let speedRow = $state(null);

  // 贴着 anchor 的 fixed 定位：下方放得下（或比上方宽裕）就朝下，否则朝上；高度收在可用空间里。
  // 横向先按触发按钮的左边对齐，探出视口由下面的 fit 拉回来。
  const place = $derived.by(() => {
    if (!anchor) return null;
    const vh = window.innerHeight, gap = 6;
    const below = vh - anchor.bottom, above = anchor.top;
    const down = below >= above || below >= 340;
    return { down, x: Math.round(anchor.left), y: Math.round(down ? anchor.bottom + gap : vh - anchor.top + gap), h: Math.max(140, Math.floor((down ? below : above) - gap - 12)) };
  });
  // 横向收边（use:fit）：平时（输入栏）就是 clampX；给了 anchor 时自己量——探出右边就往左收。
  // 换到 More models / 某个服务的子列表后菜单会变宽（本机模型名动辄五六十个字符），量一次不够：
  // 换视图、搜索过滤之后再量一次——两种用法都要（12-05：输入栏里点进 More models，右锚的菜单往左长出屏幕）。
  let refit = null;
  function fit(node) {
    if (!anchor) {
      const h = clampX(node);
      refit = h.update;
      return { destroy() { refit = null; h.destroy(); } };
    }
    const run = () => {
      node.style.left = '';
      const left = node.getBoundingClientRect().left, wide = node.offsetWidth, vw = window.innerWidth, pad = 8;
      const x = Math.max(pad, Math.min(left, vw - pad - wide));
      if (Math.round(x) !== Math.round(left)) node.style.left = Math.round(x) + 'px';
    };
    run();
    refit = run;
    window.addEventListener('resize', run);
    return { destroy() { refit = null; window.removeEventListener('resize', run); } };
  }
  $effect(() => {
    view; ql;
    tick().then(() => { if (refit) refit(); });
  });

  // 改即记（chatPrefs）：没发送就杀后台，选择也不丢。推理强度跟着合法化：新模型的档位表里没有这一档
  //（官方 xhigh 带到只有开 / 关的自定义模型，或反过来）就清掉，回到新模型的默认档。
  // 换了模型：勾在新的一行上画出来，菜单等它画完（约 200ms）再走；点的就是当前模型就直接走。
  let drawing = $state('');   // 勾正在画的那个模型；这段时间里再点别的不认
  let drawT = 0;
  $effect(() => () => clearTimeout(drawT));   // 等勾的时候被 Esc / 返回键先关了：别让迟到的关闭误关下一次打开的菜单
  function pickModel(id) {
    if (drawing) return;
    const same = id === curModelId;
    if (controlled) onpick(id);   // 受控：只回调，档位合法化由调用方做
    else {
      settings.model = id;
      if (settings.effort && !effortsFor(id, caps.data).some((e) => e.id === settings.effort)) { settings.effort = null; settings.effortAt = Date.now(); }
      rememberCurrentPrefs();
    }
    if (same || reduced()) { onClose && onClose(); return; }
    drawing = id;
    drawT = setTimeout(() => onClose && onClose(), MENU_T.checkWait);
  }
  function pickTier(tier) {
    if (typeof onspeed === 'function') { onspeed(tier); return; }
    if (typeof onfast === 'function') { onfast(tier !== 'standard'); return; }
    settings.speed = tier;
    rememberCurrentPrefs();
  }
</script>

{#snippet check(draw = false)}<svg class="mp-check" class:draw viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path pathLength="1" d="M4.5 10.5l3.5 3.5 7.5-8"/></svg>{/snippet}
{#snippet chevR()}<svg class="mp-chev" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7.5 5l5 5-5 5"/></svg>{/snippet}
{#snippet backRow(label, to)}
  <button class="mp-row mp-back" data-mm-stay onclick={() => { view = to; if (to === 'main') q = ''; }}>
    <svg class="mp-chev back" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12.5 5l-5 5 5 5"/></svg>
    <span class="mp-name">{label}</span>
  </button>
{/snippet}
{#snippet modelRow(m, sub)}
  <button class="mp-row" role="menuitemradio" aria-checked={m.id === curModelId} onclick={() => pickModel(m.id)}>
    <span class="mp-name">{m.name}{#if sub}<span class="mp-sub">{sub}</span>{/if}</span>
    {#if m.id === curModelId}{@render check(drawing === m.id)}{/if}
  </button>
{/snippet}

<!-- 给了 anchor（挪到 body 上的那种用法）：遮罩不进 Tab 顺序，键盘走位、打开时的焦点、关后还焦点都由调用方的浮层管
     （dpDom 的 layerFocus），这里只接 Esc；输入栏里方向键归 menuNav，关后焦点回输入框接着打字 -->
<button class="mp-backdrop" data-mm-bd aria-label={t('关闭')} tabindex={anchor ? -1 : undefined} onclick={() => onClose && onClose()} out:backdropOut></button>
<div class="mp mm-stagger" class:down={!place && dir === 'down'} class:fixed={!!place} class:fup={!!place && !place.down} role="menu"
  style:--mp-x={place ? place.x + 'px' : null} style:--mp-y={place ? place.y + 'px' : null} style:--mp-h={place ? place.h + 'px' : null}
  use:fit use:menuNav={{ onClose, onEscape, keys: !anchor, focus: !anchor, restore: anchor ? null : 'composer' }} transition:menuPop>
  {#if view === 'main'}
    <div class="mp-label">Models</div>
    {#if curInfo}
      <button class="mp-row" role="menuitemradio" aria-checked="true" title={curInfo.hidden ? t('此服务已在模型菜单中隐藏') : ''} onclick={() => onClose && onClose()}>
        <span class="mp-name">{curInfo.name}{#if curInfo.sub}<span class="mp-sub">{curInfo.sub}</span>{/if}</span>
        {@render check()}
      </button>
    {/if}
    {#each split.primary as m (m.id)}{@render modelRow(m, '')}{/each}
    {#if moreCount}
      <div class="mp-div"></div>
      <button class="mp-row" data-mm-stay onclick={() => (view = 'more')}>
        <span class="mp-name">More models{#if moreSub}<span class="mp-sub">{moreSub}</span>{/if}</span>
        {@render chevR()}
      </button>
    {/if}
    {#if tiers.length}
      <div class="mp-div"></div>
      <!-- 读屏：两档是一项勾选（Fast 开 / 关），三档是一项带当前档名的菜单项；档名不上界面。名字以行上看得见的「Speed」开头，
           语音控制按可见文字才找得到这一项。data-mm-stay：点了不关菜单 -->
      <button type="button" class="mp-row sp-row" data-mm-stay bind:this={speedRow}
        role={tiers.length === 2 ? 'menuitemcheckbox' : 'menuitem'} aria-checked={tiers.length === 2 ? tierNow !== 'standard' : undefined}
        aria-label={tiers.length === 2 ? 'Speed: Fast' : `Speed: ${TIER_NAME[tierNow]}`}>
        <span class="mp-name">Speed</span>
        <SpeedSwitch {tiers} value={tierNow} onpick={pickTier} host={speedRow} />
      </button>
    {/if}
  {:else if subGroup}
    {@render backRow(subGroup.name, 'more')}
    <div class="mp-div"></div>
    {#each subGroup.models as m (m.id)}{@render modelRow(m, withState(ctxBadge(m), m))}{/each}
  {:else}
    {@render backRow('Models', 'main')}
    {#if searchable}
      <!-- svelte-ignore a11y_autofocus -->
      <input class="mp-search" placeholder={t('搜索模型')} bind:value={q} autofocus={matchMedia('(hover: hover)').matches} />
    {/if}
    <div class="mp-div"></div>
    {#each restShown as m (m.id)}{@render modelRow(m, '')}{/each}
    {#each groupsShown as g, gi (g.id)}
      {#if restShown.length || gi > 0}<div class="mp-div"></div>{/if}
      {#if g.models.length > GROUP_INLINE && !ql}
        <button class="mp-row" data-mm-stay onclick={() => (view = 'prov:' + g.id)}>
          <span class="mp-name">{g.name}<span class="mp-sub">{g.models.length}</span></span>
          {@render chevR()}
        </button>
      {:else}
        <div class="mp-label">{g.name}</div>
        {#each g.shown as m (m.id)}{@render modelRow(m, withState(ctxBadge(m), m))}{/each}
      {/if}
    {/each}
    {#if ql && !restShown.length && !groupsShown.length}<div class="mp-empty">{t('没有匹配的模型')}</div>{/if}
  {/if}
</div>

<style>
  .mp-backdrop { position: fixed; inset: 0; z-index: 60; }
  /* 全站菜单那一套：圆角 12、内边距 5、实底卡片；进退场由 transition:menuPop 管（从按钮那一角长出来） */
  .mp {
    position: absolute; bottom: calc(100% + 8px); right: 0; z-index: 61;
    min-width: 184px; max-width: 88vw; padding: var(--mm-pad);
    background: var(--q-card); border-radius: var(--mm-radius); box-shadow: var(--q-shadow);
    max-height: 60vh; overflow-y: auto;
  }
  .mp.down { bottom: auto; top: calc(100% + 8px); }
  /* 受控模式给了 anchor：fixed 贴着触发按钮（坐标由脚本算好放在变量里——收边时会清掉行内的 left 再量，所以不写行内 left）。
     这种用法挂在调用方浮层层的内层 {#if} 里，Svelte 的本地过渡轮不到它，进场仍用这一小段 CSS */
  .mp.fixed { position: fixed; left: var(--mp-x); right: auto; top: var(--mp-y); bottom: auto; max-height: min(60vh, var(--mp-h)); transform-origin: 0 0;
    animation: mpPop var(--mo-quick) var(--ea-decel); }
  .mp.fixed.fup { top: auto; bottom: var(--mp-y); transform-origin: 0 100%; }
  @keyframes mpPop { from { opacity: 0; transform: scale(.97); } to { opacity: 1; transform: none; } }
  .mp-label { padding: 6px var(--mm-row-px) 4px; font-size: var(--mm-head-fs); color: var(--muted); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .mp-row { width: 100%; min-height: var(--mm-row-h); display: flex; align-items: center; gap: var(--mm-gap); padding: 0 var(--mm-row-px);
    border-radius: var(--mm-row-r); text-align: left; transition: background-color 60ms ease; }
  .mp-row:active { background: var(--hover); }
  @media (hover: hover) { .mp-row:hover { background: var(--hover); } }
  /* 键盘走到的那一行：和悬停同一个底色（全局那圈描边会被滚动区裁掉一半） */
  .mp-row:focus-visible { outline: none; background: var(--hover); }
  /* 点中的那一行先亮一下，菜单退场那段时间里一直亮着（menuNav 运行时挂的类） */
  .mp-row:global(.mm-picked) { background: var(--hover-strong); }
  .mp-name { flex: 1; min-width: 0; font-size: var(--mm-fs); color: var(--text); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .mp-back .mp-name { color: var(--muted); }
  .mp-sub { margin-left: 7px; font-size: 12px; color: var(--muted); }   /* 服务名 / 上下文窗口 / 子菜单里的个数 */
  .mp-check { flex: none; width: 16px; height: 16px; color: var(--text); }
  /* 换了模型：勾在新的那一行上画出来（描边 1 → 0） */
  .mp-check.draw path { stroke-dasharray: 1; animation: mm-check-draw var(--mm-check) var(--ea-mm-out) both; }
  .mp-chev { flex: none; width: 14px; height: 14px; color: var(--muted); }
  .mp-chev.back { margin-left: -4px; }
  .mp-div { height: 1px; background: var(--divider); margin: var(--mm-sep-my) var(--mm-sep-mx); }
  .mp-search { display: block; width: 100%; margin: 2px 0 2px; height: 30px; padding: 0 8px; box-sizing: border-box;
    border: 1px solid var(--divider); border-radius: var(--mm-row-r); background: transparent; color: var(--text); font: inherit; font-size: 13px; outline: 0; }
  .mp-search:focus { border-color: var(--muted); }
  .mp-empty { padding: 6px var(--mm-row-px); font-size: 12.5px; color: var(--muted); }
  /* 速度档一行：点的是拨档（能拖），不出手型 */
  .sp-row { cursor: default; }
</style>
