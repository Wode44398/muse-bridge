<script>
  // 桌面设置 › 号池行尾的「冻结」：雪花钮 + 锚在钮上的小卡（选冻多久 → 冻结；冻着时改时长 / 立即解冻）。
  // Claude 订阅号池、Antigravity、Codex 三个号池共用，样式只用墨与象牙的中性令牌，不带哪一家的品牌色。
  // 放在 .pacts 里、不进 .tools：.tools 平时透明，卡要是挂在它下面会跟着一起看不见。
  // 冻上那一下给所在的行挂一次 .frost-in（kit.css：一道冷光扫过额度条），解冻挂 .thaw-in，都只演一次。
  import Snowflake from '../../components/Snowflake.svelte';
  import DButton from '../kit/DButton.svelte';
  import { FREEZE_CHOICES, chosenChoice, freezeClock, isFrozenNow, previewThaw, thawText, watchFreezeClock } from '../../lib/poolFreeze.svelte.js';
  import { menuNav, menuPop } from '../../lib/menuMotion.js';
  import { t, tr } from '../../lib/i18n.js';

  // onfreeze(ms) / onthaw()：返回 { ok } 或 { error }（错误在卡里就地显示）
  let { acc, name = '', onfreeze, onthaw } = $props();

  $effect(() => watchFreezeClock());

  const frozen = $derived(isFrozenNow(acc, freezeClock.now));
  let open = $state(false);
  let busy = $state(false);
  let err = $state('');
  let pick = $state(0);   // 选中的那一档（毫秒，0 = 手动解冻；null = 一档都没选）
  let btnEl = $state(null);
  let cardEl = $state(null);
  let pos = $state('');
  const chips = [];
  let thumb = $state({ x: 0, w: 0, on: false });
  let slide = $state(false);   // 打开那一帧先把滑块摆到位、不演，之后换档才滑

  function show() {
    if (open) { open = false; return; }
    err = '';
    // 冻着的：打勾当初选的那一档；时长对不上预设（手改的、旧版本冻的）就一档都不勾，免得像「手动解冻」
    pick = frozen ? chosenChoice(acc) : 0;
    const r = btnEl.getBoundingClientRect();
    const H = 212, W = 316;
    const below = window.innerHeight - r.bottom - 10 >= H || r.top < H + 10;
    const right = Math.max(8, Math.round(window.innerWidth - r.right - 4));
    const left = window.innerWidth - right - W;
    pos = (left < 8 ? `left:8px;` : `right:${right}px;`) + (below ? `top:${Math.round(r.bottom + 6)}px` : `bottom:${Math.round(window.innerHeight - r.top + 6)}px`);
    slide = false;
    open = true;
  }
  const close = () => { open = false; };

  // 滑块跟着选中的那一档：量那颗芯片的位置（字宽随语言变，不能按等分算）
  $effect(() => {
    if (!open) return;
    const i = FREEZE_CHOICES().findIndex((c) => c.ms === pick);
    const el = chips[i];
    if (!el) { thumb = { x: 0, w: 0, on: false }; return; }
    thumb = { x: el.offsetLeft, w: el.offsetWidth, on: true };
    if (!slide) requestAnimationFrame(() => { slide = true; });
  });

  // 卡是 fixed 定位：页面一滚、窗口一变，钮就挪开了，卡直接收起
  $effect(() => {
    if (!open) return;
    const off = () => close();
    document.addEventListener('scroll', off, true);
    window.addEventListener('resize', off);
    return () => { document.removeEventListener('scroll', off, true); window.removeEventListener('resize', off); };
  });
  function onDocDown(e) {
    if (!open) return;
    const path = e.composedPath();
    if (!path.includes(btnEl) && !path.includes(cardEl)) close();
  }

  function flash(cls) {
    const row = btnEl?.closest('.prow');
    if (!row) return;
    row.classList.remove('frost-in', 'thaw-in');
    void row.offsetWidth;   // 连着冻两次也要重演
    row.classList.add(cls);
    setTimeout(() => row.classList.remove(cls), 1100);
  }

  async function act(fn, cls) {
    if (busy) return;
    busy = true; err = '';
    const r = await fn();
    busy = false;
    if (r?.error) { err = tr(r.error); return; }
    close();
    flash(cls);
  }
  const apply = () => act(() => onfreeze(pick), 'frost-in');
  const thaw = () => act(() => onthaw(), 'thaw-in');
  const label = $derived(name || acc?.label || '');
  const chosen = $derived(chosenChoice(acc));
</script>

<svelte:window onpointerdowncapture={onDocDown} />

<span class="pf" class:frozen class:open>
  <button bind:this={btnEl} type="button" class="trg" aria-haspopup="dialog" aria-expanded={open}
    title={frozen ? t('冻结设置') : t('冻结此账号')} aria-label={frozen ? t('冻结设置') : t('冻结此账号')} onclick={show}>
    <Snowflake size={17} stroke={1.65} />
  </button>
  {#if open}
    <div class="card" bind:this={cardEl} style={pos} role="dialog" aria-label={frozen ? t('冻结设置') : t('冻结此账号')}
      use:menuNav={{ onClose: close, trigger: () => btnEl }} transition:menuPop={{ at: () => btnEl, align: 'end' }}>
      <div class="hd" class:one={!frozen}>
        <span class="ic" class:on={frozen}><Snowflake size={16} stroke={1.7} play={!frozen} /></span>
        <span class="tt">
          <b>{frozen ? t('「{name}」已冻结', { name: label }) : t('冻结「{name}」', { name: label })}</b>
          {#if frozen}<span>{thawText(acc.frozenUntil)}</span>{/if}
        </span>
      </div>
      <div class="lbl">{frozen ? t('更改冻结时长') : t('冻结时长')}</div>
      <div class="chips" role="radiogroup" aria-label={t('冻结时长')}>
        <i class="thumb" class:on={thumb.on} class:slide style:transform="translateX({thumb.x}px)" style:width="{thumb.w}px" aria-hidden="true"></i>
        {#each FREEZE_CHOICES() as c, i (c.ms)}
          <button bind:this={chips[i]} type="button" role="radio" aria-checked={pick === c.ms} class:on={pick === c.ms}
            onclick={() => { pick = c.ms; err = ''; }}>{c.label}</button>
        {/each}
      </div>
      <div class="ft">
        <span class="prev">{frozen && pick === chosen ? t('当前') + ' · ' + thawText(acc.frozenUntil) : previewThaw(pick)}</span>
        {#if frozen}
          {#if pick !== chosen}<DButton size="sm" disabled={busy} onclick={apply}>{t('更改时长')}</DButton>{/if}
          <DButton size="sm" variant="primary" disabled={busy} onclick={thaw}>{t('立即解冻')}</DButton>
        {:else}
          <DButton size="sm" variant="primary" disabled={busy} onclick={apply}>{t('冻结')}</DButton>
        {/if}
      </div>
      {#if err}<p class="err">{err}</p>{/if}
    </div>
  {/if}
</span>

<style>
  .pf { display: inline-flex; }
  .trg { width: 26px; height: 26px; padding: 4px; border-radius: 7px; display: inline-flex; align-items: center; justify-content: center;
    color: var(--dsk-ink-3); opacity: 0;
    transition: opacity var(--dsk-t-fast) ease, background var(--dsk-t-fast) var(--dsk-ease), color var(--dsk-t-fast) var(--dsk-ease); }
  /* 平时跟行尾工具一起悬停才出现；冻着的、卡开着的一直在 */
  :global(.prow:hover) .trg, :global(.prow:focus-within) .trg, .frozen .trg, .open .trg { opacity: 1; }
  .trg:hover { background: var(--dsk-hover); color: var(--dsk-ink); }
  .frozen .trg { color: var(--dsk-ink); }
  .open .trg { background: var(--dsk-active); color: var(--dsk-ink); }
  .trg:focus-visible { outline: none; box-shadow: var(--dsk-focus); }

  .card { position: fixed; z-index: 3000; width: 316px; padding: 14px 14px 12px; box-sizing: border-box;
    border-radius: var(--dsk-r-md); background: var(--dsk-bg-raised); box-shadow: var(--dsk-sh-2);
    font-family: var(--dsk-font); color: var(--dsk-ink); text-align: left; }
  .card:focus { outline: none; }
  .hd { display: flex; gap: 10px; align-items: flex-start; }
  .hd.one { align-items: center; }   /* 没冻时只有标题一行：跟图标居中对齐 */
  .ic { flex: none; width: 28px; height: 28px; border-radius: 8px; display: inline-flex; align-items: center; justify-content: center;
    color: var(--dsk-ink-2); background: var(--dsk-hover); box-shadow: inset 0 0 0 1px var(--dsk-line); }
  .ic.on { color: var(--dsk-ink); background: color-mix(in srgb, var(--dsk-ink) 9%, transparent); box-shadow: inset 0 0 0 1px var(--dsk-line-strong); }
  .tt { min-width: 0; display: flex; flex-direction: column; gap: 3px; padding-top: 1px; }
  .tt b { font-size: var(--dsk-fs-ui); font-weight: 600; line-height: 18px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tt span { font-size: var(--dsk-fs-sm); line-height: 17px; color: var(--dsk-ink-2); }
  .lbl { margin: 14px 0 6px; font-size: var(--dsk-fs-caption); font-weight: 600; letter-spacing: .2px; color: var(--dsk-ink-3); }

  /* 五档一排：选中的底是一块会滑的墨色滑块（换档时带一点回弹滑过去，不是瞬间换色） */
  .chips { position: relative; display: flex; gap: 2px; padding: 2px; border-radius: 9px; background: var(--dsk-hover); box-shadow: inset 0 0 0 1px var(--dsk-line); }
  .chips button { position: relative; z-index: 1; flex: 1 1 auto; height: 24px; padding: 0 8px; border-radius: 7px; white-space: nowrap;
    font-family: inherit; font-size: var(--dsk-fs-sm); color: var(--dsk-ink-2); transition: color 180ms var(--dsk-ease); }
  .chips button:hover:not(.on) { color: var(--dsk-ink); }
  .chips button.on { color: var(--dsk-accent-ink); font-weight: 600; }
  .chips button:focus-visible { outline: none; box-shadow: var(--dsk-focus); }
  .thumb { position: absolute; left: 0; top: 2px; bottom: 2px; border-radius: 7px; background: var(--dsk-accent); opacity: 0; pointer-events: none; }
  .thumb.on { opacity: 1; }
  .thumb.slide { transition: transform 280ms var(--dsk-ease-spring), width 280ms var(--dsk-ease-spring); }

  .ft { display: flex; align-items: center; gap: 6px; margin-top: 12px; }
  .prev { flex: 1; min-width: 0; font-size: var(--dsk-fs-sm); color: var(--dsk-ink-3); font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .err { margin: 8px 0 0; font-size: var(--dsk-fs-sm); line-height: 17px; color: var(--dsk-crit); }
  @media (prefers-reduced-motion: reduce) { .thumb.slide { transition: none; } }
</style>
