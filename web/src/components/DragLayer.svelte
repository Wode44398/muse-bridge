<script>
  // 全 app 唯一一层「手里那一叠」。挂在 App 根部（不在任何带 transform 的容器里），position:fixed 恒以视口为准——
  // 工作空间页整页拖、工作台侧栏里拖、拖着走去 Claude 会话页，画的都是这同一叠，不会随宿主换坐标系。
  // pointer-events:none 是硬要求：命中判定走 elementFromPoint，东西挡在手指底下就永远只命中它自己。
  //
  // 怎么动（逐帧弹簧，参数是 11-28 手势稿里维护者调过四轮的那一套，设计稿 bridge build/bridge前端设计/workspace-redesign-demo/drag.js，一个数没改）：
  //   · 位置一律接近临界阻尼。领头那张用很硬的弹簧追手指 [8100, .8]：1000px/s 时落后约 18px，急停冲过约 1.5%。
  //   · 倾斜只是顺着横向速度的一点点（最多 ±4°），绕自身中心，不做摆锤。
  //   · 后面几张直接追领头那张（不串成一串）[(64 − 8(i−1))², .86]；数量角标、名字签按领头的角度刚性挂上，只差一点点时间。
  //   · 速度按最近 60ms 的位移 / 时间算再低通，不按逐帧差分（指针事件和画面帧不同步，逐帧差分会一帧 0、一帧双倍）。
  //   · 松手：每一张带着那一刻的速度换目标——落下 [560, .9] 飞进落点、越近越小；放回 [440, .82] 各回各的空位，落定才算完。没有地面影子。
  //   · 起拖是「接过一个已经浮起来的物件」：每一张从调用方给的矩形接手（dragLive.rects），不再另播一遍抬起。
  // 手指位置、落点的吸附、松手后的去向都从 dragLive 读（非响应式），这里每帧只写 transform / opacity。
  // 配色中性：强调只有墨（这一层压在四个分页任何一页上，不带哪一家的颜色）。
  import { untrack } from 'svelte';
  import { drag, dragLive, dndToast, dragShown, CARD_SIZE } from '../lib/dragdrop.svelte.js';
  import { tr } from '../lib/i18n.js';
  import { ui } from '../lib/state.svelte.js';
  import { fileIcon, folderIcon } from '../lib/fileIcons.js';
  import M from '../lib/files/wsMotion.js';
  import './files/wsInk.css';
  import './files/wsThumb.css';

  const SLOT = [[0, 0, 0], [-16, 5, -11], [16, 9, 10]];
  const slotOf = (i) => SLOT[i] || [0, 4, 0];
  const LEAD = [8100, .8];
  const TAIL = (i) => [Math.pow(64 - 8 * (i - 1), 2), .86];
  const ease1 = (dt, tau) => 1 - Math.exp(-dt / tau);
  const bod = (x, y, s = 1) => ({ x, y, vx: 0, vy: 0, r: 0, vr: 0, s, vs: 0, o: 1 });
  const spr = M.step;
  const ctr = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
  const rectOf = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; };

  const SIZE = $derived(CARD_SIZE[drag.hold] || 64);
  const BOX = $derived(SIZE + 14);
  // 老调用方只给了名字 / 图标 / 缩略图（会话、项目、Studio 素材）：画成同一叠里的一张
  const legacyHtml = $derived(drag.isDir ? folderIcon({ size: SIZE }) : !drag.thumb && !drag.iconHtml ? fileIcon(drag.name, { size: SIZE }) : '');
  const labelText = $derived(drag.overLabel || (drag.count > 1 ? '' : drag.name));

  let cardEls = $state([]), badgeEl = $state(), labelEl = $state();
  let sim = null;

  function put(el, b) {
    if (!el) return;
    el.style.transform = `translate3d(${b.x.toFixed(2)}px, ${b.y.toFixed(2)}px, 0) translate(-50%, -50%) rotate(${b.r.toFixed(3)}deg) scale(${Math.max(0, b.s).toFixed(4)})`;
    el.style.opacity = M.clamp(b.o, 0, 1).toFixed(3);
  }
  // 第 i 张从哪儿接过来：给了矩形就从矩形（带图标的卡按图标大小算缩放；老调用方给的是整行，只取中心）
  function seed(i, lead) {
    const r = dragLive.rects[i], own = !!drag.cards[i]?.html;
    if (r) return { at: ctr(r), s: own ? M.clamp(r.w / SIZE, .25, 1.6) : .7, o: 1 };
    if (lead) return { at: { x: lead.x, y: lead.y }, s: .6, o: 0 };       // 不在屏上的：从领头那张底下冒出来
    return { at: { x: dragLive.x, y: dragLive.y }, s: .6, o: 1 };
  }
  function mk(i) {
    const lead = sim.cards[0]?.b || null, sd = seed(i, lead);
    const c = { b: bod(sd.at.x, sd.at.y, sd.s), wait: i ? .05 + (i - 1) * .034 : 0, ew: 0, landed: false, d0: null, s0: 1, f: 1 };
    c.b.o = sd.o;
    sim.cards.push(c);
    return c;
  }
  function start() {
    const half = BOX / 2, rest = drag.hold === 'cursor' ? { x: 22, y: 26 } : { x: 0, y: -44 };
    sim = { cards: [], rest, half, phase: 'drag', mode: '', endAt: 0, endT: null, svx: 0, svy: 0, hist: [[performance.now(), dragLive.x, dragLive.y]],
      off: { x: 0, y: 0, vx: 0, vy: 0 }, badge: null, label: null, done: false };
    const lead = mk(0).b;
    sim.off.x = lead.x - dragLive.x; sim.off.y = lead.y - dragLive.y;
    sim.badge = { b: bod(lead.x + half * .77, lead.y - half * .87, 0), wait: .14 };
    sim.label = { b: bod(lead.x, lead.y - half - 26, .7), wait: .1, text: '' };
    sim.label.b.o = 0;
    sim.loop = M.frame(tick);
  }
  function stop() { if (sim) { sim.done = true; sim.loop?.stop(); sim = null; } }

  function physStep(dt, hotC) {
    const lb = sim.cards[0].b, ending = sim.phase === 'end';
    if (!ending) {
      // 偏移：常态停在手指旁边；悬停落点时被吸过去一点
      let tx = sim.rest.x, ty = sim.rest.y;
      if (hotC) { tx += (hotC.x - (dragLive.x + sim.rest.x)) * dragLive.pull; ty += (hotC.y - (dragLive.y + sim.rest.y)) * dragLive.pull; }
      spr(sim.off, 'x', 'vx', tx, 420, .9, dt); spr(sim.off, 'y', 'vy', ty, 420, .9, dt);
      // 倾斜：顺着横向速度，最多 4°，慢慢倾过去、慢慢回正
      spr(lb, 'r', 'vr', M.reduced ? 0 : M.clamp(-sim.svx * .0028, -4, 4), 324, .82, dt);
      spr(lb, 's', 'vs', dragLive.hotScale, 520, .8, dt);
      spr(lb, 'x', 'vx', dragLive.x + sim.off.x, LEAD[0], LEAD[1], dt);
      spr(lb, 'y', 'vy', dragLive.y + sim.off.y, LEAD[0], LEAD[1], dt);
    }
    for (let i = 0; i < sim.cards.length; i++) {
      const c = sim.cards[i], b = c.b;
      if (i === 0 && !ending) continue;
      if (c.wait > 0) { c.wait -= dt; continue; }       // 起拖时其余几张依次起飞
      let T;
      if (c.ew > 0) c.ew -= dt;
      if (i > 0 && (!ending || c.ew > 0)) {
        const [sx, sy, sr] = slotOf(i), [k, z] = TAIL(i);
        T = { x: lb.x + sx * lb.s, y: lb.y + sy * lb.s, s: lb.s, r: sr + lb.r, k, z, kr: 400, zr: .85, ks: 500, zs: .85, o: i >= 3 && !(ending && sim.mode === 'back') ? 0 : 1 };
      } else T = sim.endT(c, i);
      spr(b, 'x', 'vx', T.x, T.k, T.z, dt); spr(b, 'y', 'vy', T.y, T.k, T.z, dt);
      spr(b, 'r', 'vr', M.reduced ? 0 : T.r, T.kr, T.zr, dt);
      spr(b, 's', 'vs', T.s, T.ks, T.zs, dt);
      if (c.landed) b.o += (0 - b.o) * ease1(dt, .05);
      else if (T.omin != null) b.o = Math.min(b.o, T.omin);
      else b.o += (T.o - b.o) * ease1(dt, .08);
    }
    // 挂件跟着领头那张一起转（偏移量按它的角度旋转），只差一点点时间
    const rr = lb.r * Math.PI / 180, cs = Math.cos(rr), sn = Math.sin(rr), half = sim.half;
    const at2 = (ox, oy) => [lb.x + (ox * cs - oy * sn) * lb.s, lb.y + (ox * sn + oy * cs) * lb.s];
    const bd = sim.badge, many = drag.count > 1;
    if (bd.wait > 0) bd.wait -= dt;
    else {
      const [x, y] = at2(half * .77, -half * .87);
      spr(bd.b, 'x', 'vx', x, 6400, .9, dt); spr(bd.b, 'y', 'vy', y, 6400, .9, dt);
      bd.b.r = lb.r;
      spr(bd.b, 's', 'vs', ending || !many ? 0 : 1, 900, ending ? .95 : .6, dt);   // 出现时弹一下就停
    }
    const la = sim.label;
    if (la.wait > 0) la.wait -= dt;
    else {
      const [x, y] = at2(0, -half - 26 / Math.max(lb.s, .5));
      spr(la.b, 'x', 'vx', x, 3600, .88, dt); spr(la.b, 'y', 'vy', y, 3600, .88, dt);
      la.b.r = lb.r * .5;
      const show = !ending && !!labelText;
      spr(la.b, 's', 'vs', ending ? .8 : show ? 1 : .8, 600, .75, dt);
      la.b.o += ((show ? 1 : 0) - la.b.o) * ease1(dt, ending ? .04 : .07);
    }
  }
  // 松手后的去向。带着松手那一刻的速度出发，惯性不断。
  function beginEnd(end) {
    sim.phase = 'end'; sim.mode = end.mode; sim.endAt = performance.now();
    const hs = sim.hist, lastP = hs[hs.length - 1];
    let first = hs[0]; for (const s of hs) if (lastP[0] - s[0] <= 70 * M.scale) { first = s; break; }
    const dtv = (lastP[0] - first[0]) / 1000 / M.scale;
    let vx = dtv > .008 ? (lastP[1] - first[1]) / dtv : 0, vy = dtv > .008 ? (lastP[2] - first[2]) / dtv : 0;
    if (performance.now() - lastP[0] > 90 * M.scale && hs.length > 1) { vx = 0; vy = 0; }
    const vm = Math.hypot(vx, vy); if (vm > 3200) { vx *= 3200 / vm; vy *= 3200 / vm; }
    const lb = sim.cards[0].b;
    if (Math.hypot(lb.vx, lb.vy) < Math.hypot(vx, vy) * .5) { lb.vx = vx + sim.off.vx; lb.vy = vy + sim.off.vy; }
    sim.cards.forEach((c, k) => { c.ew = k * (end.mode === 'drop' ? .035 : .03); c.wait = Math.min(c.wait, 0); });
    if (end.mode === 'drop') {
      const P = { x: end.x, y: end.y }, endScale = end.scale ?? .2;
      // 落进某一点：越近越小（只减不增，冲过头也不会再变大），最后淡掉
      sim.endT = (c) => {
        const b = c.b, d = Math.hypot(P.x - b.x, P.y - b.y);
        if (c.d0 == null) { c.d0 = Math.max(d, 36); c.s0 = b.s; c.f = 1; }
        c.f = Math.min(c.f, M.clamp(d / c.d0, 0, 1));
        return { x: P.x, y: P.y, k: 560, z: .9, r: 0, kr: 400, zr: .9, s: endScale + (c.s0 - endScale) * c.f, ks: 1400, zs: 1, omin: M.clamp(c.f / .35, 0, 1) };
      };
    } else {
      // 放回去：每一份沿弹簧飞回自己的空位；原位不在了（翻走了、卸载了）就原地淡掉
      sim.endT = (c, i) => {
        const b = c.b;
        let r = null;
        try { r = dragLive.srcRect?.(i) || null; } catch {}
        if (!r) { c.landed = true; return { x: b.x, y: b.y, k: 200, z: 1, r: b.r, kr: 200, zr: 1, s: b.s * .9, ks: 200, zs: 1, o: 0 }; }
        const p = ctr(r), own = !!drag.cards[i]?.html;
        return { x: p.x, y: p.y, k: 440, z: .82, r: 0, kr: 400, zr: .88, s: own ? M.clamp(r.w / SIZE, .25, 1.6) : .72, ks: 480, zs: .85, o: 1 };
      };
    }
  }
  function checkEnd() {
    let alive = false;
    sim.cards.forEach((c, i) => {
      const b = c.b;
      if (sim.mode === 'back' && !c.landed && c.ew <= 0 && c.wait <= 0) {
        const T = sim.endT(c, i);
        if (c.landed || (Math.hypot(T.x - b.x, T.y - b.y) < 10 && Math.hypot(b.vx, b.vy) < 500)) { c.landed = true; try { dragLive.onLand?.(i); } catch {} }
      }
      if (b.o > .02) alive = true;
    });
    if (alive && performance.now() - sim.endAt < 1800 * M.scale) return;
    const end = dragLive.end;
    sim.done = true;
    end?.done();
  }
  function tick(dt) {
    if (!sim || sim.done) return false;
    while (sim.cards.length < drag.cards.length) mk(sim.cards.length);   // 拖着的时候又拎进来一份
    let hotC = null;
    if (sim.phase === 'drag') {
      const now = performance.now(), px = dragLive.x, py = dragLive.y;
      sim.hist.push([now, px, py]);
      while (sim.hist.length > 2 && now - sim.hist[0][0] > 140 * M.scale) sim.hist.shift();
      let o0 = sim.hist[0]; for (const p of sim.hist) if (now - p[0] <= 60 * M.scale) { o0 = p; break; }
      const span = (now - o0[0]) / 1000 / M.scale;
      const vx = span > .012 ? (px - o0[1]) / span : 0, vy = span > .012 ? (py - o0[2]) / span : 0;
      const k = ease1(dt, .05);
      sim.svx += (vx - sim.svx) * k; sim.svy += (vy - sim.svy) * k;
      const he = dragLive.hotEl;
      if (he?.isConnected) hotC = ctr(rectOf(he));
      if (dragLive.end) beginEnd(dragLive.end);
    } else {
      sim.svx *= 1 - ease1(dt, .08); sim.svy *= 1 - ease1(dt, .08);
    }
    const n = Math.max(1, Math.ceil(dt / .004)), hs = dt / n;
    for (let i = 0; i < n; i++) physStep(hs, hotC);
    sim.cards.forEach((c, i) => put(cardEls[i], c.b));
    put(badgeEl, sim.badge.b);
    put(labelEl, sim.label.b);
    if (sim.phase === 'end') checkEnd();
    return !sim?.done;
  }
  // 先不露面（lazy）的拖拽：手指真挪开才开画，从拖源原位接过来
  const shown = $derived(dragShown());
  $effect(() => {
    if (!shown) return;
    untrack(start);
    return stop;
  });
</script>

{#if shown}
  <div class="dnd-layer wsk" class:dark={ui.theme !== 'light'} aria-hidden="true">
    {#each drag.cards as c, i (c.id)}
      <div class="dnd-gc" bind:this={cardEls[i]} style:z-index={20 - Math.min(i, 19)} style:opacity="0">
        <div class="dnd-gi" style:width="{BOX}px" style:height="{BOX}px">
          {#if c.html}
            {@html c.html}
          {:else if drag.thumb}
            <img class="dnd-th" src={drag.thumb} alt="" draggable="false" style:width="{SIZE - 8}px" style:height="{SIZE - 8}px" />
          {:else if legacyHtml}
            {@html legacyHtml}
          {:else}
            <span class="dnd-chip" style:width="{SIZE - 12}px" style:height="{SIZE - 12}px">{@html drag.iconHtml}</span>
          {/if}
        </div>
      </div>
    {/each}
    <div class="dnd-count" bind:this={badgeEl} style:opacity="0">{drag.count}</div>
    <div class="dnd-lab" class:go={!!drag.overKey} bind:this={labelEl} style:opacity="0">{labelText}</div>
    {#if drag.springKey && !drag.phase}
      <!-- 鼠标悬停打开文件夹的倒计时：一圈画满＝这个文件夹要打开了（跟着手指，不进弹簧） -->
      <svg class="dnd-spring" viewBox="0 0 24 24" style="left:{drag.x}px; top:{drag.y}px; --spring-ms:{drag.springMs}ms"><circle cx="12" cy="12" r="9.5" /></svg>
    {/if}
  </div>
{/if}

<!-- 落地反馈：结局常常发生在拖源已经卸载的页面上，只能由本层端出来 -->
{#if dndToast.msg}
  <div class="dnd-toast" aria-live="polite">{tr(dndToast.msg)}</div>
{/if}

<style>
  /* 零尺寸、只当坐标原点：铺满全屏的空层会让安卓 WebView 合成器把它底下的触摸判成不可取消（另一根手指落下时浏览器自己滚、
     页面拦不住），见 files/panel/panel.css 的 .ws-dim。里面每一张都用 transform 摆到视口坐标上，不依赖这一层的尺寸 */
  .dnd-layer { position: fixed; left: 0; top: 0; width: 0; height: 0; overflow: visible; z-index: 4000; pointer-events: none; }
  .dnd-gc, .dnd-count, .dnd-lab { position: absolute; left: 0; top: 0; will-change: transform, opacity; }
  .dnd-gi { display: grid; place-items: center; }
  .dnd-th { object-fit: cover; border-radius: 12px; box-shadow: 0 0 0 .5px var(--glass-edge), 0 6px 16px var(--lift-shadow); }
  .dnd-chip { display: grid; place-items: center; border-radius: 14px; background: var(--raise); color: var(--tx); box-shadow: 0 0 0 .5px var(--glass-edge), 0 6px 16px var(--lift-shadow); }
  .dnd-chip :global(svg) { width: 46%; height: 46%; }
  .dnd-count { min-width: 24px; height: 24px; padding: 0 7px; border-radius: 12px; background: var(--accent); color: var(--on-accent); z-index: 30;
    font: 700 13px/1 var(--ws-sans); display: grid; place-items: center; box-shadow: 0 0 0 2px var(--bg), 0 3px 10px var(--lift-shadow); font-variant-numeric: tabular-nums; }
  .dnd-lab { z-index: 31; white-space: nowrap; font: 600 12px/1.3 var(--ws-sans); padding: 5px 11px; border-radius: 999px; background: var(--raise); color: var(--tx);
    box-shadow: 0 4px 14px var(--lift-shadow), 0 0 0 .5px var(--glass-edge); max-width: min(240px, 70vw); overflow: hidden; text-overflow: ellipsis; transition: background .16s, color .16s; }
  .dnd-lab.go { background: var(--accent); color: var(--on-accent); }
  .dnd-lab:empty { visibility: hidden; }

  /* 悬停打开的倒计时环：stroke-dashoffset 从整圈走到 0，时长与 SPRING_MS 同步 */
  .dnd-spring { position: absolute; width: 22px; height: 22px; margin: 16px 0 0 14px; transform: rotate(-90deg); z-index: 32; }
  .dnd-spring circle { fill: var(--raise); stroke: var(--tx); stroke-width: 2.6; stroke-linecap: round;
    stroke-dasharray: 59.7; stroke-dashoffset: 59.7; animation: dndSpring var(--spring-ms, 650ms) linear forwards; }
  @keyframes dndSpring { to { stroke-dashoffset: 0; } }

  .dnd-toast {
    position: fixed; left: 50%; bottom: calc(var(--sab, 0px) + 92px); transform: translateX(-50%);
    z-index: 4001; pointer-events: none; max-width: 82vw;
    padding: 9px 16px; border-radius: 22px; background: rgba(20, 20, 22, .88); color: #fff;
    font: 500 13px/1.4 -apple-system, 'Segoe UI', 'Microsoft YaHei UI', sans-serif;
    box-shadow: 0 8px 26px rgba(0, 0, 0, .3); text-align: center;
    animation: dndToastIn .2s cubic-bezier(.2, .9, .3, 1.2);
  }
  @keyframes dndToastIn { from { opacity: 0; transform: translate(-50%, 10px); } }
</style>
