// 工作空间 · 桌面版（FilesDesktop）的纯展示件：绝对路径换算、可执行类型名单、日期 / 种类文案、图标与线稿、缩略图的框、两个输入框动作。
import { isEn, locale, t } from '../../../lib/i18n.js';
import { extOf, kindOf as fkKind, officeCat } from '../../../lib/fileKinds.js';
import { GRID_THUMB_EXT } from '../../../lib/fileGrid.js';
import { dirBadge, fileIcon as fiFile, folderIcon as fiFolder, locIcon as fiLoc, locKind, resolve as fiResolve } from '../../../lib/fileIcons.js';
import { VI } from '../../../lib/viewerIcons.js';
import { kindOf } from '../../../lib/files/common.js';

// —— 绝对路径（Windows 盘符 / UNC / POSIX 三种形态）——
export const isWinAbs = (p) => /^[A-Za-z]:|^\\\\/.test(String(p || ''));
export const sepOf = (p) => (isWinAbs(p) ? '\\' : '/');
// 统一分隔符、去掉尾分隔符（'E:\' → 'E:'，'/' → ''）；比较用 foldAbs（Windows 不分大小写）
export const normAbs = (p) => { const s = String(p || ''); return (isWinAbs(s) ? s.replace(/\//g, '\\') : s).replace(/[\\/]+$/, ''); };
export const foldAbs = (p) => { const s = normAbs(p); return isWinAbs(s) ? s.toLowerCase() : s; };
// 盘根 'E:\' 直接去掉尾分隔符会变成 'E:'（Windows 上那是「E 盘当前目录」），所以只在没有尾分隔符时才补
export function joinPath(base, rel) {
  const b = String(base || ''), sep = sepOf(b);
  const r = String(rel || '').split(/[\\/]+/).filter(Boolean).join(sep);
  if (!r) return b;
  return /[\\/]$/.test(b) ? b + r : b + sep + r;
}
// target 在 root 之内 → root 相对路径（'/' 分隔，''=就是根）；不在 → null
export function relUnder(root, target) {
  const r = foldAbs(root), tg = foldAbs(target), sep = sepOf(target);
  if (tg === r) return '';
  if (!tg.startsWith(r + sep)) return null;
  return normAbs(target).slice(normAbs(root).length + 1).split(/[\\/]+/).filter(Boolean).join('/');
}
// 绝对路径拆成地址栏各段：[{ label, abs }]，首段是盘符 / UNC 共享 / '/'
export function splitAbs(abs) {
  const a = String(abs || '');
  if (!isWinAbs(a)) {
    const parts = a.split('/').filter(Boolean);
    return [{ label: '/', abs: '/' }, ...parts.map((p, i) => ({ label: p, abs: '/' + parts.slice(0, i + 1).join('/') }))];
  }
  const norm = normAbs(a);
  const unc = norm.match(/^\\\\[^\\]+\\[^\\]+/);
  const head = unc ? unc[0] : norm.slice(0, 2).toUpperCase();
  const parts = norm.slice(head.length).split('\\').filter(Boolean);
  return [{ label: head, abs: unc ? head : head + '\\' }, ...parts.map((p, i) => ({ label: p, abs: head + '\\' + parts.slice(0, i + 1).join('\\') }))];
}
export const baseName = (p) => normAbs(p).split(/[\\/]/).filter(Boolean).pop() || String(p || '');
export function addrFocus(node) { node.focus(); node.select(); }
// 双击不直接运行的可执行类型（右键仍可显式「用默认应用打开」）——这是安全名单，不是类型词表
export const EXEC_EXTS = ['exe', 'msi', 'bat', 'cmd', 'com', 'scr', 'lnk'];
// 重命名输入框：自动聚焦并选中主文件名（不含扩展名），键盘事件不外泄给全局快捷键。
// 选区要等一拍：use: 先于 bind:value 执行，此刻 value 还是空串，当场 setSelectionRange 等于什么都没选，
// 随后填值光标落到末尾——F2 改名 / 新建后键入就成了在旧名后面追加（「未命名.md周报」）。
export function renameInput(node) {
  node.focus();
  queueMicrotask(() => {
    if (document.activeElement !== node) return;
    const dot = node.value.lastIndexOf('.');
    node.setSelectionRange(0, dot > 0 ? dot : node.value.length);
  });
}
// 日期交给 Intl（按界面语言）：中文仍是「9月28日 15:04 / 2025/09/28 15:04 / 2025年9月28日 15:04」，
// 英文按 GLOSSARY §1.9 出 12 小时制「Sep 28, 3:04 PM / Sep 28, 2025, 3:04 PM」。
export const dtf = (d, o) => new Intl.DateTimeFormat(locale(), o).format(d);
export function fmtTime(ms) {
  if (!ms) return '';
  const d = new Date(ms), now = new Date(), en = isEn();
  const p = (n) => String(n).padStart(2, '0');
  const hm = en ? dtf(d, { hour: 'numeric', minute: '2-digit' }) : `${p(d.getHours())}:${p(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return t('今天 {time}', { time: hm });
  const yd = new Date(now); yd.setDate(now.getDate() - 1);
  if (d.toDateString() === yd.toDateString()) return t('昨天 {time}', { time: hm });
  const sameYear = d.getFullYear() === now.getFullYear();
  if (en) return dtf(d, { ...(sameYear ? {} : { year: 'numeric' }), month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return dtf(d, sameYear ? { month: 'long', day: 'numeric' } : { year: 'numeric', month: '2-digit', day: '2-digit' }) + ' ' + hm;
}
export function fmtFull(ms) {
  if (!ms) return '—';
  const d = new Date(ms), p = (n) => String(n).padStart(2, '0');
  if (isEn()) return dtf(d, { dateStyle: 'medium', timeStyle: 'short' });
  return dtf(d, { year: 'numeric', month: 'long', day: 'numeric' }) + ` ${p(d.getHours())}:${p(d.getMinutes())}`;
}
// 「类型」列：扩展名 + 类别（PNG 图片 / PNG image）；英文语序与中文一致但要小写名词，故每类一个带 {ext} 的键
export const KIND_LABEL = {
  img: (ext) => t('{ext} 图片', { ext }),
  mov: (ext) => t('{ext} 视频', { ext }),
  audio: (ext) => t('{ext} 音频', { ext }),
  pdf: () => t('PDF 文稿'),
  zip: (ext) => t('{ext} 压缩归档', { ext }),
  md: (ext) => (isEn() ? t('Markdown 文件') : `${ext} Markdown`),   // 中文仍是「MD Markdown」；英文「MD Markdown」读着像重复，改用 Windows 口吻的类型名（110px 类型列放得下）
  text: (ext) => t('{ext} 文本', { ext }),
  html: (ext) => t('{ext} 网页', { ext }),
  apk: (ext) => t('{ext} 安装包', { ext }),
};
// Office 三类按 Windows / Finder 的口吻叫「Word 文稿」「Excel 表格」「PPT 演示文稿」；OpenDocument / RTF 不是微软格式，前面挂扩展名
export const MS_OFFICE = new Set(['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx']);
export const OFFICE_LABEL = {
  word: (ms, ext) => (ms ? t('Word 文稿') : t('{ext} 文稿', { ext })),
  sheet: (ms, ext) => (ms ? t('Excel 表格') : t('{ext} 表格', { ext })),
  slides: (ms, ext) => (ms ? t('PPT 演示文稿') : t('{ext} 演示文稿', { ext })),
};
export function typeLabel(it) {
  if (it.isDir) return t('文件夹');
  const ext = extOf(it.name);
  if (!ext) return t('文件');
  const oc = officeCat(it.name);
  if (oc && OFFICE_LABEL[oc]) return OFFICE_LABEL[oc](MS_OFFICE.has(ext), ext.toUpperCase());
  const lb = KIND_LABEL[kindOf(it.name)];
  return lb ? lb(ext.toUpperCase()) : t('{ext} 文件', { ext: ext.toUpperCase() });
}
// —— 图标（lib/fileIcons.js：35 类文件 / 文件夹 / 位置，三档尺寸）——
// 同一类型、同一尺寸出来的 SVG 串是一样的（大尺寸多一行扩展名小字）：上千行的列表别每行都重拼一遍
const ICON_MEMO = new Map();
const memo = (key, make) => {
  let v = ICON_MEMO.get(key);
  if (v === undefined) { v = make(); ICON_MEMO.set(key, v); if (ICON_MEMO.size > 800) ICON_MEMO.delete(ICON_MEMO.keys().next().value); }
  return v;
};
export function fileIconHtml(name, size = 18) {
  const tp = fiResolve(name), ext = extOf(name);
  const lab = size >= 56 && tp.shape === 'sheet' && ext && ext.length <= 5 ? ext : '';
  return memo('f|' + tp.id + '|' + size + '|' + lab, () => fiFile(name, { size }));
}
// 文件夹正面的压印：先按名字认（下载、图片、文档…），认不出再看服务端补充元数据给的「里面有 .git」
export function folderIconHtml(name, size = 18, { repo = false, empty = false } = {}) {
  const hidden = String(name || '').startsWith('.');
  const badge = size > 22 ? (dirBadge(name) || (repo ? 'repo' : '')) : '';
  return memo('d|' + size + '|' + badge + '|' + (empty ? 1 : 0) + (hidden ? 1 : 0), () => fiFolder({ size, badge, empty, hidden }));
}
// 位置行的字形：身份文件根＝月桥，主目录、各盘各有一枚；连远端时「这台电脑」的默认文件夹画电脑；用户自己添加的文件夹画文件夹
export function locIconHtml(loc, size = 18) {
  const id = String(loc?.id || '');
  if (loc?.pc && id === 'primary') return fiLoc('pc', { size });
  if (id === 'primary' || id === 'ws') return fiLoc('ws', { size });
  if (id === 'home') return fiLoc('home', { size });
  if (id === 'session' || /^abs:/.test(id)) return fiLoc('session', { size });
  if (/^drive-/.test(id) || /^[A-Za-z]:\\?$/.test(loc?.name || '')) return fiLoc('drive', { size });
  if (/^loc-/.test(id)) return folderIconHtml(loc?.name || '', size);
  return fiLoc(locKind(id), { size });
}
// 缩略图长在类型图标自己的框里：片（图片 / 视频）、笺（文稿首页）、方（音频封面）、瓦（程序）
export const iconShape = (name) => fiResolve(name).shape;
// 桌面壳的本机文件里只有这两类保留系统给的图标：程序与快捷方式（每个都不一样，认的就是那枚图标）
export function wantsSysIcon(name) { const id = fiResolve(name).id; return id === 'exe' || id === 'link'; }
// 桌面壳的本机文件要不要向系统取缩略图：'thumb'＝真缩略图（图片、视频；图标视图另加文稿首页、音频封面），'sys'＝系统图标，''＝不取、直接画类型图标
export function nativeThumbWanted(name, grid = false) {
  const k = fkKind(name);
  if (k === 'image' || k === 'video') return 'thumb';
  if (wantsSysIcon(name)) return 'sys';
  return grid && GRID_THUMB_EXT.has(extOf(name)) ? 'thumb' : '';
}
// —— 两处纯计算（单独拎出来好测）——
/** 路径条放不下时怎么收。w＝各段的宽（第 0 段是位置根，连它的字形），avail＝可用宽。
 *  先把位置根收成一枚字形（半个字的残名最难看），再把紧挨着它的祖先一段段收进「…」；当前段和它的上一级留到最后。 */
export function foldCrumbs(w, avail) {
  const n = w.length;
  if (n < 2 || !(avail > 0)) return { k: 0, mini: false };
  let total = w.reduce((a, b) => a + b, 0) + (n - 1) * 12, k = 0, mini = false;
  if (total > avail) { mini = true; total -= w[0] - 30; }
  while (total > avail && k < n - 2) { total -= w[1 + k] + 12; if (!k) total += 30 + 12; k++; }
  return { k, mini };
}
/** 右键菜单的定位框（相对页面根的 left / right 内缩）：右边放得下就让菜单左上角落在光标上，放不下换成右上角，两边都放不下就占满。
 *  cx＝光标在根里的横坐标，w＝菜单宽，boxW＝根宽；12 是 MorphMenu 留给自己的边距。 */
export function ctxFrame(cx, w, boxW) {
  if (cx + w + 12 <= boxW) return { left: cx - 12, right: 0 };
  if (cx - w - 12 >= 0) return { left: 0, right: boxW - cx - 12 };
  return { left: 0, right: 0 };
}

// —— 线稿（操作类图标：24 网格、1.6 描边，和查看器同一支；这里补几枚文件管理器才用得上的）——
const FOLDER_D = 'M3.5 7.6A2.6 2.6 0 0 1 6.1 5h3.1c.5 0 1 .2 1.3.6l1.3 1.5h6.1a2.6 2.6 0 0 1 2.6 2.6v7.7a2.6 2.6 0 0 1-2.6 2.6H6.1a2.6 2.6 0 0 1-2.6-2.6z';
const PAGE_D = 'M7 3.75h6.6l4.65 4.65V18a2.25 2.25 0 0 1-2.25 2.25H7A2.25 2.25 0 0 1 4.75 18V6A2.25 2.25 0 0 1 7 3.75Z';
export const LN = {
  ...VI,
  fwd: '<path d="M9.5 5.5 16 12l-6.5 6.5"/>',
  arrowUp: '<path d="M12 19V5.5M6.5 11 12 5.5 17.5 11"/>',
  upDown: '<path d="m8 9.5 4-4 4 4M8 14.5l4 4 4-4"/>',
  folderLn: `<path d="${FOLDER_D}"/><path d="M3.5 10.5h17"/>`,
  folderAdd: `<path d="${FOLDER_D}"/><path d="M12 10.75v5.5M9.25 13.5h5.5"/>`,
  folderCheck: `<path d="${FOLDER_D}"/><path d="m9.25 13.6 2 2 3.75-3.9"/>`,
  folderUp: `<path d="${FOLDER_D}"/><path d="M12 16.5v-5.25M9.6 13.4 12 11l2.4 2.4"/>`,
  reveal: `<path d="${FOLDER_D}"/><circle cx="12" cy="13.5" r="2.4"/><path d="m13.8 15.3 2 2"/>`,
  fileAdd: `<path d="${PAGE_D}"/><path d="M13.5 3.9V8.5h4.6"/><path d="M11.5 12.25v5M9 14.75h5"/>`,
  upload: '<path d="M12 15V4.75M7.75 9 12 4.75 16.25 9"/><path d="M5 19.5h14"/>',
  cut: '<circle cx="6.5" cy="17" r="2.5"/><circle cx="17.5" cy="17" r="2.5"/><path d="M8.3 15.2 18 4.5M15.7 15.2 6 4.5"/>',
  paste: '<rect x="5.25" y="5.25" width="13.5" height="15" rx="2.4"/><path d="M9 5.25V4.5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v.75M9 11.5h6M9 15.5h4"/>',
  zip: '<rect x="4.75" y="3.75" width="14.5" height="16.5" rx="2.4"/><path d="M12 3.75v1.5M12 7.25v1.5"/><rect x="9.9" y="11.4" width="4.2" height="5.2" rx="1.3"/>',
  unzip: '<path d="M4.75 12.5v5.4a2.35 2.35 0 0 0 2.35 2.35h9.8a2.35 2.35 0 0 0 2.35-2.35V12.5"/><path d="M12 15.5V4M8.25 7.5 12 3.75l3.75 3.75"/>',
  select: '<circle cx="12" cy="12" r="8.25"/><path d="m8.25 12.4 2.6 2.6 4.9-5.4"/>',
  list: '<path d="M8.5 6.5h11M8.5 12h11M8.5 17.5h11"/><path d="M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01" stroke-width="2.2"/>',
  grid: '<rect x="4" y="4" width="6.75" height="6.75" rx="1.8"/><rect x="13.25" y="4" width="6.75" height="6.75" rx="1.8"/><rect x="4" y="13.25" width="6.75" height="6.75" rx="1.8"/><rect x="13.25" y="13.25" width="6.75" height="6.75" rx="1.8"/>',
  sort: '<path d="M7.5 5v14M4.25 15.75 7.5 19l3.25-3.25M13.5 7h7M13.5 12h5M13.5 17h3"/>',
  eye: '<path d="M2.75 12S6.1 5.75 12 5.75 21.25 12 21.25 12 17.9 18.25 12 18.25 2.75 12 2.75 12Z"/><circle cx="12" cy="12" r="2.75"/>',
  panelRight: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.6"/><path d="M14.5 4.5v15"/>',
  clock: '<circle cx="12" cy="12" r="8.25"/><path d="M12 7.5V12l3 2"/>',
  home: '<path d="M4.5 11.25 12 4.5l7.5 6.75"/><path d="M6.5 10v9.25h11V10"/>',
  undo: '<path d="M8.5 5 4.75 8.75 8.5 12.5"/><path d="M5 8.75h8.5a5.25 5.25 0 0 1 0 10.5H9"/>',
  play: '<path d="M8 5.6v12.8a1 1 0 0 0 1.52.85l10.2-6.4a1 1 0 0 0 0-1.7L9.52 4.75A1 1 0 0 0 8 5.6Z" fill="currentColor" stroke="none"/>',
};
export const ln = (name, size = 18, sw) => `<svg class="ln" width="${size}" height="${size}" viewBox="0 0 24 24"${sw ? ` stroke-width="${sw}"` : ''} aria-hidden="true">${LN[name] || ''}</svg>`;
