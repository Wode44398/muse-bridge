<script>
  // 首启第一屏：小月桥一笔画出来，一句话说清要做什么，主操作「扫码连接」，次操作「手动填写地址」。
  // 「码在哪」是锚在链接上的一张卡（桌面客户端 / 网页版 / Linux 终端三处出码的地方），平时不占地方。
  // 这台手机存过别的服务器时，底部多一排「切回」的名字，点了直接切过去。
  import { onMount } from 'svelte';
  import SmallMoon from '../onboard/SmallMoon.svelte';
  import Btn from '../onboard/Btn.svelte';
  import { icon } from '../../lib/onboard/icons.js';
  import { anim, SP } from '../../lib/onboard/motion.js';
  import { listProfiles, monogram } from '../../lib/serverProfiles.js';
  import { switchServer } from '../../lib/serverSwitch.js';
  import { t } from '../../lib/i18n.js';
  import { pushBackLayer } from '../../lib/nav.js';

  let { onscan, onmanual } = $props();

  // 正在添加新的、或者这台连不上时，存过的别的服务器可以直接切回去
  const saved = listProfiles().filter((p) => !p.active && !p.pending);
  let switching = $state('');
  async function pickSaved(p) { if (switching) return; switching = p.id; try { await switchServer(p.id); } finally { switching = ''; } }

  let whereOpen = $state(false), whereBtn = $state(), whereCard = $state();
  $effect(() => { if (whereOpen) return pushBackLayer(() => { whereOpen = false; }, { name: 'where-card' }); });
  function toggleWhere() {
    whereOpen = !whereOpen;
    if (whereOpen) requestAnimationFrame(() => anim(whereCard, [{ opacity: 0, transform: 'translateY(-4px) scale(.96)' }, { opacity: 1, transform: 'none' }], { dur: SP.pop.dur, ease: SP.pop.easing }));
  }
  onMount(() => {
    const out = (e) => { if (whereOpen && !whereCard?.contains(e.target) && !whereBtn?.contains(e.target)) whereOpen = false; };
    const key = (e) => { if (e.key === 'Escape' && whereOpen) { whereOpen = false; whereBtn?.focus(); } };
    document.addEventListener('pointerdown', out, true);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', out, true); document.removeEventListener('keydown', key); };
  });
</script>

<div class="pf">
  <div class="top">
    <SmallMoon play="pen" />
    <h2>{t('连接 Bridge')}</h2>
    <p class="lead">{t('在电脑上的 Bridge 中出示配对二维码，然后用此手机扫描。')}</p>
    <div class="where">
      <button class="ob-lnk" type="button" bind:this={whereBtn} aria-expanded={whereOpen} onclick={toggleWhere}>{t('二维码位置')}</button>
      {#if whereOpen}
        <div class="card" bind:this={whereCard} role="dialog" aria-label={t('二维码位置')}>
          <div class="row"><b>{t('桌面客户端')}</b><span>{t('设置 › 连接与更新 › 手机扫码连接，或本机服务端托盘菜单中的「访问信息」')}</span></div>
          <div class="row"><b>{t('网页版')}</b><span>{t('设置 › 关于 › 供其他设备扫码连接')}</span></div>
          <div class="row"><b>{t('Linux 服务器')}</b><span>{t('在服务器终端运行')} <code>bridgectl pair</code></span></div>
        </div>
      {/if}
    </div>
  </div>

  <div class="acts">
    {#if saved.length}
      <div class="saved" role="group" aria-label={t('切换到已保存的服务器')}>
        <span class="sl">{t('切换到')}</span>
        {#each saved as p (p.id)}
          <button class="srv" type="button" onclick={() => pickSaved(p)} disabled={!!switching} aria-busy={switching === p.id || undefined}>
            <span class="orb" aria-hidden="true">{monogram(p.name)}</span><span class="nm">{p.name}</span>
          </button>
        {/each}
      </div>
    {/if}
    <Btn kind="pri" size="xl" block onclick={onscan}>{@html icon('scan')}{t('扫码连接')}</Btn>
    <Btn kind="ghost" size="lg" block onclick={onmanual} label={t('手动填写地址')} />
  </div>
</div>

<style>
  .pf { position: absolute; inset: 0; display: flex; flex-direction: column; padding: calc(var(--sat, 0px) + 24px) 24px calc(var(--sab, 0px) + 28px); overflow-y: auto; }
  .top { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; min-height: 300px; }
  h2 { margin-top: 22px; font-size: 26px; font-weight: 650; letter-spacing: -.01em; line-height: 1.25; }
  .lead { margin-top: 10px; max-width: 300px; font-size: 15px; line-height: 1.65; color: var(--ob-tx2); }
  .where { position: relative; margin-top: 8px; }
  .card { position: absolute; z-index: 5; left: 50%; top: calc(100% + 6px); width: min(320px, calc(100vw - 48px)); margin-left: calc(min(320px, calc(100vw - 48px)) / -2);
    padding: 6px 0; border-radius: 16px; background: var(--ob-card); box-shadow: var(--ob-e2); text-align: left; transform-origin: 50% 0; }
  .row { display: flex; flex-direction: column; gap: 2px; padding: 10px 16px; }
  .row + .row { box-shadow: inset 0 .5px 0 var(--ob-sep); }
  .row b { font-size: 14px; font-weight: 600; }
  .row span { font-size: 13px; line-height: 1.55; color: var(--ob-tx2); }
  code { font-family: var(--ob-mono); font-size: .92em; padding: 1px 5px; border-radius: 5px; background: var(--ob-field); color: var(--ob-tx); }
  .acts { display: flex; flex-direction: column; gap: 8px; align-items: stretch; }
  .saved { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; justify-content: center; margin-bottom: 10px; }
  .sl { font-size: 13px; color: var(--ob-tx3); margin-right: 2px; }
  .srv { display: inline-flex; align-items: center; gap: 8px; height: 36px; max-width: 100%; padding: 0 14px 0 5px; border-radius: 18px; background: var(--ob-fill); font-size: 14px; font-weight: 550;
    transition: background-color 140ms var(--ea-std), transform 460ms var(--ea-settle); }
  .srv:active:not(:disabled) { background: var(--ob-fill2); transform: scale(.97); transition-duration: 90ms; }
  .srv:disabled { opacity: .5; }
  .orb { flex: none; width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center; background: var(--ob-av); color: var(--ob-av-ink); font-size: 13px; font-weight: 600; }
  .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
