<script>
  // 权限菜单：三档写成人话，只列这个身份能选的；「完全访问」用官方警示色。
  // 选了先让勾落到新的那行，稍停再收起，看得见自己选中了什么。
  // 下面一行「提示词预设」（只有主机账号有）：点开在原地选。新对话里选只记在草稿，已有对话从下一条消息起换。
  import { t } from '../../lib/i18n.js';
  import { untrack } from 'svelte';
  import { slide } from 'svelte/transition';
  import { codex, allowedPerms, permOf, isAdmin, prewarm } from '../../lib/codex/store.svelte.js';
  import { codexPresets } from '../../lib/codex/promptPresets.svelte.js';
  import { presetName } from '../../lib/promptPresets/create.svelte.js';
  import { openSettingsFromChat, canOpenSettingsFromChat } from '../../lib/settingsNav.svelte.js';
  import { reduced } from '../../lib/codex/motion.js';
  import { cxPop, closePop } from '../../lib/codex/ui.svelte.js';
  import { haptic } from '../../lib/codex/feedback.js';
  import Popover from './Popover.svelte';
  import Icon from './Icon.svelte';

  const MODES = [
    { k: 'ask', name: () => t('每次询问'), desc: () => t('只读；修改文件或执行命令前需确认') },
    { k: 'auto', name: () => t('工作区内自动'), desc: () => t('可在项目内自由修改文件和执行命令；联网或访问项目外内容前需确认') },
    { k: 'full', name: () => t('完全访问'), desc: () => t('无需确认，不限制网络访问') },
  ];

  const allowed = $derived(allowedPerms());
  const cur = $derived(permOf());
  const list = $derived(MODES.filter((m) => allowed.includes(m.k)));

  let closing = 0;
  function pick(k) {
    if (k !== cur) { codex.perm = k; haptic('tick'); }
    clearTimeout(closing);
    closing = setTimeout(() => closePop('perm'), 140);
  }

  // 预设能选哪些、当前哪套：换线程 / 换项目重取；打开菜单时再取一次（文件夹指派、别处的改动）
  $effect(() => { if (isAdmin()) codexPresets.loadPick(); });
  const open = $derived(cxPop.id === 'perm');
  let unfolded = $state(false);
  $effect(() => { if (open) untrack(() => { unfolded = false; if (isAdmin()) codexPresets.loadPick(); }); });
  const view = $derived(isAdmin() ? codexPresets.pickView() : null);
  const preset = $derived(view ? codexPresets.currentPreset() : null);
  const fold = () => ({ duration: reduced() ? 0 : 200 });
  function pickPreset(id) {
    unfolded = false;
    if (id === preset?.id) return;
    haptic('tick');
    codexPresets.choosePreset(id);
    if (!codex.sessionId) prewarm();   // 备着的线程是按之前那套建的
  }
  function manage() { closePop('perm'); openSettingsFromChat('agents/codex/prompt'); }
</script>

<Popover id="perm" side="top" align="end" width={320} class="cx-menu" label={t('权限')}>
  <div class="pop-sec">
    {#each list as m (m.k)}
      <button
        type="button"
        class="mi tall"
        class:warn={m.k === 'full'}
        role="menuitemradio"
        aria-checked={cur === m.k}
        onclick={() => pick(m.k)}
      >
        <Icon name={`perm-${m.k}`} class="mi-ico" />
        <span class="lb"><span>{m.name()}</span><span class="desc">{m.desc()}</span></span>
        <Icon name="check" class="ck" />
      </button>
    {/each}
  </div>
  {#if preset}
    <div class="pop-sep"></div>
    <div class="pop-sec">
      <button type="button" class="mi" role="menuitem" aria-expanded={unfolded} onclick={() => { unfolded = !unfolded; }}>
        <Icon name="file" class="mi-ico" />
        <span class="lb">{t('提示词预设')}</span>
        <span class="sub val">{presetName(preset)}</span>
        <Icon name="chev" class="pp-chev {unfolded ? 'on' : ''}" />
      </button>
      {#if unfolded}
        <div class="pp-list" role="group" aria-label={t('提示词预设')} transition:slide={fold()}>
          {#each view.presets as p (p.id)}
            <button type="button" class="mi in" role="menuitemradio" aria-checked={p.id === preset.id} disabled={!p.ok && p.id !== preset.id} onclick={() => pickPreset(p.id)}>
              <span class="lb nm">{presetName(p)}</span>
              {#if p.id === view.assigned && p.id !== 'default'}<span class="sub">{t('项目默认')}</span>{/if}
              <Icon name="check" class="ck" />
            </button>
          {/each}
          {#if canOpenSettingsFromChat}
            <button type="button" class="mi in" role="menuitem" onclick={manage}><span class="lb more">{t('管理预设')}</span></button>
          {/if}
        </div>
      {/if}
      {#if codexPresets.presetMoved()}<p class="pp-note" transition:slide={fold()}>{t('正文自下一条消息起生效，追加指令与说明仅在新对话中生效。')}</p>{/if}
    </div>
  {/if}
</Popover>

<style>
  .mi :global(.ck) { transition: opacity calc(var(--k, 1) * 150ms) ease; }
  .val, .nm { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .val { flex: 0 1 auto; max-width: 55%; }
  .mi :global(.pp-chev) { flex: none; width: 14px; height: 14px; color: var(--fg3); transition: transform var(--d-2) ease; }
  .mi :global(.pp-chev.on) { transform: rotate(180deg); }
  .mi.in { padding-left: 38px; }
  .more { color: var(--fg3); }
  .pp-list { max-height: max(120px, calc(var(--avail, 480px) - 260px)); overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }
  .pp-note { margin: 0; padding: 2px 10px 6px 38px; font-size: 12px; line-height: 1.4; color: var(--fg3); }
  :global(.cx .pop.cx-menu) { max-width: calc(100% - 16px); }
</style>
