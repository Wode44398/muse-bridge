<script>
  // 吉祥物的节目单（长按他、或者电脑上右键）：点播一个节目、换个角色、安静一点、收起。
  // 用 Codex 页现成的弹层（Popover id="pet"），锚在他身上；角色预览图打开时才去取（精灵图一张一百多 KB 到两 MB）。
  import { t } from '../../lib/i18n.js';
  import { cxPop, closePop } from '../../lib/codex/ui.svelte.js';
  import { codexPrefs, setCodexPref, PETS } from '../../lib/codex/prefs.svelte.js';
  import { assetIndex, assetUrl } from '../../lib/codex/assets.js';
  import { HOBBIES } from '../../lib/codexPet/programs.js';
  import Popover from './Popover.svelte';

  let { onplay = null, onhide = null } = $props();

  const LABEL = {
    stroll: '散步', look: '张望', stretch: '伸懒腰', hop: '蹦跶', tinker: '敲两行',
    ponder: '想事情', spin: '转圈', dance: '跳舞', nap: '打盹',
  };
  // 角色名是官方的专有名，不翻译
  const NAMES = { codex: 'Codex', dewey: 'Dewey', fireball: 'Fireball', hoots: 'Hoots', 'null-signal': 'Null Signal', bsod: 'BSOD', rocky: 'Rocky', seedy: 'Seedy', stacky: 'Stacky' };

  const open = $derived(cxPop.id === 'pet');
  let available = $state([]);
  let previews = $state({});

  $effect(() => {
    if (!open) return;
    let live = true;
    assetIndex().then((idx) => {
      if (!live) return;
      const have = new Set(Array.isArray(idx?.pets) ? idx.pets : []);
      available = PETS.filter((p) => have.has(p));
      for (const name of available) {
        if (previews[name]) continue;
        assetUrl('pet', name).then((u) => { if (u && live) previews[name] = u; });
      }
    });
    return () => { live = false; };
  });

  function play(name) { closePop('pet'); onplay?.(name); }
  function pick(name) { closePop('pet'); if (name !== codexPrefs.petName) setCodexPref('petName', name); }
  function hide() { closePop('pet'); onhide?.(); }
</script>

<Popover id="pet" side="top" align="end" width={248} label={t('吉祥物节目单')}>
  <div class="pop-cap">{t('节目')}</div>
  <div class="pop-sec pm-grid">
    {#each HOBBIES as h (h)}
      <button class="mi" role="menuitem" onclick={() => play(h)}><span class="lb">{t(LABEL[h])}</span></button>
    {/each}
  </div>
  {#if available.length > 1}
    <div class="pop-sep"></div>
    <div class="pop-cap">{t('换个角色')}</div>
    <div class="pop-sec pm-pets" role="radiogroup" aria-label={t('换个角色')}>
      {#each available as name (name)}
        <button
          class="pm-pet"
          role="radio"
          aria-checked={codexPrefs.petName === name}
          title={NAMES[name] || name}
          aria-label={NAMES[name] || name}
          onclick={() => pick(name)}
        ><i style={previews[name] ? `background-image:url("${previews[name]}")` : ''}></i></button>
      {/each}
    </div>
  {/if}
  <div class="pop-sep"></div>
  <div class="pop-sec">
    <button class="mi" role="menuitemcheckbox" aria-checked={codexPrefs.petQuiet} onclick={() => setCodexPref('petQuiet', !codexPrefs.petQuiet)}>
      <span class="lb">{t('安静一点')}<span class="desc">{t('闲着不演节目、不打盹')}</span></span>
      <span class="sw" aria-hidden="true" data-on={codexPrefs.petQuiet ? 'true' : 'false'}></span>
    </button>
    <button class="mi" role="menuitem" onclick={hide}>
      <span class="lb">{t('收起吉祥物')}<span class="desc">{t('在 设置 › Codex 里可以再打开')}</span></span>
    </button>
  </div>
</Popover>

<style>
  .pm-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 2px; }
  .pm-grid .mi { min-height: 32px; }
  .pm-pets { display: grid; grid-template-columns: repeat(5, 1fr); gap: 2px; padding-top: 2px; }
  .pm-pet { height: 42px; border-radius: 10px; display: grid; place-items: center; transition: background-color var(--d-1); }
  .pm-pet:hover { background: var(--fill3); }
  .pm-pet[aria-checked='true'] { background: var(--fill4); }
  .pm-pet i { width: 28px; height: 30.3px; border-radius: 6px; background: var(--fill2) 0 0 / 800% 1100% no-repeat; }
  .pm-pet i[style*='url'] { background-color: transparent; }
  .mi[role='menuitemcheckbox'] .lb, .mi[role='menuitem'] .lb:has(.desc) { padding: 7px 0; }
</style>
