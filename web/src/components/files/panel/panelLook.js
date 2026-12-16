// 工作空间（手机 FilesPanel）的纯展示件：线稿字形、文件 / 文件夹 / 位置图标、位置名、绝对路径换算、日期 / 大小 / 种类文案、传输行文案。
// 图标是 lib/fileIcons.js 那一套（四个分页共用，不带哪一家的颜色）；这里只管「这一项该画哪一枚、多大」。
import { locale, t, tr } from '../../../lib/i18n.js';
import { fileIcon, folderIcon, locIcon, locKind, dirBadge } from '../../../lib/fileIcons.js';
import { fmtSize, kindOf } from '../../../lib/files/common.js';

// —— 线稿（操作类图标）：24 网格、1.6 描边，和设置页 / 查看器同一支（设计稿 workspace-redesign-demo/core.js 的 LN）——
const FOLDER = 'M3.5 7.6A2.6 2.6 0 0 1 6.1 5h3.1c.5 0 1 .2 1.3.6l1.3 1.5h6.1a2.6 2.6 0 0 1 2.6 2.6v7.7a2.6 2.6 0 0 1-2.6 2.6H6.1a2.6 2.6 0 0 1-2.6-2.6z';
const PAGE = 'M7 3.75h6.6l4.65 4.65V18a2.25 2.25 0 0 1-2.25 2.25H7A2.25 2.25 0 0 1 4.75 18V6A2.25 2.25 0 0 1 7 3.75Z';
export const LN = {
  back: '<path d="M14.5 5.5 8 12l6.5 6.5"/>',
  close: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  more: '<circle cx="6" cy="12" r="1.45" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.45" fill="currentColor" stroke="none"/><circle cx="18" cy="12" r="1.45" fill="currentColor" stroke="none"/>',
  chev: '<path d="m9.5 6.5 5.5 5.5-5.5 5.5"/>',
  upDown: '<path d="m8 9.5 4-4 4 4M8 14.5l4 4 4-4"/>',
  check: '<path d="m5.5 12.5 4.25 4.25L18.5 8"/>',
  plus: '<path d="M12 5.5v13M5.5 12h13"/>',
  search: '<circle cx="10.75" cy="10.75" r="6.25"/><path d="m15.4 15.4 4.35 4.35"/>',
  share: '<path d="M12 3.75v11M8 7.5l4-3.75 4 3.75"/><path d="M8.5 10.5H7a2.5 2.5 0 0 0-2.5 2.5v5A2.5 2.5 0 0 0 7 20.5h10a2.5 2.5 0 0 0 2.5-2.5v-5a2.5 2.5 0 0 0-2.5-2.5h-1.5"/>',
  info: '<circle cx="12" cy="12" r="8.25"/><path d="M12 11v5"/><path d="M12 7.9h.01" stroke-width="2.3"/>',
  external: '<path d="M13.75 4.75h5.5v5.5M19 5l-8 8"/><path d="M17.25 13.75v4a1.5 1.5 0 0 1-1.5 1.5h-9.5a1.5 1.5 0 0 1-1.5-1.5v-9.5a1.5 1.5 0 0 1 1.5-1.5h4"/>',
  folder: `<path d="${FOLDER}"/><path d="M3.5 10.5h17"/>`,
  folderAdd: `<path d="${FOLDER}"/><path d="M12 10.75v5.5M9.25 13.5h5.5"/>`,
  folderCheck: `<path d="${FOLDER}"/><path d="m9.25 13.6 2 2 3.75-3.9"/>`,
  move: `<path d="${FOLDER}"/><path d="M9 13.5h6M12.75 11.25 15 13.5l-2.25 2.25"/>`,
  reveal: `<path d="${FOLDER}"/><circle cx="12" cy="13.6" r="2.1"/>`,
  fileAdd: `<path d="${PAGE}"/><path d="M13.5 3.9V8.5h4.6"/><path d="M11.5 12.25v5M9 14.75h5"/>`,
  upload: '<path d="M12 15V4.75M7.75 9 12 4.75 16.25 9"/><path d="M5 19.5h14"/>',
  download: '<path d="M12 4.5v10M7.75 10.5 12 14.75l4.25-4.25"/><path d="M5 19.5h14"/>',
  rename: '<path d="M4.75 19.25h14.5"/><path d="M14.25 5.25l3 3-7.5 7.5H6.75v-3z"/>',
  copy: '<rect x="8.5" y="8.5" width="11.25" height="11.25" rx="2.4"/><path d="M15.5 8.5V6.6a2.35 2.35 0 0 0-2.35-2.35H6.6A2.35 2.35 0 0 0 4.25 6.6v6.55a2.35 2.35 0 0 0 2.35 2.35h1.9"/>',
  duplicate: '<rect x="8.5" y="8.5" width="11.25" height="11.25" rx="2.4"/><path d="M15.5 8.5V6.6a2.35 2.35 0 0 0-2.35-2.35H6.6A2.35 2.35 0 0 0 4.25 6.6v6.55a2.35 2.35 0 0 0 2.35 2.35h1.9"/><path d="M14.12 11.75v4.75M11.75 14.12h4.75"/>',
  clock: '<circle cx="12" cy="12" r="8.25"/><path d="M12 7.5V12l3 2"/>',
  goto: '<path d="m14 10 5 5-5 5"/><path d="M5 4v7a4 4 0 0 0 4 4h10"/>',
  link: '<path d="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1.5 1.5"/><path d="M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1.5-1.5"/>',
  trash: '<path d="M5 7h14M10 4h4"/><path d="M7 7l.8 11.2a2 2 0 0 0 2 1.8h4.4a2 2 0 0 0 2-1.8L17 7"/>',
  sendAi: '<path d="M11 4c.55 3.95 2.55 5.95 6.5 6.5-3.95.55-5.95 2.55-6.5 6.5-.55-3.95-2.55-5.95-6.5-6.5C8.45 9.95 10.45 7.95 11 4Z"/><path d="M18 14.75c.22 1.5.98 2.27 2.5 2.5-1.52.23-2.28.99-2.5 2.5-.22-1.51-.98-2.27-2.5-2.5 1.52-.23 2.28-1 2.5-2.5Z"/>',
  zip: '<rect x="4.75" y="3.75" width="14.5" height="16.5" rx="2.4"/><path d="M12 3.75v1.5M12 7.25v1.5"/><rect x="9.9" y="11.4" width="4.2" height="5.2" rx="1.3"/>',
  unzip: '<path d="M4.75 12.5v5.4a2.35 2.35 0 0 0 2.35 2.35h9.8a2.35 2.35 0 0 0 2.35-2.35V12.5"/><path d="M12 15.5V4M8.25 7.5 12 3.75l3.75 3.75"/>',
  select: '<circle cx="12" cy="12" r="8.25"/><path d="m8.25 12.4 2.6 2.6 4.9-5.4"/>',
  list: '<path d="M8.5 6.5h11M8.5 12h11M8.5 17.5h11"/><path d="M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01" stroke-width="2.2"/>',
  grid: '<rect x="4" y="4" width="6.75" height="6.75" rx="1.8"/><rect x="13.25" y="4" width="6.75" height="6.75" rx="1.8"/><rect x="4" y="13.25" width="6.75" height="6.75" rx="1.8"/><rect x="13.25" y="13.25" width="6.75" height="6.75" rx="1.8"/>',
  large: '<rect x="4" y="4" width="16" height="9.5" rx="2.2"/><path d="M4.5 17h9M4.5 20h6"/>',
  sortUp: '<path d="M12 19V5.5M6.75 10.25 12 5l5.25 5.25"/>',
  sortDown: '<path d="M12 5v13.5M6.75 13.75 12 19l5.25-5.25"/>',
  eye: '<path d="M2.75 12S6.1 5.75 12 5.75 21.25 12 21.25 12 17.9 18.25 12 18.25 2.75 12 2.75 12Z"/><circle cx="12" cy="12" r="2.75"/>',
  eyeOff: '<path d="M2.75 12S6.1 5.75 12 5.75 21.25 12 21.25 12 17.9 18.25 12 18.25 2.75 12 2.75 12Z"/><circle cx="12" cy="12" r="2.75"/><path d="M4.5 4.5l15 15"/>',
  xfer: '<path d="M8 19V5.5M4.75 8.75 8 5.5l3.25 3.25M16 5v13.5M12.75 15.25 16 18.5l3.25-3.25"/>',
  play: '<path d="M8 5.6v12.8a1 1 0 0 0 1.52.85l10.2-6.4a1 1 0 0 0 0-1.7L9.52 4.75A1 1 0 0 0 8 5.6Z" fill="currentColor" stroke="none"/>',
  phone: '<rect x="7" y="2.75" width="10" height="18.5" rx="2.6"/><path d="M10.5 18.1h3"/>',
  desktop: '<rect x="3" y="4" width="18" height="12.5" rx="2.2"/><path d="M9 20.25h6M12 16.5v3.75"/>',
  minus: '<circle cx="12" cy="12" r="8.25"/><path d="M8.25 12h7.5"/>',
  warn: '<path d="M12 4.25 21 19.5H3z"/><path d="M12 10v4.5"/><path d="M12 17h.01" stroke-width="2.3"/>',
  lock: '<rect x="5" y="10.5" width="14" height="9.75" rx="2.4"/><path d="M8.25 10.5V8a3.75 3.75 0 0 1 7.5 0v2.5"/>',
  grip: '<circle cx="9" cy="6" r="1.5" fill="currentColor" stroke="none"/><circle cx="15" cy="6" r="1.5" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="9" cy="18" r="1.5" fill="currentColor" stroke="none"/><circle cx="15" cy="18" r="1.5" fill="currentColor" stroke="none"/>',
};
/** 一枚线稿的整段标记（{@html} 用）；颜色跟所在处的 color */
export const ln = (name, size = 20, sw) => `<svg class="ln" width="${size}" height="${size}" viewBox="0 0 24 24"${sw ? ` stroke-width="${sw}"` : ''} aria-hidden="true">${LN[name] || ''}</svg>`;
/** 勾选圈：圈 + 一笔勾（勾是描出来的） */
export const CHK = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle class="c-bg" cx="12" cy="12" r="10.4"/><path class="c-ok" d="M7.4 12.3l3.1 3.1 6.1-6.5"/></svg>';
/** 下拉刷新那枚月桥：拱、水面线、倒影（三段各自描） */
export const MOON = '<svg class="mb" viewBox="0 0 48 30" aria-hidden="true"><path class="arch" d="M10.8 20a13.2 13.2 0 0 1 26.4 0" pathLength="1"/><path class="water" d="M5.5 20h37" pathLength="1"/><path class="refl" d="M14.6 24.4a13.2 13.2 0 0 0 18.8 0" pathLength="1"/></svg>';
/** 传输中的那一圈（套在图标外面 / 顶栏传输钮里） */
export const RING = '<svg class="ring" viewBox="0 0 36 36" aria-hidden="true"><circle class="tr" cx="18" cy="18" r="16"/><circle class="pr" cx="18" cy="18" r="16" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100"/></svg>';

// 菜单条目的图标（ios27/MorphMenu 的 icon：21 见方）
export const G = Object.fromEntries(['folder', 'folderAdd', 'folderCheck', 'move', 'copy', 'duplicate', 'clock', 'goto', 'zip', 'unzip', 'reveal', 'select', 'upload', 'download', 'fileAdd', 'rename', 'info', 'link', 'share', 'external', 'trash', 'sendAi', 'list', 'grid', 'large', 'sortUp', 'sortDown', 'eye', 'eyeOff', 'phone', 'desktop', 'plus'].map((k) => [k, ln(k, 21)]));
G.remove = ln('minus', 21); G.pcAdd = ln('desktop', 21); G.preview = ln('eye', 21);

// —— 图标：这一项该画哪一枚 ——
/** 文件夹的压印：按名字认的那几个优先；其次是服务端补充元数据里标的代码仓库 */
export const badgeOf = (it, meta) => dirBadge(it?.name) || (meta?.repo ? 'repo' : '');
export const isHid = (it) => String(it?.name || '').startsWith('.');
/** 文件夹图标。meta＝这一项的补充元数据（项目数 n、是不是仓库），没有就按「里面有东西」画 */
export const dirIcon = (it, size, meta, o = {}) => folderIcon({ size, badge: badgeOf(it, meta), empty: meta?.n === 0, hidden: isHid(it), open: !!o.open });
export { fileIcon };
/** 位置（工作空间 / 主目录 / 各盘 / 手机 / 这台电脑）的字形 */
export const locGlyph = (l, size = 20) => locIcon(locKind(/^drive-/.test(l?.id || '') ? 'drive' : l?.id), { size });
export const locIconOf = (kind, size = 20) => locIcon(kind, { size });
// 「发送给 AI」各目标的小图标：墨线，垫在中性的小方块上（这一页不带哪一家的颜色；真有应用图标的用图）
// Media Studio 用自己的 App 瓦片：暖墨方块 + 象牙标（同 assets/icons/studio.svg，scripts/brand/studio-mark.cjs）
export const STUDIO_TILE = 'linear-gradient(#282521, #0f0e0c)';
const ai = (inner) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
export const AI_IC = {
  claude: ai('<path d="M12 3.5c.7 5 3.5 7.8 8.5 8.5-5 .7-7.8 3.5-8.5 8.5-.7-5-3.5-7.8-8.5-8.5 5-.7 7.8-3.5 8.5-8.5Z"/>'),
  video: ai('<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M10 9.2l4.6 2.8L10 14.8z" fill="currentColor" stroke="none"/>'),
  image: ai('<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><circle cx="8.5" cy="10" r="1.5" fill="currentColor" stroke="none"/><path d="M4 16.5l5-4 4 3 3-2 4 3"/>'),
  audio: ai('<path d="M5 10v4M9 7.5v9M13 9v6M17 6v12M21 10v4"/>'),
  music: ai('<path d="M9 18V6l11-2v12"/><circle cx="6" cy="18" r="2.6" fill="currentColor" stroke="none"/><circle cx="17" cy="16" r="2.6" fill="currentColor" stroke="none"/>'),
  first: ai('<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M7.5 5.5v13" stroke-width="2.6"/>'),
  last: ai('<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M16.5 5.5v13" stroke-width="2.6"/>'),
  ref: ai('<circle cx="12" cy="12" r="8"/><path d="M12 8.5v7M8.5 12h7"/>'),
  plus: ai('<path d="M12 5.5v13M5.5 12h13"/>'),
};
// target 在 root 之内 → root 相对路径（'/' 分隔，''＝就是根）；不在 → null。Windows 路径不分大小写
export function relUnderAbs(root, target) {
  const win = /^([a-z]:|\\\\)/i.test(String(root || ''));
  const norm = (p) => { const s = String(p || ''); return (win ? s.replace(/\//g, '\\') : s).replace(/[\\/]+$/, ''); };
  const cmp = (s) => (win ? s.toLowerCase() : s);
  const r = norm(root), tg = norm(target);
  if (cmp(tg) === cmp(r)) return '';
  if (!cmp(tg).startsWith(cmp(r) + (win ? '\\' : '/'))) return null;
  return tg.slice(r.length + 1).split(/[\\/]+/).filter(Boolean).join('/');
}
// 绝对路径落进哪个位置：取最深的那个（D:\Notes\x 落「工作空间」，不落 E:\）
export function resolveStart(list, abs) {
  let best = null;
  for (const loc of list || []) {
    const rel = relUnderAbs(loc.path, abs);
    if (rel != null && (!best || String(loc.path).length > String(best.loc.path).length)) best = { loc, rel };
  }
  return best;
}
export const locLabel = (l) => (/^drive-/.test(l?.id || '') ? t('{d} 盘', { d: String(l.name || '').replace(/:$/, '') }) : tr(l?.name || ''));
// Windows 形态的完整路径（简介里给人看的），盘根 'C:\' 拼子路径不能先剥尾分隔符
export const winAbs = (root, rel) => (rel ? (/[\\/]$/.test(root) ? root : root + '\\') + rel : root).replace(/\//g, '\\');
// 格式器按需建一次复用（fmtTime 每行文件都调；切语言会整页重载，locale 运行期不变）
export const DTF = {};
export const dtf = (k, o) => (DTF[k] ??= new Intl.DateTimeFormat(locale(), o));
export function fmtTime(ms) {
  if (!ms) return '';
  const d = new Date(ms), now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  // 中文输出与原先一致：「09:05」「9月28日」；英文「9:05 AM」「Sep 28」
  if (sameDay) return dtf('hm', { timeStyle: 'short' }).format(d);
  const yd = new Date(now); yd.setDate(now.getDate() - 1);
  if (d.toDateString() === yd.toDateString()) return t('昨天');
  return dtf('md', { month: 'short', day: 'numeric' }).format(d);
}
// 简介用：完整日期时间（中文「2026年9月28日 09:05」，英文「Sep 28, 2026, 9:05 AM」）
export function fmtFull(ms) {
  if (!ms) return '—';
  return dtf('full', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));
}
// 简介用：文件种类描述（按扩展名/类型）
// t() 在调用时取：模块加载时界面语言的字典未必已到
export const KIND_LABEL = () => ({ img: t('图片'), mov: t('视频'), audio: t('音频'), pdf: t('PDF 文稿'), zip: t('压缩归档'), md: t('Markdown 文稿'), text: t('文本文稿'), doc: t('文稿'), apk: t('安卓安装包') });
export function typeLabel(item) {
  if (item.isDir) return t('文件夹');
  const ext = (item.name.split('.').pop() || '').toUpperCase();
  const base = KIND_LABEL()[kindOf(item.name)] || t('文件');
  return item.name.includes('.') ? t('{kind}（.{ext}）', { kind: base, ext: ext.toLowerCase() }) : base;
}
// 传输行：第一行右侧＝百分比或终态；第二行＝「已传 / 总大小 · 实时速度」（排队/重连时换成说明，失败给原因）。
// 总大小未知（下载响应缺 content-length）时只显示已传字节，别出 NaN%。
export const pctOf = (tk) => (tk.total > 0 ? Math.min(100, Math.floor((tk.sent / tk.total) * 100)) : 0);
export const xferState = (tk) => tk.status === 'done' ? t('完成') : tk.status === 'error' ? t('失败') : tk.status === 'cancelled' ? t('已取消')
  : tk.total > 0 ? pctOf(tk) + '%' : '';
export function xferDetail(tk) {
  if (tk.status === 'error') return tk.error || '';
  if (tk.status === 'done') return tk.total > 0 ? fmtSize(tk.total) : '';
  if (tk.status === 'cancelled') return tk.total > 0 ? fmtSize(tk.total) : '';
  if (tk.note === 'queued') return t('排队中…');
  const amount = tk.total > 0 ? fmtSize(tk.sent) + ' / ' + fmtSize(tk.total) : fmtSize(tk.sent);
  if (tk.note === 'retry') return amount + ' · ' + t('网络不稳定，正在重新连接…');
  return amount + (tk.bps > 0 ? ' · ' + fmtSize(tk.bps) + '/s' : '');
}
