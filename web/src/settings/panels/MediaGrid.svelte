<script>
  // 一个人生成的媒体：图片、视频铺成格子，语音、音乐一行一条。点开是统一查看器，在当前这一类里左右翻
  import { untrack } from 'svelte';
  import { openPreview, vertexFileName } from '../../lib/preview.svelte.js';
  import { t, tr } from '../../lib/i18n.js';
  import { viewerSvg } from '../../lib/viewerIcons.js';
  import { Act, Empty, Name, Row, TableRow } from '../ui.js';
  import { KINDS, allowed, mediaKind, mediaUrl, of, person, show } from '../adapters/activity.svelte.js';
  import { whenText } from '../state/serverView.js';
  const PLAY = viewerSvg('play'), STEP = 60, NO_PROMPT = ['（无提示词）', '(无提示词)'];   // i18n-ignore 与服务器的占位比对，不显示
  const who = $derived(person()), kind = $derived(mediaKind()), can = $derived(!!allowed(who).view), src = $derived(of('media', who)), list = $derived(src.value?.media || []);
  let n = $state(STEP);
  $effect(() => { const s = src, ok = can; n = STEP; return ok ? untrack(() => show(s)) : undefined; });
  const named = (m) => (m.title && !NO_PROMPT.includes(m.title) ? tr(m.title) : '');
  const sort = (k) => (k === 'image' || k === 'video' ? k : 'audio');
  const word = $derived(KINDS.find((k) => k.value === kind)?.label || '');
  function open(i, el) {
    const r = el?.getBoundingClientRect?.();
    openPreview(list.map((m, j) => {
      const k = sort(m.kind || kind), prompt = named(m);
      // 自己的走媒体库（有缩小的图和缓存）；别人的只能经管理员通道取原件
      const d = who === 'admin' ? { origin: 'vertex', id: m.id, kind: k, prompt, ext: m.ext || '' } : { origin: 'url', key: `sa:${who}:${m.id}`, url: mediaUrl(who, m.id), kind: k, prompt, name: vertexFileName({ prompt, ext: m.ext, kind: k }) };
      return j === i && r?.width ? { ...d, originRect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) } } : d;
    }), i);
  }
</script>

{#if !can || src.value?.denied}<Empty text={t('该成员未允许查看生成的媒体。')} />
{:else if src.load === 'failed'}<Row label={word} value="—" stale />
{:else if src.value === undefined}{#each { length: 3 } as _, i (i)}<Row loading />{/each}
{:else if src.value === null}<Empty text={t('此服务器未启用媒体生成')} />
{:else if !list.length}<Empty text={t('暂无{media}', { media: word })} />
{:else if sort(kind) === 'audio'}
  {#each list.slice(0, n) as m, i (m.id)}<TableRow cols="20px minmax(0,1fr) 112px" onclick={(e) => open(i, e.currentTarget)}><span class="ic">{@html PLAY}</span><Name name={named(m) || m.id} /><span class="lk-qy tm">{whenText(m.mtime || 0)}</span></TableRow>{/each}
{:else}
  <div class="grid">
    {#each list.slice(0, n) as m, i (m.id)}
      <button type="button" aria-label={named(m) || word} title={named(m) || null} onclick={(e) => open(i, e.currentTarget)}>
        {#if kind === 'video'}<!-- 格子里只当静态封面，点开才播 --><video src="{mediaUrl(who, m.id)}#t=0.1" muted playsinline preload="metadata" disablepictureinpicture tabindex="-1"></video><i>{@html PLAY}</i>
        {:else}<img src={mediaUrl(who, m.id)} alt="" loading="lazy" decoding="async" draggable="false" />{/if}
      </button>
    {/each}
  </div>
{/if}
{#if can && list.length > n}<div class="more"><Act onclick={() => (n += STEP)}>{t('显示更多')}</Act></div>{/if}

<style>
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(148px, 1fr)); gap: 10px; padding-top: 14px; border-top: 1px solid var(--lk-line); }
  :global(.look.phone) .grid { grid-template-columns: repeat(3, 1fr); gap: 6px; }
  .grid button { position: relative; aspect-ratio: 1; border-radius: 12px; overflow: hidden; overflow: clip; background: var(--lk-fill); }
  .grid button:focus-visible { outline: 2px solid var(--lk-ink); outline-offset: 2px; }
  .grid img, .grid video { width: 100%; height: 100%; object-fit: cover; pointer-events: none; }
  .grid i { position: absolute; left: 50%; top: 50%; width: 36px; height: 36px; margin: -18px 0 0 -18px; border-radius: 18px; display: grid; place-items: center; background: rgba(0, 0, 0, .48); color: #fff; }
  .grid i :global(svg), .ic :global(svg) { width: 16px; height: 16px; }
  .ic { color: var(--lk-ink2); }
  .tm { text-align: right; font-variant-numeric: tabular-nums; }
  .more { padding: 14px 0; }
</style>
