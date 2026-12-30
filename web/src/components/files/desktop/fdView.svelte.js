// 工作空间 · 桌面版（FilesDesktop）的打开与查看器：同文件夹的图片视频组成画廊、文档组成翻页序列；查看器里的改名 / 删除；关掉后回位高亮。
// （空格的快速查看是另一张从图标长出来的卡片，见 fdQuick.svelte.js；双击、回车、菜单里的「预览」才进这里的查看器。）
// P 是外壳（FilesDesktop.svelte）交出来的状态与动作视图，见那边的 P。
import { uiConfirm } from '../../../lib/dialogs.js';
import { tick, untrack } from 'svelte';
import { closePreview, cloudFileUrl, preview, previewRemove, previewReplace } from '../../../lib/preview.svelte.js';
import { nativeWorkspaceOpen, nativeWorkspaceOpenWith, nativeWorkspaceReveal, nativeWorkspaceSaveAs, shellNeedsPageDownload } from '../../../lib/nativeDesktop.js';
import { downloadWithToast } from '../../../lib/download/withToast.js';
import { isEn, t, tr } from '../../../lib/i18n.js';
import { extOf, kindOf as fkKind } from '../../../lib/fileKinds.js';
import { buildSequence, rectOf } from '../../../lib/fileGrid.js';
import { askRename } from '../../../lib/renamePrompt.js';
import { baseKey } from '../../../lib/files/common.js';
import { EXEC_EXTS, joinPath, relUnder } from './fdLook.js';

export function createFdView(P) {
  // 额外位置（loc-* / 各盘）里打开的文件，绝对路径要是落在 primary（库）根内，就换算成 primary 的 rel：
  // md 双链 / 出链 / 反链 / 插图、服务端转 PDF、视频流都只认 primary（＝服务端的身份文件根），
  // 不换的话同一篇笔记从「E 盘」点进去链接全断、图裂（M10/T10）。不在库里的照旧按原位置走。
  function primaryRelOf(rel) {
    if (!P.nativeOk || !P.nativeFs || P.locationId === 'primary' || !P.curLoc?.abs) return null;   // 连远端时没有「库」可换算
    const rootAbs = P.locations.find((l) => l.id === 'primary')?.abs;
    if (!rootAbs) return null;
    const r = relUnder(rootAbs, joinPath(P.curLoc.abs, rel));
    return r ? r : null;
  }
  const srcItem = (it, kind) => {
    const pr = primaryRelOf(it.rel);
    return { origin: 'cloud', rel: pr ?? it.rel, name: it.name, kind, mt: it.mtime, ws: P.wsRoot, nativeLocation: P.nativeFs ? (pr != null ? 'primary' : P.locationId) : '' };
  };
  // —— 打开：同文件夹的图片与视频按列表顺序组成一个画廊，文档组成前后翻页序列，音频自成一组（lib/fileGrid.js buildSequence）——
  // 描述带上大小 / 修改时间 / 宽高 / 时长（查看器先按比例占好位、信息面板直接有数），图片视频再带格子在屏上的矩形（从它放大进入、关时缩回）。
  let openMap = null;          // 查看器里每一项的 key → 列表里的那一项（查看器里改名 / 删除、关闭后定位都靠它）
  let lastRel = '';            // 查看器里最后看的那一项
  const srcOf = (it) => (it?.key && (openMap?.get(it.key) || openMap?.get(baseKey(it.key)))) || null;
  function descOf(f, els) {
    const k = fkKind(f.name);
    const d = { ...srcItem(f, k), size: f.size, mt: f.mtime };
    const m = P.metaOf(f);
    if (m?.w > 0 && m?.h > 0) { d.width = m.w; d.height = m.h; }
    if (m?.dur > 0) d.duration = m.dur;
    if (k === 'image' || k === 'video') {
      const el = els?.get(f.rel);
      const r = rectOf(el?.querySelector('.fd-thb > img.ok') || el?.querySelector('.fd-ic'), P.rowsEl);
      if (r) d.originRect = r;
      const th = P.thumbUrl(f);
      if (th) d.thumbUrl = th;
    }
    return d;
  }
  function startPreview(seq, index) {
    const els = P.cellEls();
    P.openPreview(seq.map((f) => descOf(f, els)), index, { actions: viewerActs() });
    if (!preview.open) return;
    openMap = new Map(preview.items.map((x, i) => [x.key, seq[i]]));
    lastRel = seq[index]?.rel || '';
  }
  // 应用级弹窗（改名框 / 确认框，挂在 body 上）结算后焦点可能掉到 BODY（打开它的元素在等待期间被重绘掉了）：
  // 还给打开前的元素；它不在了就给查看器根，查看器没开就给当前行 / 列表。弹窗退场动画约 220ms，前后各补一次。
  function refocusAfterDialog(ret) {
    const fix = () => {
      const a = document.activeElement;
      if (a && a !== document.body && a !== document.documentElement) return;
      const vw = preview.open ? document.querySelector('.vw-root') : null;
      const el = ret?.isConnected && ret !== document.body ? ret : vw || P.rowsEl;
      try { el?.focus({ preventScroll: true }); } catch {}
    };
    setTimeout(fix, 0);
    setTimeout(fix, 280);
  }
  // 查看器里的提示出在查看器自己的 toast 层（本页的 toast 在 z 300 的查看器下面，看不见）
  const sayIn = (vctx, m, kind = 'err') => (vctx?.toast ? vctx.toast(m, { kind, ms: 3200 }) : P.toast(m));
  // 改名框的明暗跟着所在的查看器走：媒体（图 / 视频 / 音频）恒暗，文档类跟随本页明暗（与删除确认框一致）
  const renameDark = (it) => (['image', 'video', 'audio'].includes(it?.kind) ? true : undefined);
  // 查看器顶栏 / 菜单里的动作（kit/actions.js）：发送给 AI 先关查看器再弹本页的对话框；改名用挂在 body 上的应用级改名框
  // （本页的弹层在 .fd-root 的层叠上下文里，压不过 z-index 300 的查看器）；删除先确认，删掉后停在下一项、删空就关。
  // 第二个参数是查看器给的 { toast }（失败提示出在查看器里）。
  function viewerActs() {
    const a = {};
    if (P.serverOps || P.pcFs) a.sendAi = (it) => {
      const f = srcOf(it);
      if (!f) return;
      closePreview();
      P.ai.open(f);
    };
    a.rename = async (it, vctx) => {
      const f = srcOf(it);
      if (!f) return;
      const ret = document.activeElement;
      const name = (await askRename(f.name, { touch: false, dark: renameDark(it) }))?.trim();
      refocusAfterDialog(ret);
      if (!name || name === f.name) return;
      try { await P.fsRename(f.rel, name); } catch (e) { sayIn(vctx, t('重命名失败：{reason}', { reason: tr(e.message || '') })); return; }
      const parent = P.parentOf(f.rel);
      const nf = { ...f, name, rel: (parent ? parent + '/' : '') + name };
      const i = preview.items.findIndex((x) => x.key === it.key);
      if (i >= 0 && openMap) {
        openMap.delete(baseKey(it.key));
        previewReplace(i, descOf(nf, null));
        openMap.set(preview.items[i].key, nf);
      }
      lastRel = nf.rel;
      P.refresh();
    };
    a.trash = async (it, vctx) => {
      const f = srcOf(it);
      if (!f) return;
      const ask = P.nativeFs ? t('将「{name}」移到回收站？', { name: f.name }) : t('删除「{name}」？', { name: f.name });
      const okLabel = isEn() ? (P.nativeFs ? t('移到回收站') : t('删除')) : undefined;
      const ret = document.activeElement;
      const ok = await uiConfirm(ask, { detail: P.nativeFs ? '' : t('云端工作空间中的删除操作无法撤销。'), okLabel, danger: true });
      refocusAfterDialog(ret);
      if (!ok) return;
      try { await P.fsRemove(f.rel); } catch (e) { sayIn(vctx, t('删除失败：{reason}', { reason: tr(e.message || '') })); return; }
      P.sizesTouched([f.rel]);
      const i = preview.items.findIndex((x) => x.key === it.key);
      openMap?.delete(baseKey(it.key));
      if (i >= 0) previewRemove(i);
      P.refresh();
    };
    return a;
  }
  // 关掉查看器：选中最后看的那一项，不在可视区就把列表滚过去（只滚本页列表，不牵动外层宿主），再短暂描一圈蓝——人知道刚才看到哪儿了
  let flashRel = $state('');
  let flashTimer = 0;
  $effect(() => {
    const open = preview.open, cur = preview.items[preview.index];
    untrack(() => {
      if (!openMap) return;
      if (open) { const f = srcOf(cur); if (f) lastRel = f.rel; return; }
      openMap = null;
      if (lastRel) revealAfterClose(lastRel);
    });
  });
  async function revealAfterClose(rel) {
    if (!P.rowOf(rel)) return;
    P.single(rel);
    await tick();
    const el = P.elOf(rel);
    if (el) P.ensureVisible(el, true);
    flashRel = rel;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => (flashRel = ''), 1400);
  }
  $effect(() => () => clearTimeout(flashTimer));

  function openItem(it) {
    if (it.isDir) { P.openDir(it); return; }
    const ext = extOf(it.name);
    if (fkKind(it.name) !== 'other') {
      const { seq, index } = buildSequence(P.rows, it, { same: (a, b) => a.rel === b.rel });
      startPreview(seq, index);
      return;
    }
    // 可执行文件不因双击直接运行（右键仍可显式「用默认应用打开」）；其余类型交系统关联。
    if (EXEC_EXTS.includes(ext)) {
      if (!P.nativeFs) { doDownload(it); return; }
      doReveal(it); P.toast(t('已在文件资源管理器中显示该可执行文件。右键单击即可打开。')); return;
    }
    if (!P.nativeFs) { doDownload(it); return; }   // 云端没有「交给系统关联程序」这回事，落到下载
    doOpen(it);
  }
  const doOpen = (it) => nativeWorkspaceOpen(it.rel, P.locationId).catch((e) => P.toast(t('打开失败：{reason}', { reason: tr(e.message || '') })));
  const doOpenWith = (it) => nativeWorkspaceOpenWith(it.rel, P.locationId).catch((e) => P.toast(t('打开方式失败：{reason}', { reason: tr(e.message || '') })));
  const doReveal = (it) => nativeWorkspaceReveal(it.rel, P.locationId).catch((e) => P.toast(t('定位失败：{reason}', { reason: tr(e.message || '') })));
  function doSaveAs(it) {
    nativeWorkspaceSaveAs(it.rel, P.locationId)
      .then((r) => { if (!r?.canceled) P.toast(t('已保存到「{path}」', { path: r.path })); })
      .catch((e) => P.toast(t('保存失败：{reason}', { reason: tr(e.message || '') })));
  }
  // 云端通道的「另存为」＝浏览器下载（&dl=1 让服务端带上 Content-Disposition）。
  function doDownload(it) {
    const href = cloudFileUrl(it.rel, { dl: true, ws: P.wsRoot });
    if (shellNeedsPageDownload()) { downloadWithToast({ url: href, name: it.name }); return; }
    const a = document.createElement('a');
    a.href = href; a.download = it.name; document.body.appendChild(a); a.click(); a.remove();
  }


  return {
    get doDownload() { return doDownload; },
    get doOpen() { return doOpen; },
    get doOpenWith() { return doOpenWith; },
    get doReveal() { return doReveal; },
    get doSaveAs() { return doSaveAs; },
    get flashRel() { return flashRel; }, set flashRel(v) { flashRel = v; },
    get openItem() { return openItem; },
    get refocusAfterDialog() { return refocusAfterDialog; },
  };
}
