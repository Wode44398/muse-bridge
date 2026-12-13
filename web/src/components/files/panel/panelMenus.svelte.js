// 工作空间（手机 FilesPanel）各处菜单里排什么：位置、祖先（路径里的「···」）、加号、显示方式、长按 / 行尾「···」、多选的「更多」、位置管理。
// 每个菜单是一份 spec（见 PanelMenu.svelte）：快捷格、列表、分组小标题、删除段；显隐条件与重构前逐条一致，只是换了排法。
// 一类信息一个入口：「在哪」只有位置菜单这一处——服务器上的位置和这台手机 / 这台电脑上的位置分两组列，当前项带勾。
// P 是外壳（FilesPanel.svelte）交出来的状态与动作视图，见那边的 P。
import { t, tc, tr } from '../../../lib/i18n.js';
import { pluginOn } from '../../../lib/state.svelte.js';
import { canPreview } from '../../../lib/fileKinds.js';
import { canAllFiles, hasShareMany } from '../../../lib/localfs.js';
import { kindOf } from '../../../lib/files/common.js';
import { compactPath, pathLeaf } from '../../../lib/files/pickerRecents.js';
import { G, dirIcon, ln, locGlyph, locIconOf, locLabel } from './panelLook.js';
import { panelPluginOpenItems } from './panelPluginOpen.js';

export function createPanelMenus(P) {
  // —— 位置：服务器 / 这台手机 / 这台电脑 ——
  const locGroups = $derived.by(() => {
    const srv = [], dev = [];
    if (P.desktopNative && !P.pcLocal) {
      for (const loc of P.desktopLocations) srv.push({ label: tr(loc.name), icon: locIconOf(loc.id === 'primary' ? 'ws' : 'drive'), checked: loc.id === P.desktopLocationId, onclick: () => P.selectDesktopLocation(loc.id) });
      srv.push({ label: t('添加电脑位置…'), icon: G.plus, onclick: P.addDesktopLocation });
    } else if (P.showCloudLocs) {
      for (const l of P.cloudLocs) srv.push({ label: l.id === 'ws' ? t('工作空间') : locLabel(l), icon: locGlyph(l), checked: P.ws === 'cloud' && l.id === P.cloudLocId, onclick: () => P.selectCloudLoc(l.id) });
    } else if (!P.fenced && !P.readonly) {
      srv.push({ label: t('工作空间'), icon: locIconOf('ws'), checked: P.ws === 'cloud', onclick: () => P.selectCloudLoc('ws') });
    }
    // 对话文件夹：起点（会话目录）走远了一键回去
    if (P.convAbs) srv.push({ label: t('对话文件夹'), detail: P.convName, icon: locIconOf('session'), onclick: P.goConv });
    if (P.pcAvail) {
      for (const loc of P.desktopLocations) dev.push({ label: tr(loc.name), icon: locIconOf(loc.id === 'primary' ? 'pc' : 'drive'), checked: P.pcLocal && !P.pcHome && loc.id === P.desktopLocationId, onclick: () => P.goPcLoc(loc.id) });
      dev.push({ label: P.desktopLocations.length ? t('管理位置…') : t('这台电脑'), icon: locIconOf('pc'), checked: P.pcLocal && P.pcHome, onclick: () => P.pickWs('local', { home: true }) });
    } else if (P.localAvail && !P.guest && !P.readonly && !P.wsPick) {
      const at = P.isLocal ? P.stack[1]?.path ?? '' : null;
      if (P.multiRoot) for (const r of P.roots) dev.push({ label: r.name, icon: r.mode === 'all' ? locIconOf('phone') : G.folder, checked: at === r.id, onclick: () => P.goLocal(r.id) });
      dev.push({ label: P.multiRoot && P.roots.length ? t('管理位置…') : t('这台手机'), icon: locIconOf('phone'), checked: P.isLocal && (!P.multiRoot || !P.roots.length || at === ''), onclick: () => P.pickWs('local', { home: true }) });
    }
    return { srv, dev, devTitle: P.pcAvail ? t('这台电脑') : t('这台手机') };
  });
  // 位置胶囊点开有没有东西可换：只有一条且无最近选定时，胶囊不带展开箭头
  const hasRecents = $derived(P.wsPick && (P.pickerRecents?.length || 0) > 0);
  const locChoice = $derived(locGroups.srv.length + locGroups.dev.length > 1 || hasRecents);
  function locSpec() {
    const { srv, dev, devTitle } = locGroups;
    const items = [];
    if (srv.length) { if (dev.length || hasRecents) items.push({ head: t('服务器') }); items.push(...srv); }
    if (hasRecents) {
      items.push({ head: t('最近选定') });
      for (const abs of P.pickerRecents.slice(0, 5)) {
        items.push({ label: pathLeaf(abs), detail: compactPath(abs, 28), icon: G.clock, onclick: () => P.jumpToAbs?.(abs) });
      }
    }
    if (dev.length) { items.push({ head: devTitle }); items.push(...dev); }
    return { items };
  }
  // 路径里的「···」：从位置根到上一级，一层一行
  const crumbSpec = () => ({ items: P.stack.slice(0, -1).map((pg, i) => ({ label: pg.title, icon: i ? G.folder : P.rootIcon(21), onclick: () => P.popTo(i) })) });

  // —— 位置管理（位置主页里每一行的「···」）——
  const rootSpec = (r) => ({ cap: r.name, items: [
    ...(r.mode !== 'all' ? [{ label: t('重新选择文件夹'), icon: G.folder, onclick: () => P.doReselect(r) }, { sep: true }] : []),
    { label: t('移除此位置'), icon: G.remove, danger: true, onclick: () => P.doRemove(r) },
  ] });
  const pcLocSpec = (loc) => ({ cap: P.pcLocAbs[loc.id] || tr(loc.name), items: [
    { label: t('在文件资源管理器中显示'), icon: G.reveal, onclick: () => P.revealPcLoc(loc) },
    ...(loc.removable ? [{ sep: true }, { label: t('移除此位置'), icon: G.remove, danger: true, onclick: () => P.removePcLoc(loc) }] : []),
  ] });
  const addLocSpec = () => ({ cap: t('添加本地位置'), items: [
    { label: t('选择手机文件夹'), icon: G.folderAdd, disabled: P.localPicking, onclick: P.doPickLocal },
    ...(canAllFiles() ? [{ label: t('整个手机存储'), icon: G.phone, disabled: P.localPicking, onclick: P.doPickAll }] : []),
  ] });

  // —— 加号 ——
  const addSpec = () => ({ items: [
    { label: t('新建文件夹'), icon: G.folderAdd, onclick: () => P.newFolder() },
    { label: t('新建 Markdown 文件'), icon: G.fileAdd, onclick: () => P.newMarkdown() },
    { sep: true },
    { label: P.desktopNative ? t('导入文件…') : t('上传文件'), icon: G.upload, onclick: P.pickUpload },
    ...(P.desktopNative ? [{ label: t('导入文件夹…'), icon: G.folderAdd, onclick: P.pickDirectoryImport }] : []),
    ...(P.desktopNative && !P.pcLocal ? [{ label: t('添加电脑位置…'), icon: G.pcAdd, onclick: P.addDesktopLocation }] : []),
  ] });

  // —— 顶栏「···」：显示方式 / 排序 / 隐藏项 / 选择。同一个排序键再点一下＝反过来 ——
  function viewSpec() {
    const pg = P.top, L = [];
    if (pg?.gridOn) {
      L.push({ head: tc('files', '显示') });
      for (const [k, label] of [['list', t('列表')], ['grid', t('图标')], ['large', t('大图标')]]) L.push({ label, icon: G[k], checked: pg.viewMode === k, onclick: () => P.setView(k) });
      L.push({ head: t('排序（再点一次反过来）') });
      for (const [k, label] of [['name', t('名称')], ['mtime', t('修改日期')], ['size', t('大小')], ['type', t('种类')]]) {
        const on = P.sortPref.key === k;
        L.push({ label, checked: on, icon: on ? G[P.sortPref.dir === 1 ? 'sortUp' : 'sortDown'] : '', detail: on ? (P.sortPref.dir === 1 ? t('升序') : t('降序')) : '', onclick: () => P.setSort(k) });
      }
    }
    const tail = [];
    if (pg?.hidSwitch) tail.push({ label: P.showHidden ? t('收起隐藏项') : t('显示隐藏项'), icon: P.showHidden ? G.eyeOff : G.eye, detail: t('{n} 项', { n: pg.hidTotal }), onclick: P.toggleHidden });
    if (P.canSelect && pg && (pg.showFolders.length || pg.showFiles.length)) tail.push({ label: tc('files', '选择'), icon: G.select, onclick: () => P.enterSelect() });
    if (P.wsPick) tail.push({ label: t('直达路径…'), icon: G.goto, onclick: () => P.openGotoDlg?.() });
    if (tail.length && L.length) L.push({ sep: true });
    L.push(...tail);
    // 图标只在「显示」和带方向的那一行上有：别的行留着那一列对齐
    return { items: L };
  }
  const viewMenuOn = $derived(!!P.top && (P.top.gridOn || P.top.hidSwitch || P.wsPick));

  // —— 长按 / 行尾「···」/ 多选时拎起来：快捷四格 + 列表 + 删除段 ——
  function itemSpec(list) {
    const it = list[0], multi = list.length > 1;
    const act = (k) => () => P.itemAct(k, list);
    const writable = !P.readonly;
    const canAi = writable && !P.guest && !P.wsPick && (!P.desktopExtra || P.pcLocal) && !(P.isLocal && list.some((x) => x.isDir));
    const canLink = writable && !P.guest && !P.wsPick && !P.isLocal && !P.desktopExtra && pluginOn('share');
    const canMove = (!P.isLocal || P.localOps.move) && writable, canCopy = (!P.isLocal || P.localOps.copy) && writable;
    const canDel = (!P.isLocal || P.localOps.del) && writable;
    const del = canDel ? [{ sep: true }, { label: P.trashing ? (multi ? t('把 {n} 项移到回收站', { n: list.length }) : t('移到回收站')) : (multi ? t('删除 {n} 项', { n: list.length }) : t('删除')), icon: G.trash, danger: true, onclick: act('delete') }] : [];
    if (multi) {
      // 系统分享（app 里）：本地文件一次带多项要新 apk；云端走一条链接带多项
      const sys = !P.wsPick && P.isLocal && P.canShare && hasShareMany() && list.every((x) => !x.isDir);
      const quick = [];
      if (canAi) quick.push({ label: t('发给 AI'), icon: ln('sendAi', 22), onclick: act('ai') });
      if (sys || canLink) quick.push({ label: t('分享'), icon: ln('share', 22), onclick: act(sys ? 'share' : 'sharelink') });
      if (canMove) quick.push({ label: t('移动到'), icon: ln('move', 22), onclick: act('move') });
      if (canCopy) quick.push({ label: t('复制到'), icon: ln('copy', 22), onclick: act('copy') });
      const items = [];
      if (P.canZip) items.push({ label: t('压缩成一个存档…'), icon: G.zip, onclick: act('compress') });
      return { cap: t('已选 {n} 项', { n: list.length }), quick, items: [...items, ...del] };
    }
    if (P.wsPick) {
      const canDup = writable && !P.isLocal && !P.desktopNative;
      const hero = it.isDir
        ? { label: P.ctaVerb || t('选为工作空间'), detail: it.name, icon: ln('folderCheck', 20, 1.9), onclick: act('pick') }
        : null;
      const quick = [
        writable && { label: t('改名'), icon: ln('rename', 22), onclick: act('rename') },
        canDup && { label: t('副本'), icon: ln('duplicate', 22), onclick: act('duplicate') },
        canCopy && { label: t('复制'), icon: ln('copy', 22), onclick: act('copy') },
        canMove && { label: t('移动'), icon: ln('move', 22), onclick: act('move') },
      ].filter(Boolean);
      const L = [];
      if (it.isDir) L.push({ label: t('打开文件夹'), icon: G.folder, onclick: act('openDir') });
      else if (canPreview(it.name)) L.push({ label: t('预览'), icon: G.preview, onclick: act('preview') });
      if (P.absOk) L.push({ label: t('复制路径'), icon: G.link, onclick: act('copyPath') });
      if (!it.isDir && !P.isLocal && !P.desktopExtra && kindOf(it.name) === 'zip' && writable) L.push({ label: t('解压'), icon: G.unzip, onclick: act('extract') });
      if (P.canZip) L.push({ label: t('压缩…'), icon: G.zip, onclick: act('compress') });
      if (P.canSelect) L.push({ label: t('多选'), icon: G.select, onclick: act('select') });
      L.push({ label: t('显示简介'), icon: G.info, onclick: act('info') });
      return { hero, cap: hero ? '' : it.name, quick, items: [...L, ...del] };
    }
    const sysShare = writable && !P.guest && !P.desktopNative && P.canShare && !it.isDir;
    const canRename = (!P.isLocal || P.localOps.rename) && writable;
    const canDl = !it.isDir && !P.isLocal;
    // 快捷格最多四个，按用得多的排；放不下的落到列表里
    const cand = [
      canAi && { k: 'ai', label: t('发给 AI'), ic: 'sendAi' },
      (sysShare || canLink) && { k: sysShare ? 'share' : 'sharelink', label: t('分享'), ic: 'share' },
      canRename && { k: 'rename', label: t('改名'), ic: 'rename' },
      P.canSelect && { k: 'select', label: tc('files', '选择'), ic: 'select' },
      canDl && { k: 'download', label: P.desktopNative ? t('另存为') : t('下载'), ic: 'download' },
      { k: 'info', label: t('简介'), ic: 'info' },
    ].filter(Boolean);
    const quick = cand.slice(0, 4), inQuick = new Set(quick.map((x) => x.k));
    const L = [];
    const add = (cond, label, k, icon) => { if (cond && !inQuick.has(k)) L.push({ label, icon, onclick: act(k) }); };
    add(!it.isDir && canPreview(it.name), t('预览'), 'preview', G.preview);
    add(P.desktopNative, t('用默认应用打开'), 'open', G.external);
    add(P.desktopNative, t('在文件资源管理器中显示'), 'reveal', G.reveal);
    add(sysShare && canLink, tc('files', '分享链接'), 'sharelink', G.link);
    add(canDl, P.desktopNative ? t('另存为…') : t('下载到本地'), 'download', G.download);
    add(!it.isDir && (P.canOpenWith || P.desktopNative), t('打开方式'), 'openwith', G.external);
    for (const x of panelPluginOpenItems(P, it)) L.push({ label: x.label, icon: G.external, onclick: x.onclick });
    add(!it.isDir && !P.isLocal && !P.desktopExtra && kindOf(it.name) === 'zip' && writable, t('解压'), 'extract', G.unzip);
    add(P.canZip, t('压缩…'), 'compress', G.zip);
    add(canMove, t('移动到…'), 'move', G.move);
    add(canCopy, t('复制到…'), 'copy', G.copy);
    add(true, t('显示简介'), 'info', G.info);
    return { quick: quick.map((x) => ({ label: x.label, icon: ln(x.ic, 22), onclick: act(x.k) })), items: [...L, ...del] };
  }
  // 多选动作栏的「更多」
  function actMoreSpec(list) {
    const act = (k) => () => P.itemAct(k, list), one = list.length === 1, L = [];
    if (!P.wsPick && (!P.isLocal || P.localOps.copy) && !P.readonly) L.push({ label: t('复制到…'), icon: G.copy, onclick: act('copy') });
    if (P.wsPick && one && !P.isLocal && !P.desktopNative && !P.readonly) L.push({ label: t('创建副本'), icon: G.duplicate, onclick: act('duplicate') });
    if (P.canZip) L.push({ label: one ? t('压缩…') : t('压缩成一个存档…'), icon: G.zip, onclick: act('compress') });
    if (one && (!P.isLocal || P.localOps.rename) && !P.readonly) L.push({ label: t('改名'), icon: G.rename, onclick: act('rename') });
    if (P.wsPick && one && P.absOk) L.push({ label: t('复制路径'), icon: G.link, onclick: act('copyPath') });
    if (one) L.push({ label: t('显示简介'), icon: G.info, onclick: act('info') });
    return { items: L };
  }
  // 菜单里某一项对一组文件做什么
  function itemAct(k, list) {
    const it = list[0];
    const names = list.map((x) => x.name);
    if (k === 'pick') { if (it?.isDir) P.onPickWs?.(P.absOfRel(P.itemRel(it))); }
    else if (k === 'openDir') { if (it?.isDir) P.enterDir(it); }
    else if (k === 'duplicate') P.duplicateItem(it);
    else if (k === 'copyPath') P.copyPathText(P.absOfRel(P.itemRel(it)));
    else if (k === 'preview') P.openFile(it);
    else if (k === 'info') P.showInfo(it);
    else if (k === 'rename') { if (P.selecting) P.exitSelect(); P.startRename(it); }
    else if (k === 'delete') (list.length > 1 ? P.deleteMany(list) : P.doDelete(it));
    else if (k === 'select') P.enterSelect(it.name);
    else if (k === 'ai') P.sendAi(list);
    else if (k === 'share') P.shareSys(list);
    else if (k === 'sharelink') P.shareLink(list);
    else if (k === 'move') P.openMovePicker(names, 'move', it.parent ?? P.path);
    else if (k === 'copy') P.openMovePicker(names, 'copy', it.parent ?? P.path);
    else if (k === 'download') P.download(P.itemRel(it));
    else if (k === 'openwith') P.doOpenWith(it);
    else if (k === 'open') P.doDesktopOpen(it);
    else if (k === 'reveal') P.doDesktopReveal(it);
    else if (k === 'extract') P.doExtract(it);
    else if (k === 'compress') P.doCompress(list);
  }
  // 从按钮长出来的那些：按种类取 spec
  function btnSpec(kind, arg) {
    if (kind === 'loc') return locSpec();
    if (kind === 'crumb') return crumbSpec();
    if (kind === 'add') return addSpec();
    if (kind === 'addloc') return addLocSpec();
    if (kind === 'view') return viewSpec();
    if (kind === 'root') return rootSpec(arg);
    if (kind === 'pcloc') return pcLocSpec(arg);
    if (kind === 'actmore') return actMoreSpec(arg);
    return null;
  }
  /** 文件夹在菜单 / 面板里的小图标 */
  const dirIc = (it, size = 21) => dirIcon(it, size, P.meta[it.name]);

  return {
    get btnSpec() { return btnSpec; },
    get dirIc() { return dirIc; },
    get itemAct() { return itemAct; },
    get itemSpec() { return itemSpec; },
    get locChoice() { return locChoice; },
    get viewMenuOn() { return viewMenuOn; },
  };
}
