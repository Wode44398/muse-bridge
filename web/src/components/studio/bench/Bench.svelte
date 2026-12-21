<script>
  // 工作台（方案 §13.3）：图像页打开一件 = 进工作台（盖在作品墙上；视频仍用 wall/Focus）。这里只做编排：
  //   宽于手机：左工具栏（Rail）｜中间画布（Canvas，铺满，只有画面）｜右列 = 版本卡（VerCard）+ 工具面板（Panel）；输入栏浮在画布下沿正中。
  //   手机：画面 → 版本条 → 工具面板（最高 30vh）→ 工具条 → 托盘 + 输入栏。
  //   右上胶囊的控件（CapCtl）挂进外壳给的节点；左上胶囊的作品名 / 第几版、左右胶囊要让开的宽度写进 bench store。
  // 等结果 / 显影 / 没成由真任务状态驱动：链上有一轮在跑 → 墨晕开停住；结果到了才显影；取消 / 失败墨退回去，画面、蒙版、
  // 输入栏里那句话都留着（输入栏已经空了就把那一轮的提示词放回去），失败留一格打叉的空样。
  // 打开：墙上那张原地飞进画布；返回 / Esc：飞回墙上原处（返回键由外壳的返回栈接，Esc 在这里接）。
  import { tick, untrack } from 'svelte';
  import { layout } from '../../../lib/layout.svelte.js';
  import { previewIsOpen } from '../../../lib/preview.svelte.js';
  import { providerLogo } from '../../../lib/providerLogos.js';
  import { studio, mediaSrc, modelsOf, currentModel, groupsOf, closeFocus, submit, benchRun, cancelJob, dropTurn, isActive } from '../../../modules/studio/media.svelte.js';
  import { layerCount } from '../../../modules/studio/layers.js';
  import { bench } from '../../../modules/studio/bench/store.svelte.js';
  import { bw, resetBench, clearStrokes, undoStroke } from '../../../modules/studio/bench/state.svelte.js';
  import { benchCaps, benchTools } from '../../../modules/studio/bench/caps.js';
  import { chainSlots, versOf, verOf, editSource, parentOf, opOf, ratioLabel, crumbTitle, isSvg } from '../../../modules/studio/bench/versions.js';
  import { brushPx, maskBlob, maskThumb, scaleStrokes, BRUSH_LEVELS } from '../../../modules/studio/bench/mask.js';
  import { RATIO_GUESS } from '../../../modules/studio/masonry.js';
  import { anim, quiet, inkTarget, seedOf, EOUT, EIN, SPRING_SOFT, ease } from '../wall/fx.js';
  import Canvas from './Canvas.svelte';
  import Rail from './Rail.svelte';
  import VerCard from './VerCard.svelte';
  import Panel from './Panel.svelte';
  import CapCtl from './CapCtl.svelte';
  import { toolName, opLabel } from './words.js';
  import './bench.css';

  let { active = false } = $props();

  const compact = $derived(layout.compact);
  const focusAsset = $derived(studio.focus?.page === 'image' ? studio.focus.asset || null : null);
  let open = $state(false), closing = $state(false);
  let root = $state(), cv = $state(), controls = $state();

  // —— 模型与工具 ——
  const models = $derived(modelsOf('image'));
  const model = $derived(currentModel('image'));
  const caps = $derived(benchCaps(model));
  const toolIds = $derived(benchTools(models));
  const tools = $derived(toolIds.map((id) => ({ id, label: toolName(id) })));
  const offs = $derived(toolIds.filter((id) => !caps[id]));
  $effect(() => { const ids = toolIds, cur = bw.tool; if (!ids.includes(cur)) bw.tool = ids[0] || ''; });
  // 换了个收不了蒙版的模型：画着的蒙版清掉
  $effect(() => { if (!caps.select) untrack(() => { if (bw.strokes.length) { bw.strokes = []; bw.undo = []; } }); });

  // —— 续改链 ——
  let frozen = null;              // 关的时候链已经清了（closeFocus 先另起了一条链）：飞回去那一下用关之前的样子
  let keep = null;                // 开着时随时记下的「关之前的样子」
  // 焦点一没（closeFocus 同步清了焦点和链）就改用关之前的样子，不等 closing 置位：
  // 模板先于下面那个调 end() 的 effect 重算，等 closing 的话中间有一拍链是空的，画框会按猜的比例变形
  const gone = $derived(open && !focusAsset && !!keep);
  const slots = $derived(gone ? keep.slots : closing && frozen ? frozen.slots : chainSlots(studio.views.image.turns));
  const vers = $derived(versOf(slots));
  const liveSlot = $derived(slots.findLast((s) => s.kind === 'live') || null);
  const liveJob = $derived(liveSlot?.turn?.jobId ? studio.jobs.find((j) => j.id === liveSlot.turn.jobId) || null : null);
  let shownId = $state('');
  const shown = $derived(verOf(slots, shownId) || (gone ? keep.shown : closing && frozen ? frozen.shown : null));
  const editSrc = $derived(editSource(shown));
  // 只在焦点还在这件上时记：closeFocus 同步清了链和焦点，之后这里不再覆盖
  $effect.pre(() => { const s = slots, v = shown; if (focusAsset && open && !closing) keep = { slots: s, shown: v }; });
  const parent = $derived(parentOf(slots, shown));
  let failOpen = $state(null);    // 版本卡里点开的那一格失败

  // 缺宽高的作品：图加载出来按真实像素
  let measured = $state({});
  const natOf = (a) => (a?.w > 0 && a?.h > 0 ? { w: a.w, h: a.h } : measured[a?.id] || null);
  const shownNat = $derived(natOf(shown?.asset) || { w: 1000, h: Math.round(1000 * RATIO_GUESS) });

  // —— 画幅预览：选了新比例，画框先按新比例长出来、原图留在正中；那一轮在跑时一直照它 ——
  let inkTurn = null, revealing = $state(false);
  let pendRatio = $state('');
  const ratioNow = $derived(pendRatio || (bw.tool === 'reframe' && caps.reframe ? bw.ratio : ''));
  const frame = $derived.by(() => {
    const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(ratioNow || '');
    if (!m || !shown) return null;
    const r = Number(m[1]) / Number(m[2]), long = Math.max(shownNat.w, shownNat.h);
    const w = r >= 1 ? long : Math.round(long * r), h = r >= 1 ? Math.round(long / r) : long;
    const k = Math.min(w / shownNat.w, h / shownNat.h), iw = shownNat.w * k / w, ih = shownNat.h * k / h;
    return { w, h, inner: { x: (1 - iw) / 2, y: (1 - ih) / 2, w: iw, h: ih } };
  });
  const nat = $derived(frame ? { w: frame.w, h: frame.h } : shownNat);

  const src = $derived(shown ? mediaSrc(shown.asset, 'preview') : '');
  const original = $derived(shown ? mediaSrc(shown.asset) : '');
  const job = $derived(shown?.asset?.jobId ? studio.jobs.find((j) => j.id === shown.asset.jobId) || null : null);
  const op = $derived(opOf(shown, job));
  const checker = $derived(!frame && (shown?.asset?.params?.background === 'transparent' || shown?.turn?.tool === 'cutout'));
  const sizeText = $derived(frame ? `${frame.w} × ${frame.h}  ·  ${ratioNow}` : shown ? `${nat.w} × ${nat.h}  ·  ${ratioLabel(nat.w, nat.h, shown.asset.params?.aspectRatio)}${op.k === 'upscale' && op.arg ? '  ·  ' + op.arg : ''}` : '');
  const compareSrc = $derived(bw.comparing && parent ? mediaSrc(parent.asset, 'preview') : '');
  const compareOriginal = $derived(compareSrc ? mediaSrc(parent.asset) : '');
  const busy = $derived(!!liveSlot || revealing);
  const drawing = $derived(bw.tool === 'select' && !!caps.select && !frame && !busy);

  // —— 留白：上面让出胶囊（顶上 sat + 10、高 44）、下面让出输入栏（桌面浮在画布下沿；手机在版面最下面另占一行）——
  let dockH = $state(160), sat = $state(0);
  function readVars() {
    const cf = root?.closest('.cf');
    if (!cf) return;
    const v = parseFloat(getComputedStyle(cf).getPropertyValue('--cf-dock-h'));
    if (v > 0 && Math.abs(v - dockH) > 1) dockH = v;
    const sv = parseFloat(getComputedStyle(cf).getPropertyValue('--sd-sat')) || 0;
    if (sv !== sat) sat = sv;
  }
  $effect(() => {
    if (!root) return;
    untrack(readVars);
    const cf = root.closest('.cf');
    if (!cf) return;
    const mo = new MutationObserver(readVars);
    mo.observe(cf, { attributes: true, attributeFilter: ['style'] });
    return () => mo.disconnect();
  });
  const pad = $derived(compact ? { t: sat + 54 + 26, b: 30, x: 20 } : { t: sat + 54 + 32, b: dockH + 30, x: 38 });

  // —— 和外壳、输入栏之间（bench store）——
  const RAIL = 68;
  const sideW = $derived(compact ? 0 : layout.expanded ? 312 : 284);
  $effect(() => {
    const on = open && !closing;
    bench.on = on;
    bench.railW = on && !compact && tools.length ? RAIL : 0;
    bench.sideW = on ? sideW : 0;
    bench.crumb = on ? { title: crumbTitle(slots), ver: shown?.n || 0 } : { title: '', ver: 0 };
  });
  $effect(() => {
    bench.mask = open && bw.strokes.length ? { n: bw.strokes.length, thumb: maskThumb(bw.strokes, shownNat.w, shownNat.h) } : null;
    bench.clearMask = open ? () => clearStrokes() : null;
    const j = liveJob;
    bench.halt = open && !revealing && j && isActive(j) && !j.uncancelable ? () => cancelJob(j.id) : null;
    bench.submit = open ? send : null;
  });
  $effect(() => () => Object.assign(bench, { on: false, railW: 0, sideW: 0, crumb: { title: '', ver: 0 }, mask: null, clearMask: null, halt: null, submit: null }));

  // 输入栏里发：画着蒙版 → 带蒙版按这一版改（benchRun）；否则照旧接着改这条链（submit）
  async function send(text) {
    if (!bw.strokes.length || !caps.select) return submit('image', text);
    const ver = shown, from = editSource(ver);
    if (!ver || !from) return { ok: false, error: '' };
    const dn = await dimsOf(from);
    if (!dn) return { ok: false, error: '' };
    // 笔画画在这一版的坐标上；改图对象是 SVG 的 PNG 预览时尺寸可能不同，按比例搬过去
    const strokes = scaleStrokes(bw.strokes, shownNat, dn);
    let blob;
    try { blob = await maskBlob(strokes, dn.w, dn.h); } catch { return { ok: false, error: '' }; }
    return benchRun('select', { asset: from, from: ver.asset.id, prompt: text, mask: { blob, strokes: bw.strokes.map((s) => ({ ...s })), nat: { ...shownNat } } });
  }
  async function dimsOf(a) {
    const n = natOf(a);
    if (n) return n;
    const img = new Image();
    img.src = mediaSrc(a);
    try { await img.decode(); } catch { return null; }
    return img.naturalWidth ? { w: img.naturalWidth, h: img.naturalHeight } : null;
  }
  // 工具面板的主键
  function run(tool, opts) {
    const ver = shown, from = editSource(ver);
    if (!ver || !from || busy) return Promise.resolve({ ok: false, error: '' });
    if (tool === 'reframe') pendRatio = opts.toolArg || bw.ratio;
    return benchRun(tool, { asset: from, from: ver.asset.id, ...opts }).then((r) => { if (!r.ok && tool === 'reframe') pendRatio = ''; return r; });
  }

  // —— 打开 / 换版本 / 显影 ——
  $effect(() => {
    const f = focusAsset;
    untrack(() => {
      if (!f) { if (open && !closing) end(); return; }
      if (!open || closing) { begin(f); return; }
      const v = verOf(slots, f.id);
      const id = v ? v.asset.id : f.id;
      if (id === shownId || revealing) return;
      // 在跑的那一轮出了结果：从墨里显影出来，显完才换过去
      if (inkTurn && inkTurn.state === 'done' && (inkTurn.assets || []).some((a) => a.id === f.id) && v) { reveal(v); return; }
      shownId = id;
    });
  });
  // 换了一版：画着的蒙版是画在上一版上的，清掉
  $effect(() => { const id = shownId; untrack(() => { if (bw.maskFor !== id) { bw.maskFor = id; bw.strokes = []; bw.undo = []; bw.comparing = false; } }); });

  async function reveal(v) {
    revealing = true;
    clearTimeout(doneTimer);
    const sameRatio = Math.abs(nat.w / nat.h - (natOf(v.asset)?.w || nat.w) / (natOf(v.asset)?.h || nat.h)) < 0.02;
    const url = mediaSrc(v.asset, 'preview');
    if (!sameRatio) { await cv?.inkBack(); shownId = v.asset.id; }
    else await cv?.inkReveal(url, () => { shownId = v.asset.id; pendRatio = ''; if (inkTurn?.tool === 'reframe') bw.ratio = ''; });
    pendRatio = '';
    if (inkTurn?.tool === 'reframe') bw.ratio = '';
    inkTurn = null;
    revealing = false;
  }

  // 链上的在跑那一轮：开始晕墨；它没了（完成 / 取消 / 失败 / 没发出去）各走各的
  let doneTimer = 0;
  $effect(() => {
    const L = liveSlot?.turn || null, on = open && !closing;
    untrack(() => {
      if (!on) return;
      if (L && L !== inkTurn) { inkTurn = L; startInk(L); return; }
      if (L || !inkTurn || revealing) return;
      const tn = inkTurn;
      if (tn.state === 'done') {
        // 结果马上会经焦点换过来（上面那个 effect 接手显影）；万一结果不在链上（被删了），别让墨一直盖着
        if (tn.tool === 'select') { bw.strokes = []; bw.undo = []; }
        clearTimeout(doneTimer);
        doneTimer = setTimeout(() => { if (inkTurn === tn && !revealing) { cv?.inkStop(); inkTurn = null; pendRatio = ''; } }, 4000);
        return;
      }
      // 没成：墨退回去；失败留一格空样并点开；输入栏空着就把那一轮的话放回去
      inkTurn = null; pendRatio = '';
      cv?.inkBack();
      if (tn.state === 'error') failOpen = compact ? null : tn;
      // 取消了的那一轮从链上拿掉（墨退回去就算没发生过）
      else if (tn.state === 'canceled') dropTurn(tn);
      if ((!tn.tool || tn.tool === 'select') && tn.prompt) studio.pendingText = { page: 'image', text: tn.prompt, ifEmpty: true };
    });
  });
  function startInk(tn) {
    const t0 = performance.now();
    const target = () => {
      const j = tn.jobId ? studio.jobs.find((x) => x.id === tn.jobId) : null;
      return j ? inkTarget(j) : Math.min(0.35, (performance.now() - t0) / 3000);
    };
    tick().then(() => cv?.inkStart({ seed: seedOf(tn.jobId || String(t0)), target, region: tn.region || null }));
  }

  // —— 进出 ——
  let lifted = null;              // 墙上那一格（飞的时候藏起来，关完放回来）
  let bgEl = $state();
  const tileOf = (id) => {
    const page = root?.closest('.sd-page') || document.querySelector('.studio-root .sd-page.on');
    return id && page ? page.querySelector(`.sw-tile[data-asset="${CSS.escape(id)}"]`) : null;
  };
  const onScreen = (r) => !!(r && r.width && r.bottom > 8 && r.top < innerHeight - 8 && r.right > 0 && r.left < innerWidth);
  let flyRect = null, under = $state('');
  function liftTile(id) {
    unlift();
    const cell = tileOf(id)?.closest('.sw-it');
    if (cell) { cell.style.visibility = 'hidden'; lifted = cell; }
  }
  function unlift() { if (lifted) { lifted.style.visibility = ''; lifted = null; } }

  function begin(f) {
    closing = false; frozen = null; keep = null;
    resetBench();
    failOpen = null; inkTurn = null; revealing = false; pendRatio = '';
    const tile = tileOf(f.id), img = tile?.querySelector('img');
    under = img?.complete && img.naturalWidth ? img.currentSrc || img.src : '';
    if (img?.naturalWidth && !(f.w > 0)) measured = { ...measured, [f.id]: { w: img.naturalWidth, h: img.naturalHeight } };
    const r = tile?.getBoundingClientRect();
    flyRect = onScreen(r) ? r : null;
    const v = verOf(chainSlots(studio.views.image.turns), f.id);
    shownId = v ? v.asset.id : f.id;
    open = true;
    tick().then(() => {
      if (!root) return;
      if (flyRect) liftTile(f.id);
      const still = quiet(root);
      // 底色、飞入、右列进场在同一帧里一起起：分两拍起的话，主线程一卡，先起的那段自己走远，后面的才跟上
      if (still) anim(bgEl, [{ opacity: 0 }, { opacity: 1 }], { d: 120, e: EOUT });
      else bgEl.style.opacity = '0';
      requestAnimationFrame(() => {
        if (!still && bgEl) { bgEl.style.opacity = ''; anim(bgEl, [{ opacity: 0 }, { opacity: 1 }], { d: 220, e: EOUT }); }
        cv?.redraw();
        if (!still) cv?.flyFrom(flyRect);
        if (!still) root.querySelectorAll('.bw-side > *, .bw-low > *').forEach((c, i) => anim(c, [{ opacity: 0, transform: compact ? 'translateY(10px)' : 'translateX(14px)' }, { opacity: 1, transform: 'none' }], { d: SPRING_SOFT.ms, e: ease(SPRING_SOFT), delay: 80 + i * 50, fill: 'backwards' }));
      });
    });
  }
  async function end() {
    if (!open || closing) return;
    frozen = keep || { slots: [], shown: null };
    closing = true;
    clearTimeout(doneTimer);
    cv?.inkStop();
    const id = frozen.shown?.asset?.id;
    const r0 = root?.getBoundingClientRect();
    // 外壳在同一轮更新里换回作品墙的版面（素材架原样回来、墙按新宽度当场重排）：等这一轮更新落完就能量到墙上那一格的终点。
    // 不等下一帧——外壳的胶囊这一刻已经开始动了，画面飞回、右列淡出要和它们同一刻起，
    // 隔几帧再起的话主线程一卡两边就错开
    await tick(); await tick();
    if (!closing) return;
    // 外壳把素材架放回来之后这一页变窄、右移：工作台钉在关之前的位置和大小上（它是要飞走的东西，不跟着重排）
    if (root && r0?.width) {
      root.style.width = r0.width + 'px'; root.style.height = r0.height + 'px'; root.style.right = 'auto'; root.style.bottom = 'auto';
      const r1 = root.getBoundingClientRect();
      root.style.transform = `translate(${r0.left - r1.left}px, ${r0.top - r1.top}px)`;
    }
    if (!quiet(root)) root.querySelectorAll('.bw-side, .bw-low, .bw-left').forEach((c) => anim(c, [{ opacity: 1 }, { opacity: 0 }], { d: 120, e: EIN, fill: 'forwards' }));
    const tile = tileOf(id);
    const to = tile?.getBoundingClientRect();
    const fly = onScreen(to);
    if (fly) liftTile(id); else unlift();
    if (!quiet(root)) {
      anim(bgEl, [{ opacity: 1 }, { opacity: 0 }], { d: 260, e: EIN, delay: 30, fill: 'forwards' });
      await cv?.flyTo(fly ? to : null);
    }
    if (!closing) return;
    unlift();
    open = false; closing = false; frozen = null; under = '';
    resetBench();
  }
  $effect(() => () => { unlift(); clearTimeout(doneTimer); });

  // —— 键盘：Esc 先收蒙版 / 失败卡，再关工作台；Ctrl / ⌘ + Z 撤销一笔；[ ] 换笔刷 ——
  function onKey(e) {
    if (!open || closing || !active || e.defaultPrevented || layerCount() || previewIsOpen()) return;
    const tg = e.target;
    if (tg?.isContentEditable || tg?.closest?.('input, textarea, [contenteditable]')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (bw.strokes.length) clearStrokes();
      else if (failOpen) failOpen = null;
      else closeFocus();
    } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
      if (undoStroke()) e.preventDefault();
    } else if ((e.key === '[' || e.key === ']') && bw.tool === 'select' && bw.selMode === 'brush') {
      bw.brush = Math.max(0, Math.min(BRUSH_LEVELS.length - 1, bw.brush + (e.key === ']' ? 1 : -1)));
    }
  }

  const logoOf = (a) => {
    const g = groupsOf('image').find((x) => x.provider?.id === a?.provider);
    return providerLogo(g?.provider || { preset: a?.dialect || a?.provider || '' }) || '';
  };
  function pickVer(v) { failOpen = null; if (v?.asset && v.asset.id !== shownId && !revealing) studio.focus = { page: 'image', asset: v.asset }; }
</script>

<svelte:window onkeydown={onKey} />

{#if open}
  <div class="bw" class:compact class:closing class:notools={!tools.length} bind:this={root} style="--bw-rail:{tools.length && !compact ? RAIL : 0}px;--bw-side:{sideW}px">
    <div class="bw-bg" bind:this={bgEl}></div>
    {#if !compact && tools.length}
      <div class="bw-left"><Rail {tools} value={bw.tool} {offs} onpick={(id) => (bw.tool = id)} /></div>
    {/if}
    <div class="bw-stage">
      <Canvas bind:this={cv} asset={shown?.asset} oncontextmenu={(e) => controls?.context(e)}
        {nat} inner={frame?.inner || null} {src} {original} {under} {checker} {compareSrc} {compareOriginal} {sizeText} opText={opLabel(op)} {pad}
        {drawing} mode={bw.selMode} brushW={brushPx(bw.brush, shownNat.w, shownNat.h)} locked={busy} {compact} paused={!active}
        onmeasure={(s, w, h) => { const a = shown?.asset; if (a && s === src && !(a.w > 0) && !measured[a.id]) measured = { ...measured, [a.id]: { w, h } }; }} />
    </div>
    {#if !compact}
      <div class="bw-side">
        <VerCard {slots} {shown} live={liveSlot} {failOpen} {logoOf} onpick={pickVer} onfail={(tn) => (failOpen = tn)} oncompare={(on) => (bw.comparing = on)} />
        {#if tools.length}
          <Panel tool={bw.tool} tools={toolIds} {caps} {model} {models} ver={shown} {editSrc} {busy} onrun={run} />
        {/if}
      </div>
    {:else}
      <div class="bw-low">
        <VerCard strip {slots} {shown} live={liveSlot} {failOpen} {logoOf} onpick={pickVer} onfail={(tn) => (failOpen = tn)} oncompare={(on) => (bw.comparing = on)} />
        {#if tools.length}
          <Panel compact tool={bw.tool} tools={toolIds} {caps} {model} {models} ver={shown} {editSrc} {busy} onrun={run} />
          <Rail strip {tools} value={bw.tool} {offs} onpick={(id) => (bw.tool = id)} />
        {/if}
      </div>
    {/if}
    <CapCtl bind:this={controls} ver={shown} {vers} {closing} />
  </div>
{/if}
