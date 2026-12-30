<script>
  // 右上胶囊里的工作台控件（方案 §13.3）：−、倍数、＋｜导出｜「…」。外壳只留一个空节点（bench.capEl），这里挂进去；
  // 那个节点还没出来时先不显示，出来了再挂（外壳和工作台各自挂载，先后不定）。
  //   倍数：点一下在适应和 100% 之间切换；手机上缩放靠双指，只在放大了时出一枚倍数（点一下回到适应）。
  //   导出：下载 PNG / SVG、在查看器里打开。「…」：重画、接着做、复用参数、存进工作空间（或在文件中显示）、删除——原来焦点页的操作一样不少。
  import { getContext } from 'svelte';
  import { t, tc } from '../../../lib/i18n.js';
  import { uiConfirm } from '../../../lib/dialogs.js';
  import { saveInPage } from '../../../lib/save.js';
  import { showToast } from '../../../lib/toast.svelte.js';
  import { layout } from '../../../lib/layout.svelte.js';
  import { openPreview, vertexAssetItem as vxItem } from '../../../lib/preview.svelte.js';
  import { studio, mediaSrc, rerun, continueActions, continueWith, reuseParams, saveAsset, deleteAsset, saveSide, closeFocus } from '../../../modules/studio/media.svelte.js';
  import { bench } from '../../../modules/studio/bench/store.svelte.js';
  import { bw, benchCtl } from '../../../modules/studio/bench/state.svelte.js';
  import { isSvg } from '../../../modules/studio/bench/versions.js';
  import { icon, ROLE_ICON } from '../../../modules/studio/icons.js';
  import Layer from '../ui/Layer.svelte';
  import CopyImageItem from '../CopyImageItem.svelte';

  let { ver = null, vers = [], closing = false } = $props();

  let el = $state();
  // 挂进外壳给的节点；卸载时自己摘（节点已经不在原来的位置，Svelte 收不到）
  $effect(() => { const host = bench.capEl; if (host && el && el.parentNode !== host) host.appendChild(el); });
  $effect(() => () => el?.remove());

  const compact = $derived(layout.compact);
  const shell = getContext('sd-shell');
  const narrow = $derived(!compact && (shell?.rootW || 9999) < 900);
  const asset = $derived(ver?.asset || null);
  const svg = $derived(!!asset && isSvg(asset));
  const png = $derived(svg ? ver?.png || null : asset);
  const base = $derived(String(asset?.prompt || 'studio').replace(/[\\/:*?"<>|\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || 'studio');
  let exp = $state(null), more = $state(null);

  export function context(e) {
    if (!asset || closing) return;
    e.preventDefault();
    exp = null;
    const { clientX: x, clientY: y } = e;
    more = { getBoundingClientRect: () => ({ left: x, right: x, top: y, bottom: y, width: 0, height: 0 }) };
  }

  function save(a, name) {
    if (!a || saveInPage({ url: mediaSrc(a), name })) return;
    const x = document.createElement('a');
    x.href = mediaSrc(a); x.download = name;
    document.body.appendChild(x); x.click(); x.remove();
  }
  function viewer() {
    exp = null;
    const list = vers.map((v) => (isSvg(v.asset) && v.png ? v.png : v.asset));
    const i = Math.max(0, vers.indexOf(ver));
    openPreview(list.map((a) => vxItem(a, a.prompt, tc('名词', '生成图像'), 'image')), i);
  }
  // 「…」：先把作品拍下来再关菜单
  const act = (fn) => async () => { const a = asset; more = null; if (a) await fn(a); };
  const doRerun = act(async (a) => {
    closeFocus();
    const r = await rerun(a);
    if (!r?.ok && r?.error) showToast(r.error, r.reused ? undefined : 'err');
  });
  const doContinue = (id) => act((a) => { continueWith(a, id); });
  const doReuse = act((a) => { closeFocus(); reuseParams(a); });
  const doSave = act(async (a) => {
    const r = await saveAsset(a.id, studio.saveDir);
    if (r && r.ok !== false) showToast(t('已保存到工作空间')); else showToast(r?.error || t('保存失败'), 'err');
  });
  const doReveal = act((a) => {
    const p = String(a.wsPath || ''), i = p.lastIndexOf('/');
    closeFocus();
    studio.filesTarget = { dir: i > 0 ? p.slice(0, i) : '', open: p, seq: Date.now() };
    studio.side.tab = 'files';
    if (layout.expanded) studio.side.pinned = true; else studio.drawer = true;
    saveSide();
  });
  const doDelete = act(async (a) => {
    if (!(await uiConfirm(t('删除此作品？'), { detail: t('已保存到工作空间的文件不受影响。'), okLabel: t('删除'), type: 'warning', danger: true }))) return;
    const r = await deleteAsset(a.id);
    if (!r.ok) showToast(r.error ? t('删除失败：{reason}', { reason: r.error }) : t('删除失败'), 'err');
  });
  const conts = $derived(asset ? continueActions(asset).filter((c) => c.id !== 'edit') : []);
  const contIcon = (id) => (id === 'music' ? 'music' : id === 'voice' ? 'voice' : id === 'vref' ? 'ref' : ROLE_ICON[id] || 'image');
</script>

<div class="bw-cap" class:closing class:compact class:narrow class:zoomed={bw.zoomed} bind:this={el} hidden={!bench.capEl}>
  <div class="bw-zoom">
    <button class="bw-ib z" type="button" aria-label={t('缩小')} title={t('缩小')} disabled={!bw.zoomed} onclick={() => benchCtl.zoomBy?.(1 / 1.5)}>{@html icon('minus')}</button>
    <button class="bw-zv mono" type="button" aria-label={t('在适应和 100% 之间切换')} title={t('在适应和 100% 之间切换')}
      onclick={() => (compact ? benchCtl.zoomFit?.() : benchCtl.zoomToggle?.())}>{bw.pct}%</button>
    <button class="bw-ib z" type="button" aria-label={tc('zoom', '放大')} title={tc('zoom', '放大')} disabled={bw.pct >= 800} onclick={() => benchCtl.zoomBy?.(1.5)}>{@html icon('plus')}</button>
    <span class="vr" aria-hidden="true"></span>
  </div>
  <button class="bw-ib" type="button" aria-label={t('导出')} title={t('导出')} aria-haspopup="menu" aria-expanded={!!exp} disabled={!asset}
    onclick={(e) => { exp = exp ? null : e.currentTarget; }}>{@html icon('download')}</button>
  <button class="bw-ib" type="button" aria-label={t('更多')} title={t('更多')} aria-haspopup="menu" aria-expanded={!!more} disabled={!asset}
    onclick={(e) => { more = more ? null : e.currentTarget; }}>{@html icon('more')}</button>
</div>

{#if exp && asset}
  <Layer title={t('导出')} sub={'v' + (ver?.n || 1)} anchor={exp} trigger={exp} width={268} align="end" role="menu" onclose={() => (exp = null)}>
    {#if png}
      <button class="wm-i bw-mi" role="menuitem" onclick={() => { exp = null; save(png, base + '.png'); }}>{@html icon('image')}<span class="grow">PNG<small class="mono">{png.w && png.h ? `${png.w}×${png.h}` : ''}</small></span>{@html icon('download')}</button>
    {/if}
    {#if svg}
      <button class="wm-i bw-mi" role="menuitem" onclick={() => { exp = null; save(asset, base + '.svg'); }}>{@html icon('vector')}<span class="grow">{t('SVG 分层')}<small class="mono">image/svg+xml</small></span>{@html icon('download')}</button>
    {/if}
    <div class="wm-sep"></div>
    <button class="wm-i" role="menuitem" onclick={viewer}>{@html icon('open')}{t('在查看器中打开')}</button>
  </Layer>
{/if}
{#if more && asset}
  <Layer title={String(asset.prompt || t('（无提示词）')).replace(/\s+/g, ' ')} anchor={more} trigger={more} width={256} align="end" role="menu" onclose={() => (more = null)}>
    <CopyImageItem {asset} onclose={() => (more = null)} />
    <button class="wm-i" role="menuitem" onclick={doRerun}>{@html icon('reuse')}{t('重新生成')}</button>
    {#if conts.length}
      <div class="wm-sec">{t('继续')}</div>
      {#each conts as c (c.id)}<button class="wm-i" role="menuitem" onclick={doContinue(c.id)}>{@html icon(contIcon(c.id))}{c.label}</button>{/each}
    {/if}
    <div class="wm-sep"></div>
    <button class="wm-i" role="menuitem" onclick={doReuse}>{@html icon('sliders')}{t('复用参数')}</button>
    {#if asset.wsPath}
      <button class="wm-i" role="menuitem" onclick={doReveal}>{@html icon('reveal')}{t('在文件中显示')}</button>
    {:else}
      <button class="wm-i" role="menuitem" onclick={doSave}>{@html icon('save')}{t('保存到工作空间')}</button>
    {/if}
    <div class="wm-sep"></div>
    <button class="wm-i danger" role="menuitem" onclick={doDelete}>{@html icon('trash')}{t('删除')}</button>
  </Layer>
{/if}
