<script>
  // 主页账户卡里的内容（12-04 重排，样稿 bridge前端设计/account-card-expand-demo）。由 AccountCard 放进液滴菜单（ios27/MorphMenu）。
  //
  // 卡里只回答两件事：我是谁、连着哪台服务器；再给几个从主页出发的去处。不列任何分页的用量，也不写某一家的订阅档——
  // bridge 不只有 Claude 分页，有的服务器根本没开 Claude（用量回到各分页和各自的设置里看）。
  //   账户头（整块可点 → 设置 › 账户）：字母头像 · 名字 · 「身份 · 服务器」（App 里服务器前带档案的色点）· 右侧小箭头
  //   ──
  //   工作空间（手机主页上进工作空间只有这一处，排第一）
  //   扫码登录网页版（只在手机上：桌面浏览器拿摄像头对着另一块屏幕扫码不是正常用法）
  //   切换服务器（只在 App 里、存了不止一台服务器时；右侧写另有几台）
  //   ──
  //   设置
  // 写法照 iOS 27 kit 的 Menu，和 bridge 里所有液滴菜单同一套（MorphMenu 的 .mm-it：行内距 10 / 24 / 10 / 22、符号位 28、
  // 标签 17/20、分隔线 1px 左右各缩 24、按下底左右各缩 10 圆角 20）；图标是设置页那支线稿（lib/settingsIcons.js）；颜色只有墨和 kit 的灰。
  //
  // 入场：头部、每一行（分隔线跟着它下面那一行）各是一个独立合成层，按液滴的展开进度 c 依次淡入、从胶囊方向斜着落下——
  // 逐帧只改合成层的位移和透明度，不重画内容（手机 WebView 逐帧重光栅偶尔来不及，某一帧整块内容会空着）。
  // 卡里的东西本机都有，打开时不发任何请求。
  import { onMount } from 'svelte';
  import { me } from '../../lib/state.svelte.js';
  import { activeProfile, listProfiles, canSwitchServers, hostLabel } from '../../lib/serverProfiles.js';
  import { isOffline } from '../../lib/server.js';
  import { SI } from '../../lib/settingsIcons.js';
  import { t } from '../../lib/i18n.js';
  import '../ios27/ink.css';
  import { shownName as nameOf } from '../../lib/profile.svelte.js';

  // open：卡开着没有（每次打开时重读一次服务器档案）
  let { open = false, dark = false, onaction } = $props();
  let root = $state();

  const shownName = $derived(nameOf());
  const initial = $derived((shownName || '?').trim().charAt(0).toUpperCase());
  const role = $derived(me.kind === 'admin' ? t('管理员') : me.tier === 'pro' ? t('完全信任用户') : t('普通用户'));

  // 连着哪台服务器：App 里是当前档案（名字 + 它自己的颜色）；网页里是地址的主机名，本机打开的写「这台电脑」
  const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?)$/i;
  function serverOf() {
    if (canSwitchServers()) {
      const p = activeProfile();
      if (p) return { name: p.name, color: p.color, others: listProfiles().filter((x) => !x.pending && !x.active).length };
    }
    try {
      if (LOOPBACK.test(location.hostname)) return { name: t('这台电脑'), others: 0 };
      return { name: hostLabel(location.origin), others: 0 };
    } catch { return { name: '', others: 0 }; }
  }
  // 每次打开时现读（档案存在本机，不是响应式的；换服务器是整页重载，开着的时候不会变）
  const srv = $derived.by(() => { void open; return serverOf(); });
  const canScan = (() => { try { return isOffline() || matchMedia('(pointer: coarse)').matches; } catch { return false; } })();

  const rows = $derived([
    { k: 'files', label: t('工作空间'), icon: SI.folder },
    ...(canScan ? [{ k: 'scan', label: t('扫码登录网页版'), icon: SI.scan }] : []),
    ...(srv.others > 0 ? [{ k: 'server', label: t('切换服务器'), icon: SI.server, detail: t('另有 {n} 台', { n: srv.others }) }] : []),
    { k: 'settings', label: t('设置'), icon: SI.gear, sep: true },
  ]);
  const ico = (body) => `<svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true">${body}</svg>`;

  onMount(() => { root.style.setProperty('--c', '0'); });
  /** MorphMenu 每帧调（onframe）：c＝展开进度 0–1；收完是 0 */
  export function progress(c) { root?.style.setProperty('--c', c.toFixed(4)); }
</script>

<div class="am" class:dark bind:this={root}>
  <button class="sec head" type="button" style="--i:0" onclick={(e) => onaction?.('account', e)}
    aria-label={t('账户：{name}，{role}', { name: shownName, role })}>
    {#if me.avatar}<span class="av i27ink img" class:dark aria-hidden="true"><img src={me.avatar} alt="" draggable="false" /></span>{:else}<span class="av i27ink" class:dark aria-hidden="true">{initial}</span>{/if}
    <span class="who">
      <b>{shownName}</b>
      <small><span>{role}</span>{#if srv.name}<span class="dotsep" aria-hidden="true">·</span>{#if srv.color}<i class="sdot" style:--c={srv.color} aria-hidden="true"></i>{/if}<span class="srv">{srv.name}</span>{/if}</small>
    </span>
    <svg class="chev" viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="m9.5 6.5 5.5 5.5-5.5 5.5"/></svg>
  </button>
  {#each rows as r, i (r.k)}
    <div class="sec" style="--i:{i + 1}">
      {#if r.sep || i === 0}<div class="sep" role="separator"></div>{/if}
      <button class="it" type="button" onclick={(e) => onaction?.(r.k, e)}>
        <span class="sym">{@html ico(r.icon)}</span>
        <span class="lbl">{r.label}</span>
        {#if r.detail}<span class="det">{r.detail}</span>{/if}
      </button>
    </div>
  {/each}
</div>

<style>
  /* kit Menu 的版式（与 MorphMenu 的 .mm-body / .mm-it / .mm-sep 同值） */
  .am { --lb: #0c0c0e; --dt: #8a8a8e; --sp: #e3e3e5; --hl: rgba(0, 0, 0, .075);
    width: 280px; padding: 10px 0; box-sizing: border-box; color: var(--lb); text-align: left; -webkit-user-select: none; user-select: none;
    font-family: var(--font-brand-sans), -apple-system, BlinkMacSystemFont, system-ui, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    -webkit-font-smoothing: antialiased; }
  .am.dark { --lb: #fff; --dt: #98989d; --sp: #363638; --hl: rgba(255, 255, 255, .085); }

  /* 入场：每块的进度 p＝c 从 0.22 + 0.06·i 走到 +0.36；淡入 + 从胶囊方向（右上）斜着落下 10 / 14px。只动合成层 */
  .sec {
    --p: clamp(0, calc((var(--c, 1) - .22 - var(--i) * .06) / .36), 1);
    will-change: transform, opacity;
    opacity: var(--p);
    transform: translate(calc((1 - var(--p)) * (1 - var(--p)) * 10px), calc((1 - var(--p)) * (1 - var(--p)) * -14px));
  }

  button { border: 0; background: none; margin: 0; font: inherit; color: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; }
  .it, .head { position: relative; display: flex; align-items: center; width: 100%; box-sizing: border-box; text-align: left; }
  .it::before, .head::before { content: ''; position: absolute; inset: 0 10px; border-radius: 20px; background: var(--hl); opacity: 0; transition: opacity 120ms linear; pointer-events: none; }
  .it:active::before, .head:active::before { opacity: 1; transition: none; }
  @media (hover: hover) { .it:hover::before, .head:hover::before { opacity: .6; } }
  .it:focus-visible, .head:focus-visible { outline: none; }
  .it:focus-visible::before, .head:focus-visible::before { opacity: 1; }

  /* 账户头：头像 40（设置页同款墨色渐变底 + 衬线字母），名字 17/22 半粗，第二行 15/20 灰：身份 · 服务器 */
  .head { gap: 12px; min-height: 64px; padding: 8px 20px 10px 18px; }
  .head::before { border-radius: 24px; }
  .av { width: 40px; height: 40px; flex: none; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center;
    background: var(--i-av); color: var(--i-av-ink); box-shadow: inset 0 0 0 .5px var(--i-label4);
    font-family: var(--font-brand-serif), Georgia, "Songti SC", serif; font-size: 19px; line-height: 1; font-weight: 500; }
  .av.img { overflow: hidden; } .av.img img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .who { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .who b { font-size: 17px; line-height: 22px; font-weight: 600; letter-spacing: -.43px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .who small { display: flex; align-items: center; min-width: 0; font-size: 15px; line-height: 20px; letter-spacing: -.23px; color: var(--dt); white-space: nowrap; }
  .who small > span:first-child { flex: none; }
  .dotsep { flex: none; padding: 0 5px; }
  .sdot { flex: none; width: 7px; height: 7px; margin-right: 5px; border-radius: 50%; background: var(--c); }
  .srv { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .chev { flex: none; fill: none; stroke: var(--dt); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; opacity: .75; }

  /* 行（kit Menu Item） */
  .it { gap: 8px; min-height: 44px; padding: 10px 24px 10px 22px; }
  .sym { width: 28px; flex: none; display: flex; justify-content: center; }
  .sym :global(svg) { display: block; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
  .lbl { flex: 1; min-width: 0; font-size: 17px; line-height: 20px; letter-spacing: -.43px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .det { flex: none; font-size: 15px; line-height: 20px; letter-spacing: -.23px; color: var(--dt); }
  .sep { height: 1px; margin: 6px 24px; background: var(--sp); }
</style>
