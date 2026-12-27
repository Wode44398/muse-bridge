<script>
  // 账户胶囊和它长成的菜单：同一块玻璃、同一个元素。合着时是一枚胶囊，点了往左抽开、再往下坠，长成一块图标排。
  //
  // 一个循环推全部（lib/login/accountMotion.js 算数，这里写样式）：玻璃的大小、圆角、材质，名字的位置，每格的显隐，图标的小动作。
  // 写完当场 glassFlush()，玻璃和里面的字同一帧提交；不挂任何 CSS 过渡，免得合成线程和主线程各走各的。
  // · 名字只有一份：胶囊上那几个字贴着玻璃左边走，长开后就是标题，点它进 设置 › 账户。
  // · 内容不裁切：格子等玻璃长到位才显出来，收起时先退干净。逐帧裁切在手机 WebView 里会整块重画，偶尔空一帧。
  // · 右边的一层（.rt）钉在右上角，玻璃往左下长时里面的东西不挪；它自己不接点按，底下是名字按钮。
  import { onMount, untrack } from 'svelte';
  import { glass, drive, glassFlush, wake, glassState } from '../collab/glass/engine.svelte.js';
  import { nextFrame } from '../collab/glass/frame.js';
  import { squirclePath } from '../collab/glass/squircle.js';
  import { calm } from '../collab/calm.js';
  import { accountMotion, layout, sizes, HOLD, MENU, MENU_H } from '../../lib/login/accountMotion.js';
  import { t } from '../../lib/i18n.js';
  import MenuIcon from './MenuIcon.svelte';

  // expands：点了会长成菜单（没登录时不会）；inset：右边要让开的系统窗控多宽
  let { open = false, dark = false, name = '', label = '', server, items, expands = true, inset = 0, ontoggle, onclose, onpick } = $props();

  const EDGE = 16;
  let vw = $state(typeof innerWidth === 'number' ? innerWidth : 390);
  let root = $state(), body = $state(), nameBtn = $state(), nameTx = $state(), srvEl = $state(), rt = $state(), probe = $state();
  const cellEl = $state([]), washEl = $state([]), icon = $state([]);
  let nameW = $state(48), serverNameW = $state(40), serverExtra = $state(0);   // 两行字的自然宽度；服务器名旁边的色点与箭头
  const right = $derived(EDGE + (inset ? inset + 6 : 0));
  const z = $derived(sizes({ nameW, serverNameW, serverExtra, n: items.length, room: vw - EDGE - right, vw }));

  const m = accountMotion();
  let L = layout(0, 0, sizes({ nameW: 48, serverNameW: 40, n: 0, room: 300, vw: 390 }));
  let raf = 0, last = 0, driving = false;
  // 层次：合着时和 Dock 一样在协作详情卡的虚化底下；一动起来就在最上面
  let raised = $state(false);
  let lit = false;                                   // 玻璃此刻画上了没有；没画上（没有 WebGPU、壁纸没取到、GPU 刚被重启）时垫磨砂，字不能直接压在壁纸上

  function run() {
    if (raf) return;
    if (!driving) { driving = true; drive(true); }
    last = performance.now();                        // 起点记在触发这一刻，不是第一次回调
    raf = nextFrame(frame);
  }
  function frame() {
    raf = 0;
    const now = performance.now(), dt = Math.min(0.064, Math.max(0, (now - last) / 1000));
    last = now;
    if (calm()) m.snap();
    const more = m.step(calm() ? 0 : dt);
    apply();
    glassFlush();
    if (more) { raf = nextFrame(frame); return; }
    if (driving) { driving = false; drive(false); }
    if (m.resting) raised = false;
  }
  // 按此刻的进度摆好每一样。只写样式，不经响应式：要和玻璃同一帧
  function apply() {
    if (!root || !nameTx || !srvEl || !rt) return;
    L = layout(m.A, m.B, z);
    const px = (v) => v.toFixed(2) + 'px';
    root.style.width = L.w.toFixed(3) + 'px'; root.style.height = L.h.toFixed(3) + 'px'; root.style.borderRadius = px(L.r);
    if (!lit) root.style.setProperty('--k', L.tone.toFixed(3));
    nameTx.style.transform = `translate(${px(L.nameX)}, ${px(L.nameY)})`;
    nameTx.style.width = Math.ceil(L.nameW) + 'px';
    nameTx.classList.toggle('cut', L.cut);
    srvEl.style.opacity = L.server.toFixed(3);
    srvEl.style.transform = `translate(${px((1 - L.server) * 8)}, ${px(L.nameY - 16)})`;
    rt.classList.toggle('live', m.open && m.B > 0.85);   // 还没显出来的格子不接点按
    m.cells.forEach((c, i) => {
      if (!cellEl[i]) return;
      cellEl[i].style.opacity = Math.min(1, Math.max(0, c.show.x * 1.25), L.gate).toFixed(3);
      cellEl[i].style.transform = `translateY(${px(L.drop - (1 - c.show.x) * 8)})`;
      washEl[i].style.opacity = c.wash.toFixed(3);
      icon[i]?.set(c.act.x);
    });
    carve();
  }

  // 手机原生壁纸：玻璃画在 WebView 底下，挡不住被菜单盖住的协作卡上的字，按玻璃此刻的形状从通览上挖掉一块（同协作详情卡）。
  // 通览的卡贴着底部往上叠，多数时候够不到这里；一次展开只查一回，够不到就不动它（挖洞每帧都要重画通览那一层）
  let under = null;
  function carve() {
    if (!glassState.native || m.resting) { if (under) under.style.clipPath = ''; under = null; return; }
    if (under === null) {
      const ov = root.closest('.home')?.querySelector('.ov'), R = root.getBoundingClientRect(), left = R.right - z.menuW, bottom = R.top + MENU_H;
      const hit = ov && [...ov.querySelectorAll('.nc, .peek, .stk')].some((n) => { const b = n.getBoundingClientRect(); return b.width && b.top < bottom && b.bottom > R.top && b.right > left && b.left < R.right; });
      under = hit ? ov : false;
    }
    if (!under) return;
    if (!under.isConnected) { under = false; return; }
    const R = root.getBoundingClientRect(), O = under.getBoundingClientRect();
    under.style.clipPath = `path(evenodd, 'M-9999 -9999H9999V9999H-9999Z ${squirclePath(R.left - O.left, R.top - O.top, L.w, L.h, L.r, 0)}')`;
  }

  // —— 开合 ——
  let byKey = false;                                 // 这次是键盘开的：焦点送到第一格
  $effect(() => {
    const v = open;
    untrack(() => {
      if (v === m.open) return;
      if (v) raised = true;
      m.set(v);
      run();
      if (v && byKey) cellEl[0]?.focus({ preventScroll: true });
      if (!v && root?.contains(document.activeElement)) nameBtn?.focus({ preventScroll: true });
      byKey = false;
    });
  });
  function onname(e) {
    if (!open) { byKey = e.detail === 0; ontoggle?.(); return; }
    if (m.B > 0.9) onpick?.('account', nameBtn);     // 还在长开：连点的第二下不算
  }
  const pick = (k, e) => { if (m.B > 0.6) onpick?.(k, e.currentTarget); };
  const hold = (i, v) => { if (m.hold(i, v)) run(); };
  function down(i, e) {
    if (e.pointerType === 'mouse' && e.button) return;
    hold(i, HOLD.down);
    const up = () => {
      for (const k of ['pointerup', 'pointercancel']) removeEventListener(k, up, true);
      hold(i, open && e.pointerType === 'mouse' && cellEl[i]?.matches(':hover') ? HOLD.hover : HOLD.none);
    };
    for (const k of ['pointerup', 'pointercancel']) addEventListener(k, up, true);
  }
  // 点外面：手指一按就收。挡板留到这一下的 click 落完——当场撤掉的话，click 会落在底下的 Dock 图标上，顺带把那一页打开
  let guard = $state(false), guardT = 0;
  function outside(e) {
    if (!open) return;
    e.preventDefault();
    guard = true;
    const up = () => { for (const k of ['pointerup', 'pointercancel']) removeEventListener(k, up, true); clearTimeout(guardT); guardT = setTimeout(() => (guard = false), 350); };
    for (const k of ['pointerup', 'pointercancel']) addEventListener(k, up, true);
    onclose?.();
  }
  function onkey(e) {
    if (!open) return;
    if (e.key === 'Escape') { e.stopPropagation(); onclose?.(); return; }
    const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!d) return;
    e.preventDefault();
    const n = items.length, i = cellEl.indexOf(document.activeElement);
    cellEl[i < 0 ? (d > 0 ? 0 : n - 1) : (i + d + n) % n]?.focus();
  }

  // 停着的时候通览上又冒出卡来：隔一会儿重查一次够不够得到
  $effect(() => {
    if (!open || !glassState.native) return;
    const id = setInterval(() => { if (!raf) { if (under === false) under = null; carve(); } }, 400);
    return () => clearInterval(id);
  });

  // 名字、入口数、窗口宽变了：按新的尺寸重摆（不演）
  $effect(() => {
    void z;
    const n = items.length;
    untrack(() => { m.setCount(n); cellEl.length = washEl.length = icon.length = n; apply(); wake(); });
  });
  onMount(() => {
    const onR = () => { vw = innerWidth; };
    addEventListener('resize', onR);
    // 两行字的自然宽度由藏着的探针量：换名字、切语言、字体晚到都会走到这里
    const [a, b] = probe.children, w = (el) => el.getBoundingClientRect().width;
    const read = () => {
      if (!w(a)) return;                             // 主页整页藏着：量不到，留着上次的
      const s = b.querySelector('u');
      nameW = Math.ceil(w(a)); serverNameW = Math.ceil(w(s)); serverExtra = Math.ceil(w(b) - w(s));
    };
    const ro = new ResizeObserver(read);
    ro.observe(a); ro.observe(b); read();
    return () => {
      removeEventListener('resize', onR); ro.disconnect(); clearTimeout(guardT);
      if (raf) raf();
      if (driving) drive(false);
      if (under) under.style.clipPath = '';
    };
  });

  const G = $derived({
    radius: () => L.r, size: () => L, morph: true, cap: () => (m.resting ? false : { w: z.menuW + 10, h: MENU_H + 10 }), tone: () => L.tone,
    ink: 'menu', shadow: true, z: raised ? 1002 : 30, touch: true, give: 0.8, calm, onshown: (v) => { lit = v; apply(); }, content: () => body, track: () => [root?.parentElement],
  });
</script>

<svelte:window onkeydown={onkey} />
{#if open || guard}<div class="bd acct-bd" role="presentation" onpointerdown={outside} onclick={() => (guard = false)}></div>{/if}

<!-- data-home-pill：别处要和胶囊衔接时（主页下拉面板）认这个标记；合着、停稳时它的外框就是胶囊的外框，名字在它里面 -->
<div class="acct" data-home-pill class:dark class:open bind:this={root} use:glass={G} style:right="{right}px">
  <div class="plabel" bind:this={body}>
    <button class="nm" type="button" bind:this={nameBtn} onclick={onname} aria-label={open ? label : name} aria-expanded={expands ? open : undefined}
      style:width={open ? `${MENU.pad + Math.min(z.nameW, z.menuW - MENU.pad * 2 - z.serverW - MENU.gap) + 10}px` : '100%'}></button>
    <span class="tx" bind:this={nameTx} aria-hidden="true">{name}</span>
    <div class="rt" bind:this={rt} style:width="{z.menuW}px" style:height="{MENU_H}px" inert={!open}>
      {#snippet srv()}{#if server.color}<i class="dot" style:background={server.color}></i>{/if}<span class="sn" class:cut={z.serverCut}>{server.name}</span>{#if server.others}<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="m3 4.6 3 3 3-3" /></svg>{/if}{/snippet}
      {#if server.others}
        <button class="sv" type="button" bind:this={srvEl} aria-label="{t('切换服务器')} · {server.name}" onclick={(e) => pick('server', e)}>{@render srv()}</button>
      {:else}<span class="sv" bind:this={srvEl}>{@render srv()}</span>{/if}
      <div class="row">
        {#each items as it, i (it.k)}
          <button class="cell" type="button" bind:this={cellEl[i]} aria-label={it.title || it.label} onclick={(e) => pick(it.k, e)}
            onpointerdown={(e) => down(i, e)} onpointerenter={(e) => e.pointerType === 'mouse' && !e.buttons && hold(i, HOLD.hover)}
            onpointerleave={() => m.cells[i]?.hold === HOLD.hover && hold(i, HOLD.none)}
            onfocus={(e) => e.currentTarget.matches(':focus-visible') && hold(i, HOLD.hover)} onblur={() => hold(i, HOLD.none)}>
            <i class="wash" bind:this={washEl[i]} aria-hidden="true"></i>
            <MenuIcon kind={it.icon} bind:this={icon[i]} />
            <span class="lb">{it.label}</span>
          </button>
        {/each}
      </div>
    </div>
  </div>
</div>
<div class="probe" bind:this={probe} aria-hidden="true"><b>{name}</b><span>{#if server.color}<i class="dot"></i>{/if}<u>{server.name}</u>{#if server.others}<i class="chev"></i>{/if}</span></div>

<style>
  .bd { position: fixed; inset: 0; pointer-events: auto; touch-action: none; }
  .acct, .probe { font-family: var(--font-brand-sans), -apple-system, BlinkMacSystemFont, system-ui, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif; }
  .acct { --ink: #1d1b18; --ink2: rgba(29, 27, 24, .74); --wash: rgba(29, 27, 24, .08);
    position: fixed; top: calc(16px + var(--sat, 0px)); width: 76px; height: 40px; border-radius: 20px; isolation: isolate; pointer-events: auto; touch-action: none; color: var(--ink);
    -webkit-font-smoothing: antialiased; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent; }
  .acct.dark { --ink: #f6f2ea; --ink2: rgba(246, 242, 234, .72); --wash: rgba(255, 255, 255, .11); }
  /* 玻璃没画上时垫磨砂，长开时跟着变实（--k 由循环写）。引擎画上了会给元素挂 data-glass */
  .acct:not([data-glass]) { background: rgba(250, 249, 246, calc(.4 + .38 * var(--k, 0))); -webkit-backdrop-filter: blur(20px) saturate(1.4); backdrop-filter: blur(20px) saturate(1.4);
    box-shadow: 0 8px 26px rgba(0, 0, 0, .18), inset 0 0 0 .5px rgba(255, 255, 255, .5); }
  .acct.dark:not([data-glass]) { background: rgba(10, 10, 11, calc(.3 + .4 * var(--k, 0))); box-shadow: 0 12px 34px rgba(0, 0, 0, .4), inset 0 0 0 .5px rgba(255, 255, 255, .16); }
  .plabel { position: absolute; inset: 0; }
  button { border: 0; margin: 0; padding: 0; background: none; font: inherit; color: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; }
  .nm { position: absolute; left: 0; top: 0; height: 40px; border-radius: 20px; }
  .open .nm { height: 46px; }
  .tx { position: absolute; left: 0; top: 0; height: 20px; font-size: 14px; line-height: 20px; font-weight: 600; letter-spacing: .02em; white-space: nowrap; overflow: hidden; pointer-events: none; }
  .tx:global(.cut), .sn.cut { -webkit-mask: linear-gradient(90deg, #000 calc(100% - 22px), transparent); mask: linear-gradient(90deg, #000 calc(100% - 22px), transparent); }
  .rt { position: absolute; right: 0; top: 0; pointer-events: none; }
  .rt:global(.live) :is(.cell, button.sv) { pointer-events: auto; }
  .sv { position: absolute; right: 0; top: 8px; height: 36px; padding: 0 22px 0 12px; display: flex; align-items: center; opacity: 0; font-size: 13px; line-height: 18px; color: var(--ink2); white-space: nowrap; border-radius: 18px; }
  .sn { overflow: hidden; max-width: 150px; }
  .sv svg { flex: none; margin: 1px -3px 0 3px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
  .dot { flex: none; display: inline-block; width: 7px; height: 7px; margin-right: 6px; border-radius: 50%; }
  .row { position: absolute; left: 10px; right: 10px; top: 46px; display: flex; }
  .cell { position: relative; flex: 1; min-width: 0; height: 81px; display: flex; flex-direction: column; align-items: center; padding-top: 9px; box-sizing: border-box; opacity: 0; will-change: transform, opacity; }
  .wash { position: absolute; inset: 0; border-radius: 20px; background: var(--wash); opacity: 0; }
  .lb { position: relative; margin-top: 4px; max-width: 100%; font-size: 12px; line-height: 16px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .cell:focus-visible, .sv:focus-visible, .nm:focus-visible { outline: none; }
  .cell:focus-visible .wash, .sv:focus-visible, .nm:focus-visible { box-shadow: inset 0 0 0 1.5px var(--ink2); }
  .probe { position: fixed; left: -9999px; top: 0; visibility: hidden; white-space: nowrap; display: flex; align-items: flex-start; gap: 40px; }
  .probe b { font-size: 14px; font-weight: 600; letter-spacing: .02em; }
  .probe span { font-size: 13px; }
  .probe u { text-decoration: none; }
  .chev { display: inline-block; width: 12px; }
</style>
