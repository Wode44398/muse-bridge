<script>
  // 刚连上一台服务器（首屏扫码 / 手填，或首屏只填地址、进来后在登录页登录）之后盖的一屏：
  // 小月桥的倒影从两只桥脚画到底部合上——桥和倒影合成满月，「连上了」用品牌自己的画面讲出来；
  // 下面列出这台服务器上的分页和各自的状态（管理员看全部五个，成员只看对自己开着的），点「开始使用」收起。
  // 只出现一次：标记在 lib/onboard/arrival.svelte.js，收起即作废。
  import './tokens.css';
  import { fade } from 'svelte/transition';
  import SmallMoon from './SmallMoon.svelte';
  import Btn from './Btn.svelte';
  import { me } from '../../lib/state.svelte.js';
  import { arrival, clearArrival, loadPages } from '../../lib/onboard/arrival.svelte.js';
  import { sysTheme } from '../../lib/onboard/theme.svelte.js';
  import { anim, enter, SP } from '../../lib/onboard/motion.js';
  import { activeProfile, hostLabel } from '../../lib/serverProfiles.js';
  import { getServerBase } from '../../lib/server.js';
  import { agentMark } from '../../lib/settingsIcons.js';
  import { pushBackLayer } from '../../lib/nav.js';
  import { t } from '../../lib/i18n.js';

  const admin = me.kind === 'admin';
  const name = activeProfile()?.name || hostLabel(getServerBase() || location.origin);
  const title = admin || arrival.via !== 'open' ? t('已连上 {name}', { name }) : t('欢迎，{user}', { user: me.user || '' });
  const sub = admin ? t('以管理员身份登录。这台服务器上的分页：')
    : arrival.via === 'open' ? t('以成员身份登录。管理员开放了这几个分页：')
    : t('以 {user} 的身份登录。管理员开放了这几个分页：', { user: me.user || '' });
  const STATE = { ready: t('可用'), auth: t('需要登录'), missing: t('还不能用'), off: t('已关闭') };

  let pages = $state(null);
  loadPages(admin).then((p) => { pages = p; }, () => { pages = []; });

  // 行一条条落下来（错开 40ms），跟在标题之后
  function rows(node) {
    [...node.children].forEach((c, i) => anim(c, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { dur: SP.move.dur, delay: 120 + i * 40, ease: SP.move.easing }));
  }
  function leave(node) {
    return { duration: 200, css: (tt, u) => `opacity:${tt};transform:scale(${1 + 0.02 * u})`, easing: (x) => x };
  }
  $effect(() => pushBackLayer(clearArrival));
</script>

<div class="arv obk" class:dark={sysTheme.dark} in:fade={{ duration: 260, easing: (x) => x }} out:leave role="dialog" aria-modal="true" aria-label={title}>
  <div class="okv" use:enter>
    <SmallMoon play="paint" />
    <h2>{title}</h2>
    <p>{pages && !pages.length ? t('管理员还没有给你开放分页，可以先去设置看看。') : sub}</p>
    {#if pages?.length}
      <div class="pages" use:rows>
        {#each pages as p (p.key)}
          <div class="row">
            <img class="mk" src={agentMark(p.mark, sysTheme.dark)} alt="" draggable="false" />
            <span class="t">{p.label}</span>
            <span class="s" class:on={p.state === 'ready'}>{STATE[p.state]}</span>
          </div>
        {/each}
      </div>
    {/if}
    <Btn kind="pri" size="xl" block onclick={clearArrival} label={t('开始使用')} />
  </div>
</div>

<style>
  .arv { position: fixed; inset: 0; z-index: 218; overflow-y: auto; }
  .okv { min-height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center;
    padding: calc(var(--sat, 0px) + 40px) 24px calc(var(--sab, 0px) + 36px); max-width: 440px; margin: 0 auto; }
  h2 { margin-top: 22px; font-size: 24px; font-weight: 650; line-height: 1.3; overflow-wrap: anywhere; }
  p { margin-top: 8px; font-size: 15px; color: var(--ob-tx2); line-height: 1.6; }
  .pages { width: 100%; margin-top: 24px; text-align: left; border-radius: 16px; background: var(--ob-card); box-shadow: var(--ob-e1); }
  .row { display: flex; align-items: center; gap: 12px; min-height: 50px; padding: 8px 14px 8px 16px; }
  .row + .row { box-shadow: inset 0 .5px 0 var(--ob-sep); }
  .mk { width: 24px; height: 24px; object-fit: contain; flex: none; display: block; }
  .t { flex: 1; min-width: 0; font-size: 14.5px; font-weight: 550; }
  .s { font-size: 13px; color: var(--ob-tx3); white-space: nowrap; }
  .s.on { color: var(--ob-tx); }
  .okv > :global(.ob-btn) { margin-top: 22px; }
</style>
