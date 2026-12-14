<script>
  // 命令面板的外壳。四个分页和主页共用，所以只用墨色，不带哪一家的品牌色。
  //
  // 版面：三块浮着的玻璃，块距 10（协作通览里块与块的距离）：
  //         输入条（最上，最大的字）｜结果（左，560）｜细看（右，300：上半看、下半做）
  //       手机：结果铺满，范围一排，输入条在最底下（拇指够得着，键盘出来正好顶在它下面）；动作从长按出来。
  // 材质：协作通览那套玻璃（components/collab/glass），接法见 ./tile.js——主页上折射壁纸，分页里是同一套墨层、边光垫在磨砂上。
  // 动效：整块面板只有一个驱动（lib/palette/drive.js 的 rAF 循环）。三块的位置、不透明度、选中底、条目进场、换位、回执
  //       同一帧里写行内样式，写完当场 glassFlush()：块和玻璃里透出的背景同一帧提交（玻璃引擎的规矩）。
  //       三块的尺寸不变（玻璃不用逐帧换尺寸），进退只动位置与不透明度。
  //       不透明度写在玻璃块自己身上、不写在外层：外层一带不透明度，里面的 backdrop-filter 就采不到页面。
  import '../ios27/ink.css';
  import '../collab/tokens.css';
  import { tick, onDestroy, setContext, untrack } from 'svelte';
  import Row from './Row.svelte';
  import Preview from './Preview.svelte';
  import Pi from './Pi.svelte';
  import Mark from '../collab/Mark.svelte';
  import SqShadow from '../collab/SqShadow.svelte';
  import { backdrop, drive as glassDrive, glassFlush, glassState } from '../collab/glass/engine.svelte.js';
  import { materialOf, CARD, PALETTE_CARD } from '../collab/glass/materials.js';
  import { SCOPES } from '../../lib/palette/view.js';
  import { createDrive, clamp, span, easeOut, easeIn } from '../../lib/palette/drive.js';
  import { t, tc } from '../../lib/i18n.js';
  import { tile, settleTiles } from './tile.js';

  // real = 人在主页、玻璃引擎拿得到壁纸；solid = 背后的东西网页采不到（手机 App 的原生壁纸）：底改成不透的墨色
  let { m, dark = false, phone = false, real = false, solid = false } = $props();
  setContext('ios27', { get dark() { return dark; }, ink: true });

  const NAME = { all: () => t('全部'), cmd: () => t('命令'), ses: () => t('会话'), file: () => t('文件'), set: () => t('设置'), help: () => t('手册') };
  const PH = { all: () => t('搜索，或直接输入一句话'), cmd: () => t('搜索命令'), ses: () => t('搜索会话的标题与内容'), file: () => t('搜索工作空间里的文件'), set: () => t('搜索设置项'), help: () => t('搜索手册') };
  const LEGEND = SCOPES.filter((s) => s.ch);
  let vw = $state(typeof window !== 'undefined' ? window.innerWidth : 1081), vh = $state(typeof window !== 'undefined' ? window.innerHeight : 704);
  const wide = $derived(!phone && !m.sys && vw >= 920);
  $effect(() => { m.narrow = !wide; });
  const placeholder = $derived(m.flow ? m.param.label + (m.param.hint ? ' · ' + m.param.hint : '') : PH[m.scope]());
  const layout = $derived.by(() => { let i = 0; return m.view.groups.map((g) => ({ ...g, rows: g.items.map((it) => ({ it, i: i++ })) })); });
  const primary = $derived(m.actions[0]);
  const tabHint = $derived(m.cur?.kind === 'ask' || (m.cur?.kind === 'nl' && primary?.id === 'ask') ? (m.askAgents.length > 1 ? t('换 agent') : '') : m.actions.length > 1 && wide ? tc('palette', '动作') : '');
  const scopeCh = $derived(SCOPES.find((s) => s.id === m.scope)?.ch || '');

  // 版面的几个数（4 的倍数）：顶边 13%，输入条 60，块距 10，结果高度跟窗口走
  const top = $derived(Math.round(vh * 0.13));
  const listH = $derived(Math.max(240, Math.min(420, vh - top - 70 - 28)));
  // 材质的数：墨层四项、投影三项（同 CollabHome）
  const mat = $derived(materialOf(dark));
  const pct = (x) => (x * 100).toFixed(1) + '%';
  // 背后压暗：主页上有整屏虚化帮着分层，压得轻；分页里只有这一层，压得重一些
  const dimA = $derived(real ? (dark ? 0.26 : 0.14) : (dark ? 0.48 : 0.3));

  let shown = $state(false);
  let sheetFor = $state(null);          // 手机：长按出来的动作卡对着哪一条
  let scrimEl = $state(), barT = $state(), listT = $state(), peekT = $state(), railEl = $state(), listEl = $state(), innerEl = $state(), padEl = $state();
  let leadEl = $state(), inputEl = $state(), pvBodyEl = $state(), apadEl = $state(), actsEl = $state(), rcptEl = $state(), sheetT = $state(), sheetDimEl = $state();
  let bw = $state(0), bh = $state(0), lw = $state(0), lh = $state(0), pw = $state(0), ph = $state(0), sw = $state(0), sh = $state(0);

  // ———————————————— 驱动 ————————————————
  // drove：这一趟起步时有没有向玻璃引擎登记「有人在逐帧推」。停的时候按它撤，不看那一刻的 real——
  // 面板开着时点一条结果进了分页，real 中途变成假，原来就撤不掉：引擎以为一直有人在推，自己的循环从此不再画
  //（主页上协作块的玻璃不跟着壁纸更新、新来的块没有玻璃）
  let driving = false, drove = false;
  const drive = createDrive(render, {
    onStart() { if (!driving) { driving = true; drove = real; if (drove) glassDrive(true); } },
    onStop() { if (driving) { driving = false; if (drove) glassDrive(false); else settleTiles(); drove = false; } },
  });
  const sOpen = drive.spring(0, 260, 0.86, 0.0008);
  const closeTw = drive.tween();
  const sPadY = drive.spring(0, 900, 0.92, 0.15), sPadH = drive.spring(56, 900, 1, 0.15), sPadA = drive.spring(1, 520, 1, 0.004);
  const sAY = drive.spring(0, 900, 0.92, 0.15), sAA = drive.spring(0, 520, 1, 0.004);
  const sSheet = drive.spring(0, 340, 0.9, 0.001);
  const sDrag = drive.spring(0, 420, 0.9, 0.3);   // 手机：按住顶上的抓手往下拖
  const leadTw = drive.tween(), pvTw = drive.tween(), rcptTw = drive.tween();
  leadTw.end(); pvTw.end(); rcptTw.end();
  const rowFx = new Map(), flips = new Map();
  let closing = false, closeFrom = 0, opening = false, padLive = false, springNext = false, noFade = null, lastView = null, lastKey = '', staged = false;
  let kNow = 0;   // 背后虚化压暗的进度：遮罩和玻璃里透出的背景读同一个数
  onDestroy(() => drive.stop());

  const P = () => (closing ? closeFrom * (1 - easeIn(closeTw.p)) : sOpen.x);
  const rowEls = () => (innerEl ? innerEl.querySelectorAll('.row, .gh') : []);
  const JUMP = 76;   // 一次挪动超过这么多像素就算「越过了别的行」
  // 玻璃背后：虚化过的壁纸上盖一层薄黑，进度同遮罩（协作详情卡背后的做法）
  const under = () => ({ blur: CARD.fanBlur, layers: [{ blur: CARD.fanBlur, a: kNow }], fills: [{ color: 'k', a: dimA * kNow }], live: kNow < 0.999 });
  const gopts = (z) => ({ radius: PALETTE_CARD.radius, smooth: PALETTE_CARD.smooth, clip: 'host', under, shadow: true, ink: 'block', z });
  // 位置写在外层，不透明度写在它的每个孩子上（玻璃块自己、投影）
  const put = (el, o, x, y) => {
    if (!el) return;
    el.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0)`;
    const a = clamp(o);
    // 投影（SqShadow）的不透明度是它自己按 --drop-a 算的：改这个数，不盖它的 opacity
    el.style.setProperty('--drop-a', (mat.dropA * a).toFixed(3));
    for (const c of el.children) if (!c.classList.contains('dsh')) c.style.opacity = a.toFixed(3);
  };

  function render() {
    if (!shown || !barT) return;
    const p = P();
    if (closing && !closeTw.live && closeTw.p >= 1) { finishClose(); return; }
    const moving = opening || closing;
    kNow = clamp(p / 0.6);
    scrimEl.style.opacity = kNow.toFixed(3);
    // 三块：输入条先到；结果从它底下出来；细看从结果的右缘出来。路径都短，不互相穿过
    if (phone) {
      const d = sDrag.x;
      put(barT, p / 0.3, 0, (1 - p) * 18 + d);
      if (railEl) { railEl.style.opacity = clamp((p - 0.1) / 0.4).toFixed(3); railEl.style.transform = `translate3d(0, ${((1 - p) * 22 + d).toFixed(2)}px, 0)`; }
      put(listT, (p - 0.1) / 0.45, 0, (1 - p) * 30 + d);
    } else {
      put(barT, p / 0.3, 0, (1 - p) * -10);
      put(listT, (p - 0.1) / 0.45, 0, (1 - p) * -18);
      put(peekT, (p - 0.25) / 0.5, (1 - p) * -22, 0);
    }
    if (moving) {
      let i = 0;
      for (const el of innerEl.children) {
        if (el === padEl) continue;
        const rp = span(p, 0.3 + i * 0.045, 0.68 + i * 0.045);
        el.style.opacity = rp.toFixed(3);
        el.style.transform = rp < 1 ? `translate3d(0, ${((1 - rp) * (phone ? -8 : 8)).toFixed(2)}px, 0)` : '';
        if (++i > 9) break;
      }
      staged = true;
    } else if (staged) {
      for (const el of innerEl.children) { if (el !== padEl) { el.style.opacity = ''; el.style.transform = ''; } }
      staged = false;
    }
    if (opening && sOpen.idle) opening = false;

    // 选中底：一块，在行与行之间滑；焦点进了动作列，它淡成一半，动作列自己那块亮起来
    if (padEl) {
      padEl.style.transform = `translate3d(0, ${sPadY.x.toFixed(2)}px, 0)`;
      padEl.style.height = sPadH.x.toFixed(2) + 'px';
      padEl.style.opacity = padLive ? ((0.45 + 0.55 * sPadA.x) * (moving ? span(p, 0.3, 0.68) : 1)).toFixed(3) : '0';
    }
    if (apadEl) { apadEl.style.transform = `translate3d(0, ${sAY.x.toFixed(2)}px, 0)`; apadEl.style.opacity = sAA.x.toFixed(3); }
    if (leadEl) { const q = easeOut(leadTw.p); leadEl.style.transform = q < 1 ? `scale(${(0.55 + 0.45 * q).toFixed(4)})` : ''; leadEl.style.opacity = q < 1 ? (0.2 + 0.8 * q).toFixed(3) : ''; }
    if (pvBodyEl) { const q = pvTw.p; pvBodyEl.style.opacity = q < 1 ? q.toFixed(3) : ''; }
    if (rcptEl) { const q = easeOut(rcptTw.p); rcptEl.style.opacity = q < 1 ? q.toFixed(3) : ''; rcptEl.style.transform = q < 1 ? `translate3d(0, ${((1 - q) * 7).toFixed(2)}px, 0)` : ''; }
    for (const [el, tw] of rowFx) {
      if (!el.isConnected) { rowFx.delete(el); drive.drop(tw); continue; }
      if (!moving) el.style.opacity = tw.p < 1 ? tw.p.toFixed(3) : '';
      if (!tw.live) { rowFx.delete(el); drive.drop(tw); }
    }
    for (const [el, sp] of flips) {
      if (!el.isConnected || sp.idle) { el.style.transform = ''; flips.delete(el); drive.drop(sp); continue; }
      el.style.transform = `translate3d(0, ${sp.x.toFixed(2)}px, 0)`;
    }
    if (sheetT) {
      const q = sSheet.x;
      put(sheetT, q / 0.3, 0, (1 - q) * (sh + 24));
      if (sheetDimEl) sheetDimEl.style.opacity = clamp(q).toFixed(3);
      if (sheetFor !== null && sSheet.to === 0 && q < 0.004) sheetFor = null;
    }
    if (real && glassState.on) glassFlush();
  }

  // ———————————————— 开合 ————————————————
  // 主页上第一次呼出时玻璃引擎要现建（取壁纸、建纹理）：等它把第一帧画上再开演，最多等 150 ms——
  // 不等的话前几帧是磨砂、接着跳成玻璃。键盘焦点不等它，可以立刻打字。
  function glassPainted() {
    if (!real || !barT) return Promise.resolve();
    const painted = () => !!barT?.querySelector('.g[data-glass="1"]') || glassState.native;
    if (painted()) return Promise.resolve();
    return new Promise((res) => {
      const t0 = performance.now();
      const poll = () => (painted() || performance.now() - t0 > 150 || !shown ? res() : requestAnimationFrame(poll));
      requestAnimationFrame(poll);
    });
  }
  $effect(() => { const o = m.open; untrack(() => (o ? doOpen() : doClose())); });
  let openSeq = 0;
  async function doOpen() {
    const my = ++openSeq;
    const from = shown ? P() : 0;
    closing = false; closeTw.end();
    shown = true; opening = true; padLive = false; lastView = null;
    sOpen.snap(from);
    sSheet.snap(0); sheetFor = null; sDrag.snap(0);
    await tick();
    if (!phone) inputEl?.focus({ preventScroll: true });
    measure(true);
    drive.flush();
    if (from < 0.01) await glassPainted();
    if (my !== openSeq || !m.open) return;
    sOpen.to = 1;
    drive.wake(2);
  }
  function doClose() {
    openSeq++;
    if (!shown || closing) return;
    closeFrom = clamp(sOpen.x); closing = true; opening = false;
    sOpen.snap(closeFrom);
    closeTw.start(190 * (0.45 + 0.55 * closeFrom));
    drive.wake();
  }
  function finishClose() { closing = false; shown = false; sOpen.snap(0); sDrag.snap(0); padLive = false; kNow = 0; rowFx.clear(); flips.clear(); }

  // ———————————————— 量位置 ————————————————
  function measure(snapAll = false) {
    if (!shown || !innerEl) return;
    const row = innerEl.querySelector('.row[data-on]');
    if (row) {
      const y = row.offsetTop, h = row.offsetHeight;
      // 滚到看得见；第一条时连小标题一起露出来
      if (m.hi === 0) listEl.scrollTop = 0;
      else if (y < listEl.scrollTop + 6) listEl.scrollTop = y - 6;
      else if (y + h > listEl.scrollTop + listEl.clientHeight - 14) listEl.scrollTop = y + h - listEl.clientHeight + 14;
      sPadY.to = y; sPadH.to = h;
      if (snapAll || !padLive) { sPadY.snap(y); sPadH.snap(h); }
      padLive = true;
    } else padLive = false;
    const inAct = m.col === 'act' && !!actsEl;
    sPadA.to = inAct ? 0 : 1; sAA.to = inAct ? 1 : 0;
    if (snapAll) { sPadA.snap(sPadA.to); sAA.snap(sAA.to); }
    const a = actsEl?.querySelector(`[data-a="${m.actHi}"]`);
    if (a) {
      const was = sAA.x < 0.02, y = a.offsetTop, h = a.offsetHeight;
      sAY.to = y; if (was || snapAll) sAY.snap(y);
      if (!inAct) actsEl.scrollTop = 0;
      else if (y < actsEl.scrollTop + 4) actsEl.scrollTop = y - 6; else if (y + h > actsEl.scrollTop + actsEl.clientHeight - 4) actsEl.scrollTop = y + h - actsEl.clientHeight + 8;
    }
    drive.wake(1);
  }
  $effect(() => {
    const v = m.view; m.hi; m.col; m.actHi; m.nl; m.scope; m.flow; m.receipt; m.result; phone; wide; m.askAgent; listH;
    const viewChanged = v !== lastView;
    untrack(() => {
      if (!shown) return;
      const doSnap = viewChanged && !springNext;
      lastView = v; springNext = false;
      tick().then(() => measure(doSnap));
    });
  });
  // 换了一条：细看那一块的内容淡进来
  $effect(() => {
    const k = m.cur?.key || '';
    untrack(() => { if (k !== lastKey) { lastKey = k; if (shown && !opening) { pvTw.start(130); drive.wake(); } } });
  });
  // 范围变了：左边的引导图形弹一下
  let lastScope = 'all', lastFlow = null;
  $effect(() => {
    const sc = m.scope, fl = m.flow?.cmd?.id ?? null;
    untrack(() => { if (sc !== lastScope || fl !== lastFlow) { lastScope = sc; lastFlow = fl; if (shown) { leadTw.start(220); drive.wake(); } } });
  });
  // 回执
  let lastRcpt = 0;
  $effect(() => { const id = m.receipt?.id || 0; untrack(() => { if (id && id !== lastRcpt && shown) { rcptTw.start(200); drive.wake(); } lastRcpt = id; }); });
  // 输入框的值以模型为准（范围前缀被收走时）
  $effect(() => { const s = m.text; if (inputEl && inputEl.value !== s) inputEl.value = s; });
  // 明暗换了：玻璃重画
  $effect(() => { dark; dimA; untrack(() => { if (shown) drive.wake(2); }); });

  // 新出现的行淡进来（开合途中由整体的错开进场管，不另起）
  function enter(node, key) {
    if (opening || closing || noFade?.has(key)) return;
    const tw = drive.tween();
    tw.start(120);
    node.style.opacity = '0';
    rowFx.set(node, tw);
    drive.wake();
  }

  /** 会改数据的操作都经这里：记下每行原来在哪，改完后相邻的行弹簧补位（越过别的行的那一条不飞，在新位置淡入） */
  async function mutate(fn) {
    const before = new Map();
    for (const el of rowEls()) before.set(el.dataset.k, el.getBoundingClientRect().top);
    noFade = new Set(before.keys()); springNext = true;
    await fn();
    await tick();
    noFade = null;
    for (const el of rowEls()) {
      const was = before.get(el.dataset.k);
      if (was == null) continue;
      const d = was - el.getBoundingClientRect().top;
      if (Math.abs(d) < 1) continue;
      if (Math.abs(d) > JUMP) {
        const tw = drive.tween();
        tw.start(180);
        el.style.opacity = '0';
        rowFx.set(el, tw);
        continue;
      }
      const sp = drive.spring(d, 360, 0.9, 0.3);
      sp.to = 0;
      flips.set(el, sp);
      el.style.transform = `translate3d(0, ${d.toFixed(2)}px, 0)`;
    }
    drive.wake(1);
    if (sheetFor !== null) closeSheet();
  }

  // ———————————————— 指针与键盘 ————————————————
  function onInput(e) { m.setText(e.currentTarget.value); if (e.currentTarget.value !== m.text) e.currentTarget.value = m.text; }
  function onKey(e) {
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); e.stopPropagation(); mutate(() => m.enter(e.ctrlKey || e.metaKey)); return; }
    if (m.key(e)) { e.preventDefault(); e.stopPropagation(); }
  }
  function hover(e, i) { if (e.pointerType === 'mouse' && (e.movementX || e.movementY) && (m.hi !== i || m.col !== 'list')) { m.hi = i; m.col = 'list'; } }
  function clickRow(i) {
    if (pressed === 'long') { pressed = null; return; }
    m.hi = i; m.col = 'list';
    mutate(() => m.enter());
  }
  let pressTimer = 0, pressed = null;
  function rowDown(e, i) {
    if (!phone || e.target.closest('button, .tg')) return;
    pressed = null;
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => { pressed = 'long'; openSheet(i); }, 430);
  }
  const rowUp = () => clearTimeout(pressTimer);
  function openSheet(i = m.hi) {
    m.hi = i;
    if (m.actions.length < 2) return;
    sheetFor = i; sSheet.to = 1; drive.wake(2);
  }
  function closeSheet() { sSheet.to = 0; drive.wake(); }
  const refocus = () => { if (!phone) inputEl?.focus({ preventScroll: true }); };

  // 手机：结果块顶上的抓手。往下拖跟手，过了 90 px 松手就收起，否则弹回；点一下也收起
  let grab = null;
  function grabDown(e) { grab = { id: e.pointerId, y: e.clientY, moved: false }; try { e.currentTarget.setPointerCapture(e.pointerId); } catch {} }
  function grabMove(e) {
    if (!grab || e.pointerId !== grab.id) return;
    const dy = Math.max(0, e.clientY - grab.y);
    if (dy > 4) grab.moved = true;
    sDrag.snap(dy); drive.flush();
  }
  function grabUp(e) {
    if (!grab || e.pointerId !== grab.id) return;
    const go = !grab.moved || sDrag.x > 90;
    grab = null;
    if (go) m.close(); else { sDrag.to = 0; drive.wake(); }
  }
</script>

<svelte:window bind:innerWidth={vw} bind:innerHeight={vh} />

{#if shown}
  <div class="pal i27ink collab-ink" class:dark class:phone class:wide class:real class:solid class:native={real && glassState.native} class:busy={m.busy}
    style:--top="{top}px" style:--list-h="{listH}px" style:--sd={dimA}
    style:--ink-top={mat.inkTop} style:--ink-knee={pct(mat.inkKnee)} style:--ink-knee-a={mat.inkKneeA} style:--ink-bot={mat.inkBot}
    style:--ink-knee-l={pct(mat.inkKneeL)} style:--ink-knee-al={mat.inkKneeAL}
    style:--drop-a={mat.dropA} style:--drop-y="{mat.dropY}px" style:--drop-b="{(mat.dropR * 0.8454).toFixed(1)}px">
    <button type="button" class="scrim" bind:this={scrimEl} tabindex="-1" aria-label={t('关闭')} onclick={() => m.close()}>
      {#if real}<canvas class="sbc" use:backdrop={{ blur: CARD.fanBlur, z: 1900, fill: () => ({ c: 0, a: dimA * kNow }) }} aria-hidden="true"></canvas>{/if}
      <i class="dim"></i>
    </button>

    <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
    <div class="bento" role="dialog" tabindex="-1" aria-modal="true" aria-label={t('命令面板')} onclick={refocus}>
      <!-- 输入条 -->
      <div class="tile t-bar" bind:this={barT}>
        {#if real && !glassState.native}<SqShadow w={bw} h={bh} />{/if}
        <div class="g bar" bind:clientWidth={bw} bind:clientHeight={bh} use:tile={{ real, dark, glass: gopts(2001) }}>
          <span class="lead" bind:this={leadEl}>
            {#if m.flow}<Pi name={m.flow.cmd.icon || 'cmd'} size={20} />
            {:else if scopeCh}<b class="ch">{scopeCh}</b>
            {:else}<Pi name="search" size={20} />{/if}
          </span>
          {#if m.flow}
            <span class="chips">
              <span class="chip head">{m.flow.cmd.label}</span>
              {#each m.flow.cmd.params.slice(0, m.flow.step) as p (p.id)}
                <span class="chip">{#if m.flow.shown[p.id]?.agent}<Mark agent={m.flow.shown[p.id].agent} bare size={16} {dark} />{/if}<span>{m.flow.shown[p.id]?.label}</span></span>
              {/each}
            </span>
          {/if}
          <input bind:this={inputEl} class="in" type="text" spellcheck="false" autocomplete="off" autocapitalize="off" enterkeyhint="go"
            {placeholder} aria-label={placeholder} oninput={onInput} onkeydown={onKey} />
          {#if m.flow}
            {#if m.flow.cmd.params.length > 1}
              <span class="prog" aria-label={t('第 {i} / {n} 步', { i: m.flow.step + 1, n: m.flow.cmd.params.length })}>
                {#each m.flow.cmd.params as p, i (p.id)}<i class:on={i <= m.flow.step}></i>{/each}
              </span>
            {/if}
          {:else if !phone}
            <!-- 范围：就是要打的那个前缀字符本身。名字在悬停提示和读屏里 -->
            <div class="legend" role="tablist" aria-label={t('范围')}>
              {#each LEGEND as s (s.id)}
                <button type="button" class="pfx" class:on={m.scope === s.id} role="tab" tabindex="-1" aria-selected={m.scope === s.id}
                  title={NAME[s.id]()} aria-label={NAME[s.id]()} onclick={(e) => { e.stopPropagation(); m.setScope(m.scope === s.id ? 'all' : s.id); refocus(); }}>{s.ch}</button>
              {/each}
            </div>
          {/if}
        </div>
      </div>

      <!-- 结果 -->
      <div class="tile t-list" bind:this={listT}>
        {#if real && !glassState.native}<SqShadow w={lw} h={lh} />{/if}
        <div class="g pcard tall" bind:clientWidth={lw} bind:clientHeight={lh} use:tile={{ real, dark, glass: gopts(2000) }}>
          {#if phone}
            <button type="button" class="pgrab" tabindex="-1" aria-label={t('收起')} onpointerdown={grabDown} onpointermove={grabMove} onpointerup={grabUp} onpointercancel={grabUp} onclick={(e) => e.stopPropagation()}><i></i></button>
          {/if}
          <div class="list" bind:this={listEl} role="listbox" aria-label={t('结果')}>
            <div class="inner" bind:this={innerEl}>
              <span class="pad" bind:this={padEl}></span>
              {#each layout as g (g.id)}
                <div class="grp">
                  <div class="gh" data-k={'gh:' + g.id}>{g.label}</div>
                  {#if g.ctx}
                    <div class="ctxc">
                      <Pi name={g.ctx.kind === 'text' ? 'quote' : 'link'} size={16} />
                      <span class="ctxt" class:mono={g.ctx.kind !== 'text'}>{g.ctx.kind === 'text' ? g.ctx.text : g.ctx.url}</span>
                      <button type="button" class="ctxx" tabindex="-1" aria-label={t('不带入')} onclick={(e) => { e.stopPropagation(); mutate(() => { m.ctx = null; m.hi = 0; }); }}><Pi name="x" size={13} /></button>
                    </div>
                  {/if}
                  {#each g.rows as { it, i } (it.key)}
                    <!-- svelte-ignore a11y_click_events_have_key_events -->
                    <div class="row" class:more={it.kind === 'more'} data-k={it.key} data-on={i === m.hi ? '' : undefined} role="option" tabindex="-1" aria-selected={i === m.hi} use:enter={it.key}
                      onpointermove={(e) => hover(e, i)} onpointerdown={(e) => rowDown(e, i)} onpointerup={rowUp} onpointercancel={rowUp} onpointerleave={rowUp}
                      oncontextmenu={(e) => { if (phone) { e.preventDefault(); if (pressed !== 'long') { pressed = 'long'; openSheet(i); } } }} onclick={() => clickRow(i)}>
                      <Row {it} {m} {dark} {phone} {wide} sel={i === m.hi} {mutate} />
                    </div>
                  {/each}
                </div>
              {/each}
              {#if m.view.hint}<div class="hint">{m.view.hint}</div>{/if}
            </div>
          </div>
          <div class="foot">
            <div class="rcpt">
              {#if m.receipt}
                {#key m.receipt.id}
                  <span class="rc" class:err={m.receipt.err} bind:this={rcptEl}>
                    <Pi name={m.receipt.err ? 'warn' : 'check'} size={14} sw={1.8} /><span class="rct">{m.receipt.text}</span>
                    {#if m.receipt.undo}<button type="button" class="rbtn" tabindex="-1" onclick={(e) => { e.stopPropagation(); mutate(() => m.undo()); }}>{t('撤销')}</button>{/if}
                    {#if m.receipt.open}<button type="button" class="rbtn" tabindex="-1" onclick={(e) => { e.stopPropagation(); m.openReceipt(); }}>{t('打开')}</button>{/if}
                  </span>
                {/key}
              {/if}
            </div>
            {#if !phone}
              <div class="hints" aria-hidden="true">
                {#if m.col === 'act'}<span><kbd>←</kbd>{t('返回')}</span>{:else if tabHint}<span><kbd>tab</kbd>{tabHint}</span>{/if}
                {#if primary}<span class="pri"><kbd>↵</kbd>{m.col === 'act' ? m.actions[m.actHi]?.label : primary.label}</span>{/if}
              </div>
            {/if}
          </div>
        </div>
      </div>

      <!-- 细看：上半是这一条的内容，下半是能对它做的事 -->
      {#if wide}
        <div class="tile t-peek" bind:this={peekT}>
          {#if real && !glassState.native}<SqShadow w={pw} h={ph} />{/if}
          <div class="g pcard tall" bind:clientWidth={pw} bind:clientHeight={ph} use:tile={{ real, dark, glass: gopts(2000) }}>
            <Preview {m} it={m.cur} {dark} {mutate} bind:apadEl bind:actsEl bind:bodyEl={pvBodyEl} />
          </div>
        </div>
      {/if}

      {#if phone}
        <div class="prail" bind:this={railEl} role="tablist" aria-label={t('范围')}>
          {#each SCOPES as s (s.id)}
            <button type="button" class="ps" role="tab" tabindex="-1" aria-selected={m.scope === s.id} class:on={m.scope === s.id}
              onclick={(e) => { e.stopPropagation(); m.setScope(s.id); }}>{#if s.ch}<b class="ch">{s.ch}</b>{:else}<Pi name="search" size={15} />{/if}<span>{NAME[s.id]()}</span></button>
          {/each}
        </div>
      {/if}

      {#if phone && sheetFor !== null}
        <button type="button" class="shdim" bind:this={sheetDimEl} tabindex="-1" aria-label={t('收起')} onclick={(e) => { e.stopPropagation(); closeSheet(); }}></button>
        <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
        <div class="tile t-sheet" bind:this={sheetT} onclick={(e) => e.stopPropagation()}>
          {#if real && !glassState.native}<SqShadow w={sw} h={sh} />{/if}
          <div class="g pcard" bind:clientWidth={sw} bind:clientHeight={sh} use:tile={{ real, dark, glass: gopts(2100) }}>
            <span class="grabi"></span>
            <Preview {m} it={m.cur} {dark} compact {mutate} />
          </div>
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  /* 字号五级：输入 20 ｜ 细看的标题 17 ｜ 标题 15 ｜ 正文 13 ｜ 注记 12。间距走 4 的倍数 */
  .pal { --i-fill1: rgba(29, 27, 24, .15); --i-knob: #fff; --i-knob-on: #fff; --sel: rgba(29, 27, 24, .07); --nc-r: 22px;
         position: fixed; inset: 0; z-index: 150; font-family: var(--sans); -webkit-font-smoothing: antialiased; color: var(--i-label);
         user-select: none; -webkit-user-select: none; }
  .pal.dark { --i-fill1: rgba(241, 236, 226, .19); --i-knob: #f1ece2; --i-knob-on: #151412; --sel: rgba(255, 255, 255, .09); }
  /* 背后的东西采不到时（原生壁纸）：底不透 */
  .pal.solid { --nc-bg: rgba(250, 249, 246, .94); }
  .pal.solid.dark { --nc-bg: rgba(27, 27, 29, .92); }

  /* 背后：主页上是引擎画的虚化壁纸，上面一层薄黑；分页里只有薄黑 */
  .scrim { position: absolute; inset: 0; border: 0; padding: 0; background: none; opacity: 0; cursor: default; will-change: opacity; }
  .sbc { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  .dim { position: absolute; inset: 0; background: rgba(0, 0, 0, var(--sd)); }
  /* 原生画玻璃时整屏虚化与压暗也是原生画的（它们垫在网页底下），网页这层不再盖 */
  .native .sbc, .native .dim { display: none; }

  /* —— 三块 —— */
  .bento { position: absolute; left: 0; right: 0; top: var(--top); margin: 0 auto; width: fit-content; display: grid; gap: 10px; outline: 0;
           grid-template-columns: min(560px, calc(100vw - 32px)); }
  .wide .bento { grid-template-columns: 560px 300px; }
  .t-bar { grid-column: 1 / -1; height: 60px; }
  .t-list, .t-peek { height: var(--list-h); }
  .tile { position: relative; min-width: 0; will-change: transform; }
  /* 一块玻璃。没画上时（分页里、没有 WebGPU）是这层磨砂；画上之后底、磨砂、投影都让给玻璃画布与 SqShadow——写法同协作通知块 */
  .g { position: relative; isolation: isolate; height: 100%; border-radius: var(--nc-r); color: var(--i-label); opacity: 0;
       background: var(--nc-bg); -webkit-backdrop-filter: blur(26px) saturate(1.7); backdrop-filter: blur(26px) saturate(1.7);
       box-shadow: inset 0 .5px 0 var(--pl-rim), 0 0 0 .5px var(--pl-hair), 0 8px 26px var(--nc-drop); }
  .solid .g { -webkit-backdrop-filter: none; backdrop-filter: none; }
  :global(.pal .tile > .g[data-glass='1']) { background: none; -webkit-backdrop-filter: none; backdrop-filter: none; box-shadow: none; clip-path: var(--sq-clip, none); }
  :global(.pal .tile > .g[data-glass='1']::before) { border-radius: 0; }
  :global(.pal .tile > .g:not([data-glass='1']):has(> .gl-rim[data-on='1'])) { box-shadow: 0 8px 26px var(--nc-drop); }
  .tile > :global(.dsh) { display: none; }
  :global(.pal .tile:has(> .g[data-glass='1']) > .dsh) { display: block; }
  /* 墨层：盖在玻璃上面、内容下面（暗色主页才有；数在 collab/glass/materials.js）。高的块用详情卡那一组拐点。分页里没有玻璃，不盖 */
  .real .g::before { content: ''; position: absolute; inset: 0; border-radius: inherit; pointer-events: none;
                     background: linear-gradient(to bottom, rgba(0, 0, 0, var(--ink-top, 0)) 0%, rgba(0, 0, 0, var(--ink-knee-a, 0)) var(--ink-knee, 80%), rgba(0, 0, 0, var(--ink-bot, 0)) 100%); }
  .real .g.tall::before { background: linear-gradient(to bottom, rgba(0, 0, 0, var(--ink-top, 0)) 0%, rgba(0, 0, 0, var(--ink-knee-al, 0)) var(--ink-knee-l, 80%), rgba(0, 0, 0, var(--ink-bot, 0)) 100%); }
  .native .g::before { display: none; }
  .g > :global(*:not(canvas)) { position: relative; }

  /* —— 输入条 —— */
  .bar { display: flex; align-items: center; gap: 12px; padding: 0 12px 0 22px; }
  .lead { flex: none; width: 24px; height: 24px; display: grid; place-items: center; color: var(--i-label2); will-change: transform; }
  .busy .lead { opacity: .45; }
  .ch { font-family: var(--cv-mono); font-weight: 600; font-size: 19px; line-height: 1; color: var(--i-label); }
  .in { flex: 1; min-width: 60px; height: 100%; border: 0; outline: 0; background: none; font: inherit; font-size: 20px; letter-spacing: -.3px; color: var(--i-label); caret-color: var(--i-label);
        user-select: text; -webkit-user-select: text; }
  .in::placeholder { color: var(--i-label3); }
  .chips { flex: 0 1 auto; display: flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; }
  .chip { flex: 0 1 auto; min-width: 0; display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 12px; border-radius: 16px; background: var(--sel); font-size: 15px; color: var(--i-label); white-space: nowrap; }
  .chip span { overflow: hidden; text-overflow: ellipsis; max-width: 170px; }
  .chip.head { flex: none; background: var(--i-accent); color: var(--i-on-accent); font-weight: 600; }
  .prog { flex: none; display: flex; gap: 4px; padding: 0 12px; }
  .prog i { width: 16px; height: 3px; border-radius: 2px; background: var(--i-label4); }
  .prog i.on { background: var(--i-label); }
  .legend { flex: none; display: flex; gap: 2px; }
  .pfx { width: 32px; height: 32px; display: grid; place-items: center; border: 0; padding: 0; border-radius: 10px; background: none; cursor: pointer;
         font-family: var(--cv-mono); font-size: 15px; font-weight: 500; color: var(--i-label3); }
  .pfx:hover { color: var(--i-label2); background: var(--sel); }
  .pfx.on { color: var(--i-on-accent); background: var(--i-accent); font-weight: 600; }

  /* —— 结果 —— */
  .pcard { display: flex; flex-direction: column; min-height: 0; }
  .list { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: none;
          -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 28px), transparent); mask-image: linear-gradient(to bottom, #000 calc(100% - 28px), transparent); }
  .list::-webkit-scrollbar { display: none; }
  .inner { position: relative; padding: 8px 8px 12px; }
  .pad { position: absolute; left: 8px; right: 8px; top: 0; height: 56px; border-radius: 14px; background: var(--sel); opacity: 0; pointer-events: none; will-change: transform, height, opacity; }
  /* 小标题和行里的标志左缘对在一条线上（8 + 12） */
  .gh { height: 32px; padding: 12px 12px 0; font-size: 12px; line-height: 16px; font-weight: 600; letter-spacing: .02em; color: var(--i-label3); }
  .grp:first-of-type .gh { height: 28px; padding-top: 8px; }
  .row { position: relative; display: flex; align-items: center; gap: 12px; min-height: 44px; padding: 9px 12px; border-radius: 14px; cursor: pointer; -webkit-tap-highlight-color: transparent; outline: 0; }
  .row.more { min-height: 36px; padding-top: 6px; padding-bottom: 6px; }
  .hint { padding: 28px 16px; font-size: 13px; line-height: 18px; color: var(--i-label3); text-align: center; }
  .ctxc { display: flex; align-items: flex-start; gap: 10px; margin: 2px 0 4px; padding: 10px 8px 10px 12px; border-radius: 14px; background: var(--sel); color: var(--i-label2); }
  .ctxc :global(.pi) { margin-top: 1px; }
  .ctxt { flex: 1; min-width: 0; font-size: 13px; line-height: 18px; color: var(--i-label); display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
  .ctxt.mono { font-family: var(--cv-mono); font-size: 12.5px; }
  .ctxx { flex: none; width: 24px; height: 24px; display: grid; place-items: center; border: 0; padding: 0; border-radius: 8px; background: none; color: var(--i-label3); cursor: pointer; }
  .ctxx:hover { background: var(--sel); color: var(--i-label); }

  .foot { flex: none; display: flex; align-items: center; gap: 12px; height: 40px; padding: 0 20px 4px; }
  .rcpt { flex: 1; min-width: 0; }
  .rc { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; font-size: 13px; line-height: 18px; color: var(--i-label); will-change: transform, opacity; }
  .rc.err { color: var(--c-err-ink); }
  .rct { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .rbtn { flex: none; height: 24px; margin-left: 6px; padding: 0 10px; border: 0; border-radius: 12px; background: var(--sel); font: inherit; font-size: 12px; font-weight: 600; color: var(--i-label); cursor: pointer; }
  .rbtn + .rbtn { margin-left: 0; }
  .rbtn:hover { background: var(--i-fill1); }
  .hints { flex: none; display: flex; align-items: center; gap: 16px; font-size: 12px; line-height: 16px; color: var(--i-label3); max-width: 64%; }
  .hints span { display: inline-flex; align-items: baseline; gap: 6px; white-space: nowrap; min-width: 0; overflow: hidden; }
  .hints .pri { color: var(--i-label2); }
  kbd { flex: none; font-family: var(--cv-mono); font-size: 11.5px; color: var(--i-label2); }

  /* —— 手机：结果铺满，范围一排，输入条在最底下 —— */
  .phone .bento { left: 8px; right: 8px; top: calc(var(--sat, 0px) + 54px); bottom: calc(var(--sab, 0px) + 8px); width: auto; margin: 0; display: flex; flex-direction: column; gap: 8px; }
  .phone .t-list { order: 1; flex: 1; height: auto; min-height: 0; }
  .phone .prail { order: 2; }
  .phone .t-bar { order: 3; flex: none; height: 56px; }
  .phone .bar { padding: 0 18px; }
  .phone .in { font-size: 18px; }
  .phone .pad { display: none; }
  .phone .inner { padding: 0 8px 8px; }
  .phone .row { min-height: 52px; }
  .phone .foot { height: auto; min-height: 8px; padding: 0 20px; }
  .phone .rc { padding: 4px 0 12px; }
  .pgrab { flex: none; height: 20px; border: 0; padding: 0; background: none; display: grid; place-items: center; touch-action: none; cursor: grab; }
  .pgrab i, .grabi { width: 36px; height: 4px; border-radius: 2px; background: var(--i-label4); }
  .grabi { display: block; margin: 8px auto 0; }
  .prail { flex: none; display: flex; gap: 6px; overflow-x: auto; scrollbar-width: none; opacity: 0; will-change: transform; }
  .prail::-webkit-scrollbar { display: none; }
  .ps { flex: none; display: inline-flex; align-items: center; gap: 6px; height: 36px; padding: 0 14px 0 12px; border: 0; border-radius: 18px; font: inherit; font-size: 13px; color: var(--i-label2);
        background: var(--nc-bg); -webkit-backdrop-filter: blur(20px) saturate(1.6); backdrop-filter: blur(20px) saturate(1.6); -webkit-tap-highlight-color: transparent; }
  .solid .ps { -webkit-backdrop-filter: none; backdrop-filter: none; }
  .ps .ch { font-size: 14px; color: inherit; }
  .ps.on { background: var(--i-accent); color: var(--i-on-accent); font-weight: 600; -webkit-backdrop-filter: none; backdrop-filter: none; }
  .shdim { position: absolute; inset: 0; z-index: 4; border: 0; padding: 0; border-radius: 22px; background: rgba(0, 0, 0, .32); opacity: 0; }
  .t-sheet { position: absolute; z-index: 5; left: 0; right: 0; bottom: 0; }
  .t-sheet .g { height: auto; padding-bottom: 8px; }
</style>
