<script>
  // 外观 › 壁纸：两排缩略图，各管一个主题；明暗通用的壁纸在两排里各是自己的样子，选它两排一起换。
  // 上传的壁纸：鼠标停在图上出删除，触屏长按那张图；正用着的那张另在这一排的名字旁边给「删除」。
  import { me, ui } from '../../lib/state.svelte.js';
  import { t } from '../../lib/i18n.js';
  import { bgStyle } from '../../lib/settings/common.js';
  import { wpDef, wpIsUpload } from '../../lib/wallpaper.svelte.js';
  import { Act, Ask, Cards, Ic, useLook } from '../ui.js';
  import { cellOf, reloadAdapter } from '../adapters/index.js';
  import { askOf, closeAsk, hostAsk } from '../ask.svelte.js';
  import { useShell } from '../shell/ctx.js';
  import { stage } from '../state/stage.svelte.js';
  import { forgetUploadErrors, uploadWallpaper, uploads } from '../state/upload.svelte.js';
  import { act, broke, keyOf, write } from '../write.svelte.js';
  import { hold } from './wallpaper/hold.js';
  import Stage from './wallpaper/Stage.svelte';

  const lk = useLook(), { page } = useShell();
  const SLOTS = [{ id: 'light', title: t('浅色主题'), name: t('浅色主题壁纸') }, { id: 'dark', title: t('深色主题'), name: t('深色主题壁纸') }];
  const wall = (slot) => cellOf(`look.wall.${slot}`);
  /** 缩略图：内置的有定格图；流光只有渐变；上传的是工作空间里的文件 */
  const art = (id, slot) => { const d = wpDef(id, slot); return d.thumb || d.url ? { art: d.thumb || d.url } : { css: bgStyle(id, slot).replace(/^background:/, '') }; };
  const options = (slot) => (wall(slot)?.options || []).map((o) => ({ ...o, ...art(String(o.value), slot) }));
  const nth = (slot, i) => String(wall(slot)?.options?.[i]?.value ?? '');
  const list = $derived(cellOf('look.uploads'));

  /* —— 删除：先问，问在点它的那一排下面 —— */
  let asking = $state('');
  const hosts = { light: { live: () => (page?.active ?? true) && asking === 'light' }, dark: { live: () => (page?.active ?? true) && asking === 'dark' } };
  const mine = $derived((wall('light')?.options || []).map((o) => String(o.value)).filter(wpIsUpload));
  $effect(() => { const offs = mine.flatMap((id) => SLOTS.map((s) => hostAsk(keyOf('look.remove', { item: id }), hosts[s.id]))); return () => offs.forEach((f) => f()); });
  function remove(slot, id) { if (ui.offline) return; forgetUploadErrors(); asking = slot; act('look.remove', { item: id }, { confirm: 'ask', inline: true }); }
  const lost = (slot) => (asking === slot ? mine.map((id) => broke('look.remove', { item: id })).find(Boolean) || '' : '');

  const pick = (slot, e) => { const files = [...(e.currentTarget.files || [])]; e.currentTarget.value = ''; uploadWallpaper(slot, files); };
  let boxes = $state({});
  $effect(() => forgetUploadErrors);
</script>

{#each SLOTS as s (s.id)}
  {@const c = wall(s.id)}{@const id = String(c?.value ?? '')}{@const why = uploads[s.id].error || lost(s.id)}
  <div class="row" data-row="look.wall.{s.id}">
    <div class="hd"><b>{s.title}</b><span>{c?.text ?? ''}</span>{#if wpIsUpload(id)}<span class="rm"><Act disabled={ui.offline} onclick={() => remove(s.id, id)}>{t('删除')}</Act></span>{/if}</div>
    <div use:hold={{ can: (i) => !ui.offline && wpIsUpload(nth(s.id, i)), fn: (i) => remove(s.id, nth(s.id, i)) }}>
      <Cards options={options(s.id)} value={c?.value} label={s.name} names={false} width={lk.phone ? 92 : 116} tall={lk.phone ? 150 : 176} onchange={(v) => { forgetUploadErrors(); write(`look.wall.${s.id}`, v); }} after={me.kind === 'none' ? null : add} over={lk.touch ? null : over} />
    </div>
    {#snippet add()}
      <button type="button" class="up" disabled={uploads[s.id].busy || ui.offline} aria-label="{t('上传壁纸')}，{s.title}" onclick={() => boxes[s.id]?.click()}><Ic n="upload" s={20} /><span>{uploads[s.id].busy ? t('正在上传…') : t('上传图片')}</span></button>
    {/snippet}
    {#snippet over(o)}{#if wpIsUpload(o.value) && o.value !== c?.value && !ui.offline}<button type="button" class="x" aria-label={t('删除壁纸「{name}」', { name: o.label })} title={t('删除')} onclick={() => remove(s.id, String(o.value))}><Ic n="minus" s={14} w={2} /></button>{/if}{/snippet}
    {#if why}<p class="err" role="alert">{why}</p>{/if}
    <Ask ask={askOf(hosts[s.id])} onclose={closeAsk} />
    <input type="file" accept="image/*" multiple hidden bind:this={boxes[s.id]} onchange={(e) => pick(s.id, e)} />
  </div>
{/each}
{#if list?.load === 'failed'}<p class="lk-hint bad" role="alert">{t('已上传的壁纸读取失败')}<Act onclick={() => reloadAdapter('look')}>{t('重试')}</Act></p>{/if}
{#if me.kind !== 'none'}<p class="lk-hint" data-row="look.upload">{t('上传时同时选择原图和文件名包含「depth」的深度图，可创建空间壁纸。')}</p>{/if}

{#if stage.on}<Stage />{/if}

<style>
  .row + .row { margin-top: 14px; }
  .hd { display: flex; align-items: center; gap: 12px; height: 32px; white-space: nowrap; }
  .hd b { font-weight: 400; }
  .hd span { color: var(--lk-ink2); }
  .rm { margin-left: auto; }
  .up { position: relative; flex: none; width: var(--w); height: var(--h); display: grid; place-content: center; justify-items: center; gap: 8px; border-radius: 12px; background: var(--lk-fill); box-shadow: 0 0 0 .5px rgba(128, 120, 108, .5); color: var(--lk-ink2); font-size: 13px; line-height: 18px; transition: color 140ms; }
  .up:hover:not(:disabled) { color: var(--lk-ink); }
  .up:focus-visible, .x:focus-visible { outline: 2px solid var(--lk-ink); outline-offset: 2px; }
  .up:disabled { cursor: default; }
  /* 停在图上才出：叠在图的角上，不占排版的位置 */
  .x { position: absolute; right: 6px; top: 6px; width: 26px; height: 26px; border-radius: 13px; display: grid; place-items: center; background: var(--lk-raise); color: var(--lk-ink); box-shadow: var(--lk-shadow); opacity: 0; transition: opacity 140ms; }
  .x:focus-visible, :global(.lk-cdx:hover) > .x { opacity: 1; }
  .err { color: var(--lk-red); font-size: 13px; line-height: 19px; padding: 2px 0 8px; }
  .lk-hint { padding-top: 10px; }
  .lk-hint.bad { display: flex; align-items: center; gap: 12px; padding-bottom: 0; color: var(--lk-red); }
</style>
