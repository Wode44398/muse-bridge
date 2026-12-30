<script>
  // 协作通览的预览页（只给施工时对照样稿用，不进正式构建）：一块和正式版主页同样摆法的舞台——静态底图、右上账户胶囊、
  // 底部 Dock（替身，玻璃是真的）——上面挂正式版的 CollabHome。数据是真的协作 store，经调试口喂回放台的夹具（stage.js）。
  // 地址参数：scene=none|idle|offline|busy|needs|vacant|seen-head|empty-group|act-names|many|five|cols|gallery  theme=dark|light  wide=0|1（缺省按视口宽 ≥ 700）
  //           bare=1 不画控制条（截图用）  cards=1 加一排插件卡片的替身  lang=en 英文
  //           glass=0 不画玻璃（块退回磨砂，同没有 WebGPU 时）  live=1 底图换成一张每帧在动的画布（同流光这类动态壁纸的接法）
  //           native=1 在手机 App 的 WebView 里打开时（adb reverse + CDP 导航过去）：壁纸与块的玻璃交给原生画（lib/nativeHome、nh/CollabGL），页面透明
  // 块的玻璃要 WebGPU（WebKit 上没有就用 WebGL2）：内置的无头浏览器截不到，用同目录的 gpu-shot.mjs（有界面的 Edge）。
  // 表单与菜单是正式版的（GoalSheet / GroupSheet / menus.js）：预览页没有服务端，它们发出去的请求都落空，能看的是样子与挂法。
  // 控制台 / 无头驱动：window.__pv（见 onMount）。
  // i18n-ignore-file（开发专用页）
  import { onMount } from 'svelte';
  import CollabHome from '../../../src/components/collab/CollabHome.svelte';
  import { liveSource } from '../../../src/components/collab/wiring.js';
  import { builtinHomeIcon, builtinIconFit } from '../../../src/lib/homeLayout.svelte.js';
  import { ui } from '../../../src/lib/state.svelte.js';
  import { KEY } from '../../collab-qa/make.mjs';
  import { dbg, SCENES, load, act, play, stopPlay } from './stage.js';
  import { NATIVE_BG, glass } from '../../../src/components/collab/glass/engine.svelte.js';
  import { GLASS_OK } from '../../../src/lib/figmaHomeGlass.svelte.js';
  import { NH_AVAIL, nhActive, nhRun, nhSend, nhHomeShown } from '../../../src/lib/nativeHome.svelte.js';

  const q = new URLSearchParams(location.search);
  const scene0 = SCENES[q.get('scene')] ? q.get('scene') : 'busy';
  let scene = $state(scene0);
  let dark = $state(q.get('theme') !== 'light');
  let vw = $state(innerWidth);
  let wideOver = $state(q.get('wide') === '1' ? true : q.get('wide') === '0' ? false : null);
  const wide = $derived(wideOver ?? vw >= 700);
  let cards = $state(q.get('cards') === '1');
  const bare = q.get('bare') === '1';
  let playing = $state(false), beat = $state('');
  load(scene0);

  // 块的玻璃从哪取壁纸：静态底图给地址与那张 <img> 的矩形；live=1 时是一张每帧在画的画布，画完当场分给订阅方（同主页的流光壁纸）
  const glassOn = q.get('glass') !== '0' && GLASS_OK;
  const live = q.get('live') === '1';
  let wpImg = $state(), liveCv = $state();
  const subs = new Set();
  const wpUrl = $derived(new URL(dark ? './backdrop-dark.jpg' : './backdrop-light.jpg', location.href).href);
  const native = q.get('native') === '1' && NH_AVAIL;
  const bg = $derived(native ? NATIVE_BG : !glassOn ? null : live
    ? { kind: 'live', subscribe(fn) { subs.add(fn); return () => subs.delete(fn); } }
    : { kind: 'image', url: wpUrl, box: () => wpImg?.getBoundingClientRect() });
  $effect(() => {
    const cv = liveCv;
    if (!cv) return;
    let raf = 0;
    const g = cv.getContext('2d');
    const draw = (tm) => {
      const W = cv.width = Math.round(innerWidth * 0.5), H = cv.height = Math.round(innerHeight * 0.5), k = tm / 1000;
      g.fillStyle = dark ? '#0b0f18' : '#d9dbd6'; g.fillRect(0, 0, W, H);
      for (let i = 0; i < 7; i++) {
        const x = W * (0.5 + 0.42 * Math.sin(k * (0.21 + i * 0.05) + i * 1.7)), y = H * (0.5 + 0.42 * Math.cos(k * (0.17 + i * 0.04) + i * 2.3)), r = Math.min(W, H) * (0.22 + 0.05 * i);
        const gr = g.createRadialGradient(x, y, 0, x, y, r);
        gr.addColorStop(0, `hsla(${(i * 47 + k * 9) % 360}, 70%, ${dark ? 46 : 62}%, .85)`); gr.addColorStop(1, 'hsla(0, 0%, 0%, 0)');
        g.fillStyle = gr; g.fillRect(0, 0, W, H);
      }
      const box = cv.getBoundingClientRect();
      for (const f of subs) f(cv, box);
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  });
  // 详情卡上的看板摘要：预览页没有服务端，给一份样例。
  // boardMs=<毫秒>：看板请求多久回来（缺省 300）。__pv.bumpBoard()：升一次看板版本——第 1 版是空看板（没有计划与决定），
  // 第 2 版起是下面这份；升完马上点开详情，复现「缓存里是旧的 / 没有，打开时才取到、内容变长」（12-11 维护者录屏里的第二截）
  const boardMs = Math.max(0, +(q.get('boardMs') ?? 300) || 0);
  let boardV = $state(q.get('boardV') === '1' ? 1 : 2);
  const BOARD ={ plan: ['# 登录页重做', '- [x] 梳理现有报错路径', '- [x] 令牌刷新改成单飞', '- [ ] 表单校验与无障碍', '- [ ] 端到端回归', '- [ ] 发版说明'].join('\n'), decisions: [{ at: Date.now() - 6 * 60000, by: 'claude', text: '刷新令牌失败时不再静默重试三次，改成一次失败就回登录页并保留输入；埋点先不加。' }] };

  // 数据来源就是正式版的那一份，只把「打开会话」换成记账（预览页没有分页可进）
  let opened = $state([]);
  // 「没连上」（offline）：数据层的调试口一 load 就算连上了，这里把 on 压成假——画面就是冷启动靠缓存先画出名字的那一小段（没有「＋」）
  const source = { ...liveSource, get on() { return scene !== 'offline' && liveSource.on; }, get now() { return liveSource.now; }, board: () => { const v = boardV; return new Promise((r) => setTimeout(() => r({ board: v === 1 ? { plan: '', decisions: [] } : BOARD }), boardMs)); }, boardRev: () => boardV, open: (o) => { opened.push({ agent: o.agent, sessionId: o.sessionId, from: o.from ? o.from.className : null, inRow: !!o.from?.closest?.('.ov [data-sid]'), radius: o.radius }); return Promise.resolve(true); } };

  const DOCK = [['claude', 'Claude Code'], ['chatgpt', 'Codex'], ['agy', 'Antigravity'], ['harness', 'dimensio'], ['studio', 'Media Studio']];
  // 点 Dock 上的一家：当成它在某个工作空间里开始了一条会话，看那一滴从图标飞进它的工作空间（同样稿）
  const DEMO_RUN = {
    claude: ['claude', KEY.bb, '排查登录页报错', ['read', 'auth-error.log'], ['edit', 'auth.mjs'], '令牌过期未刷新，已修复'],
    chatgpt: ['codex', KEY.mr, '复查最近一次改动', ['read', 'git diff'], ['shell', 'npm test'], '复查完成，2 条建议'],
    agy: ['agy', KEY.tmp, '分析录屏中的卡顿', ['view', '录屏.mp4'], ['plan', '整理时间点'], '发现 3 处卡顿'],
    harness: ['dimensio', KEY.bb, '批量重命名 40 个文件', ['search', '文件列表'], ['edit', '第 26 / 40 个'], '40 个文件已重命名'],
  };
  function dockTap(key) {
    const R = DEMO_RUN[key];
    if (!R || playing) return;
    const r = act.startLoose(R[1], R[0], R[2], ...R[3]);
    setTimeout(() => act.setStep(r, ...R[4]), 3200);
    setTimeout(() => act.finish(r, R[5]), 6800);
  }
  function pickScene(k) { stopPlay(); playing = false; beat = ''; ui.screen = 'home'; scene = k; load(k); }
  function runPlay() {
    if (playing) { pickScene('idle'); return; }
    scene = ''; playing = true;
    const p = play({ onBeat: (text) => { beat = text; }, onUi: (u) => { if (u.screen) ui.screen = u.screen; } });
    p.done.then(() => { if (playing) { playing = false; beat = ''; ui.screen = 'home'; } });
  }

  // 原生壁纸：接管、逐帧、场景
  $effect(() => {
    if (!native) return;
    nhActive(true); nhHomeShown(true);
    nhSend({ dpr: devicePixelRatio || 1, theme: dark ? 'dark' : 'light', instant: true, clock: false, sky: -1, parallax: false, parallaxAmp: 0.55 });
    nhRun(true);
  });
  onMount(() => {
    const onR = () => { vw = innerWidth; };
    addEventListener('resize', onR);
    window.__pv = {
      dbg, act, ui, KEY,
      get opened() { return opened; },
      scene: pickScene, play: runPlay, dockTap,
      bumpBoard() { boardV++; return boardV; },
      set(o) { if ('dark' in o) dark = !!o.dark; if ('wide' in o) wideOver = o.wide; if ('cards' in o) cards = !!o.cards; },
    };
    return () => removeEventListener('resize', onR);
  });
</script>

<div class="stage" class:dark class:wide class:home={native} class:nh={native}>
  <div class="wp" style:background-image={dark ? 'url("./backdrop-dark.jpg"), radial-gradient(120% 90% at 50% 34%, #1b2436, #080a0f 78%)' : 'url("./backdrop-light.jpg"), linear-gradient(#c9ced2, #e4e1da 62%, #d2d0c9)'}></div>
  {#if live}<canvas class="wpi" bind:this={liveCv}></canvas>
  {:else}<img class="wpi" bind:this={wpImg} src={wpUrl} alt="" draggable="false" onerror={(e) => (e.currentTarget.style.display = 'none')} />{/if}
  <div class="veil"></div>
  <div class="pill" class:frost={!glassOn && !native}><i class="pg" use:glass={{ radius: 20, tone: 'clear', ink: 'block', shadow: true, z: 30, touch: 'parent', give: 0, flow: 0 }}></i><span>Admin</span></div>

  <div class="dock-wrap">
    <div class="mdock" class:frost={!glassOn && !native} role="toolbar" aria-label="分页" use:glass={{ radius: 30, tone: 'clear', ink: 'block', shadow: true, z: 5, touch: true, flow: 0 }}>
      {#each DOCK as [key, label] (key)}
        {@const fit = builtinIconFit(key)}
        <button type="button" class="ditem" data-entry={key} aria-label={label} onclick={() => dockTap(key)}>
          <span class="dw"><img class="dico" src={builtinHomeIcon(key, { light: !dark })} alt="" draggable="false" style:--k={fit.k ?? null} style:--dx={fit.x ?? null} style:--dy={fit.y ?? null} /></span>
        </button>
      {/each}
    </div>
  </div>

  {#if cards}
    <!-- 插件卡片那一排的替身：类名与摆位同 components/PluginHomeCards（通览要量它、贴在它上面） -->
    <section class="phc" style:bottom={wide ? '106px' : 'calc(max(10px, var(--sab, 0px)) + 92px)'}>
      <div class="phc-row"><div class="phc-card card" class:dark><b>号池</b><span>3 个账号可用</span></div></div>
    </section>
  {/if}

  <CollabHome {dark} {wide} bottom={wide ? '114px' : 'calc(max(10px, var(--sab, 0px)) + 98px)'} {source} {bg} veil={{ from: 0.52, a: 0.38 }} />
</div>

{#if !bare}
  <div class="bar">
    <div class="seg">{#each Object.entries(SCENES) as [k, label] (k)}<button type="button" class:on={scene === k} onclick={() => pickScene(k)}>{label}</button>{/each}</div>
    <div class="seg">
      <button type="button" class:on={playing} onclick={runPlay}>{playing ? '停止' : '播放剧本'}</button>
      <button type="button" class:on={dark} onclick={() => (dark = !dark)}>{dark ? '深色' : '浅色'}</button>
      <button type="button" class:on={wide} onclick={() => (wideOver = !wide)}>{wide ? '宽屏' : '手机'}</button>
      <button type="button" class:on={cards} onclick={() => (cards = !cards)}>插件卡片</button>
    </div>
    {#if beat}<div class="beat">{beat}{ui.screen !== 'home' ? `（在 ${ui.screen} 分页里）` : ''}</div>{/if}
    {#if opened.length}<div class="beat">打开：{opened.at(-1).agent} · {opened.at(-1).sessionId}</div>{/if}
  </div>
{/if}

<style>
  :global(html, body) { margin: 0; height: 100%; background: #0a0a0a; }
  .stage { position: fixed; inset: 0; overflow: hidden; background: #0a0a0a; }
  /* native=1：页面透明，露出 WebView 底下的原生壁纸；详情卡打开时这些跟着虚化淡掉（同 Home 的 --nh-under） */
  :global(html.nh-wall), :global(html.nh-wall body) { background: transparent !important; }
  .stage.nh { background: transparent; }
  .stage.nh .wp, .stage.nh .wpi, .stage.nh .veil { display: none; }
  .stage.nh .pill, .stage.nh .ditem, .stage.nh :global(.ov) { opacity: var(--nh-under, 1); }
  /* 静态底图：构建时可以给两张图（落成产物目录里的 backdrop-dark.jpg / backdrop-light.jpg），没给就是渐变 */
  .wp { position: absolute; inset: 0; background-position: center; background-size: cover; background-repeat: no-repeat; }
  .wpi { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; pointer-events: none; }
  .veil { position: absolute; inset: 0; pointer-events: none; background: radial-gradient(125% 95% at 50% 42%, rgba(0, 0, 0, 0) 52%, rgba(0, 0, 0, .38) 100%); }

  /* 磨砂退路（正式版没有 WebGPU 时 Dock 与胶囊的样子） */
  .frost { -webkit-backdrop-filter: blur(9px) saturate(1.25); backdrop-filter: blur(9px) saturate(1.25); background: rgba(255, 255, 255, .05);
           border: 1px solid rgba(255, 255, 255, .22);
           box-shadow: inset 0 1px 1px rgba(255, 255, 255, .32), inset 0 -2px 3px rgba(0, 0, 0, .12), 0 6px 18px rgba(0, 0, 0, .18); }
  .pill { position: absolute; z-index: 30; top: calc(var(--sat, 0px) + 16px); right: 16px; height: 40px; padding: 0 16px; border-radius: 20px; display: grid; place-items: center;
          color: #fff; font-family: var(--sans); font-size: 14px; font-weight: 600; letter-spacing: .02em; text-shadow: 0 1px 3px rgba(0, 0, 0, .35); box-sizing: border-box; }
  .stage:not(.dark) .pill { color: rgba(29, 27, 24, .86); text-shadow: none; }

  /* Dock：几何同 components/Home.svelte */
  .dock-wrap { position: fixed; left: 0; right: 0; bottom: calc(max(10px, var(--sab, 0px)) + 8px); z-index: 6; display: flex; justify-content: center; padding: 0 12px; pointer-events: none; }
  .wide .dock-wrap { bottom: 22px; }
  .pg { position: absolute; inset: 0; border-radius: inherit; isolation: isolate; pointer-events: none; }
  .pill span { position: relative; }
  .mdock { isolation: isolate; pointer-events: auto; position: relative; display: flex; align-items: center; gap: 6px; height: 70px; padding: 0 12px; border-radius: 30px; box-sizing: border-box; }
  .wide .mdock { gap: 10px; padding: 0 16px; }
  .ditem { position: relative; flex: none; width: 54px; height: 54px; display: grid; place-items: center; border: 0; padding: 0; background: none; cursor: pointer; }
  .dw { position: relative; display: grid; place-items: center; width: 100%; height: 100%; }
  .dico { --vt: 78px; width: calc(var(--vt) * var(--k, .55)); height: calc(var(--vt) * var(--k, .55)); flex: none; object-fit: contain;
          translate: calc(var(--vt) * var(--dx, 0)) calc(var(--vt) * var(--dy, 0)); filter: drop-shadow(0 2px 6px rgba(0, 0, 0, .35)); }

  .phc { position: fixed; left: 0; right: 0; z-index: 6; pointer-events: none; font-family: var(--sans); }
  .phc-row { display: flex; justify-content: center; padding: 6px 18px 10px; }
  .phc-card { flex: 0 0 min(292px, calc(100vw - 48px)); display: flex; flex-direction: column; gap: 6px; padding: 13px 14px 12px; border-radius: 22px; color: #1d1b18; font-size: 13px;
              background: rgba(246, 246, 246, .62); -webkit-backdrop-filter: blur(14px) saturate(1.4); backdrop-filter: blur(14px) saturate(1.4);
              box-shadow: inset 0 1px 0 rgba(255, 255, 255, .55), 0 0 0 .5px rgba(0, 0, 0, .06), 0 8px 28px rgba(0, 0, 0, .16); }
  .phc-card.dark { color: #f1ece2; background: rgba(27, 27, 29, .58); box-shadow: inset 0 1px 0 rgba(255, 255, 255, .1), 0 0 0 .5px rgba(255, 255, 255, .08), 0 8px 28px rgba(0, 0, 0, .34); }
  .phc-card b { font-size: 15px; }

  .bar { position: fixed; z-index: 500; left: 8px; top: 8px; display: flex; flex-direction: column; gap: 6px; align-items: flex-start; font-family: var(--sans); }
  .seg { display: inline-flex; flex-wrap: wrap; max-width: calc(100vw - 140px); padding: 2px; border-radius: 14px; background: rgba(20, 20, 20, .72); }
  .seg button { height: 24px; padding: 0 9px; border: 0; border-radius: 12px; background: none; color: rgba(235, 231, 223, .62); font-size: 11.5px; cursor: pointer; white-space: nowrap; }
  .seg button.on { background: rgba(235, 231, 223, .92); color: #151412; font-weight: 600; }
  .beat { padding: 2px 9px; border-radius: 10px; background: rgba(20, 20, 20, .72); color: rgba(235, 231, 223, .8); font-size: 11.5px; }
</style>
