// 设置页行首线稿图标（v5「墨与象牙」）：24 网格、1.6 描边、圆头圆角，同一套几何母题——
// 圆角 2.2~2.8 的矩形、整圆、短横。只用 currentColor，不上色块：颜色只留给各 agent 自己的品牌标。
// 取代原先的彩色 SF Symbol 方块（彩虹色 + 拼凑字形是「AI 味」的主要来源）。
// Claude Code 分页的标是它的吉祥物小螃蟹（从原版小人素材裁出的紧凑版，墨迹居中、方形画板）
import claudeCrab from '../visuals/assets/mascot/claude-小人-图标.svg';

export const SI = {
  // 通用：两根推子
  general: '<path d="M4 8h8.5M17.5 8H20M4 16h2.5M11.5 16H20"/><circle cx="15" cy="8" r="2.5"/><circle cx="9" cy="16" r="2.5"/>',
  // 外观：半实心圆（明暗）
  appearance: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" stroke="none"/>',
  // 壁纸：画框 + 远近两道山 + 太阳
  wallpaper: '<rect x="3.5" y="5" width="17" height="14" rx="2.6"/><path d="M3.8 16.2l4.3-4.3a1.5 1.5 0 0 1 2.1 0l5.6 5.6"/><path d="M13.7 15.3l1.5-1.5a1.5 1.5 0 0 1 2.1 0l3 3"/><circle cx="15.6" cy="9.4" r="1.4"/>',
  // 流体壁纸：两道波
  flux: '<path d="M3.5 9.5c1.4 0 2.1-1.5 4.25-1.5S10.6 9.5 12 9.5s2.1-1.5 4.25-1.5 2.85 1.5 4.25 1.5"/><path d="M3.5 15.5c1.4 0 2.1-1.5 4.25-1.5s2.85 1.5 4.25 1.5 2.1-1.5 4.25-1.5 2.85 1.5 4.25 1.5"/>',
  // 扩展：三块方 + 一枚圆
  extensions: '<rect x="4" y="4" width="7" height="7" rx="2"/><rect x="4" y="13" width="7" height="7" rx="2"/><rect x="13" y="13" width="7" height="7" rx="2"/><circle cx="16.5" cy="7.5" r="3.5"/>',
  // 额度与注册：表盘
  policy: '<path d="M4 16.5a8 8 0 1 1 16 0"/><path d="M12 16.5l3.6-4.2"/><circle cx="12" cy="16.5" r="1.3" fill="currentColor" stroke="none"/>',
  // 服务端控制台：两层机架
  server: '<rect x="4" y="4.5" width="16" height="6.5" rx="2"/><rect x="4" y="13" width="16" height="6.5" rx="2"/><path d="M7.6 7.75h.01M7.6 16.25h.01" stroke-width="2.4"/><path d="M11 7.75h5.5M11 16.25h5.5"/>',
  // 手机操控
  phone: '<rect x="6.5" y="3" width="11" height="18" rx="2.8"/><path d="M10.5 18h3"/>',
  // 本机 Agent：显示器
  localpc: '<rect x="3.5" y="4.5" width="17" height="11.5" rx="2.2"/><path d="M12 16v3.5M8.5 19.5h7"/>',
  // 远程控制：显示器里一枚指针
  remote: '<rect x="3.5" y="4.5" width="17" height="11.5" rx="2.2"/><path d="M12 16v3.5M8.5 19.5h7"/><path d="M10.2 7.6l4.4 1.7-1.9.75-.75 1.9z" fill="currentColor"/>',
  // 通用兜底标（没有品牌标的 agent 行用）：圆 + 一道高光
  orb: '<circle cx="12" cy="12" r="8"/><path d="M8.3 10.6a4.2 4.2 0 0 1 3.4-3"/>',
  // Agent 接入：一把钥匙（给别的 agent 的密钥）
  agentapi: '<circle cx="8" cy="12" r="3.6"/><path d="M11.6 12H20M16.6 12v3M19.6 12v2.2"/>',
  // 协作：三枚小环两两相连（几家 agent 彼此派活，不分中心；同模型中心「连线落在环的边上」的画法）
  collab: '<circle cx="6.5" cy="7.5" r="2.6"/><circle cx="17.5" cy="7.5" r="2.6"/><circle cx="12" cy="17" r="2.6"/><path d="M9.1 7.5h5.8M7.8 9.75l2.9 5M16.2 9.75l-2.9 5"/>',
  // 模型中心：居中的枢纽环由三根辐条连向外围三枚小环（一处管理、分给各个 agent）；辐条两端都落在环的边上
  modelhub: '<circle cx="12" cy="12.6" r="2.7"/><circle cx="12" cy="4.4" r="1.9"/><circle cx="5" cy="17.6" r="1.9"/><circle cx="19" cy="17.6" r="1.9"/><path d="M12 6.3v3.6M9.8 14.17 6.55 16.5M14.2 14.17l3.25 2.33"/>',
  // 提交反馈：对话气泡
  feedback: '<path d="M7 4.5h10a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3h-5.2l-4.3 3.3v-3.3H7a3 3 0 0 1-3-3v-6a3 3 0 0 1 3-3z"/><path d="M8.5 9.5h7M8.5 12.5h4"/>',
  // 软件更新：落入托盘的箭头
  update: '<path d="M12 4.5v9.5M8 10.5l4 4 4-4"/><path d="M4.5 15.5v1.5a2.5 2.5 0 0 0 2.5 2.5h10a2.5 2.5 0 0 0 2.5-2.5v-1.5"/>',
  // 关于：圆里一个 i（月桥标已是 dimensio 的品牌标，这里不再借用）
  about: '<circle cx="12" cy="12" r="8"/><path d="M12 11v5"/><path d="M12 7.9h.01" stroke-width="2.3"/>',
  // 快捷键：键帽
  keys: '<rect x="3" y="6" width="18" height="12" rx="2.6"/><path d="M7 10h.01M10.3 10h.01M13.7 10h.01M17 10h.01" stroke-width="2.1"/><path d="M8 14h8"/>',
  // 连接与更新：地球
  connect: '<circle cx="12" cy="12" r="8"/><path d="M4 12h16"/><path d="M12 4c2.3 2.2 3.4 4.9 3.4 8s-1.1 5.8-3.4 8c-2.3-2.2-3.4-4.9-3.4-8s1.1-5.8 3.4-8z"/>',
  // 编辑 / 删除（号池行的悬停动作）
  edit: '<path d="M14.5 5.5l4 4L9 19H5v-4z"/><path d="M12.5 7.5l4 4"/>',
  trash: '<path d="M5 7h14M10 4h4"/><path d="M7 7l.8 11.2a2 2 0 0 0 2 1.8h4.4a2 2 0 0 0 2-1.8L17 7"/>',
  plus: '<path d="M12 5.5v13M5.5 12h13"/>',
  // 刷新（分组标题旁的小动作）
  refresh: '<path d="M19 12a7 7 0 1 1-2.05-4.95"/><path d="M19.2 4.6v3.6h-3.6"/>',
  // 上移 / 下移
  up: '<path d="M12 18.5v-13M6.5 11l5.5-5.5 5.5 5.5"/>',
  down: '<path d="M12 5.5v13M6.5 13l5.5 5.5 5.5-5.5"/>',
  // 工作空间：文件夹
  folder: '<path d="M3.5 7.6A2.6 2.6 0 0 1 6.1 5h3.1c.5 0 1 .2 1.3.6l1.3 1.5h6.1a2.6 2.6 0 0 1 2.6 2.6v7.7a2.6 2.6 0 0 1-2.6 2.6H6.1a2.6 2.6 0 0 1-2.6-2.6z"/><path d="M3.5 10.5h17"/>',
  // 设置：齿轮（与 Media Studio、模型中心的齿轮同形——modules/studio/icons.js、components/modelhub/HsKit.js）
  gear: '<path d="M12.22 2.75h-.44a1.9 1.9 0 0 0-1.9 1.9v.17a1.9 1.9 0 0 1-.95 1.64l-.41.24a1.9 1.9 0 0 1-1.9 0l-.14-.08a1.9 1.9 0 0 0-2.6.7l-.21.36a1.9 1.9 0 0 0 .7 2.6l.14.09a1.9 1.9 0 0 1 .95 1.63v.49a1.9 1.9 0 0 1-.95 1.65l-.14.08a1.9 1.9 0 0 0-.7 2.6l.21.36a1.9 1.9 0 0 0 2.6.7l.14-.08a1.9 1.9 0 0 1 1.9 0l.41.24a1.9 1.9 0 0 1 .95 1.64v.17a1.9 1.9 0 0 0 1.9 1.9h.44a1.9 1.9 0 0 0 1.9-1.9v-.17a1.9 1.9 0 0 1 .95-1.64l.41-.24a1.9 1.9 0 0 1 1.9 0l.14.08a1.9 1.9 0 0 0 2.6-.7l.21-.37a1.9 1.9 0 0 0-.7-2.6l-.14-.08a1.9 1.9 0 0 1-.95-1.65v-.48a1.9 1.9 0 0 1 .95-1.65l.14-.08a1.9 1.9 0 0 0 .7-2.6l-.21-.36a1.9 1.9 0 0 0-2.6-.7l-.14.08a1.9 1.9 0 0 1-1.9 0l-.41-.24a1.9 1.9 0 0 1-.95-1.64v-.17a1.9 1.9 0 0 0-1.9-1.9z"/><circle cx="12" cy="12" r="2.8"/>',
  // 扫一扫：四角取景 + 一道扫描线
  scan: '<path d="M4 8.5V7a3 3 0 0 1 3-3h1.5M15.5 4H17a3 3 0 0 1 3 3v1.5M20 15.5V17a3 3 0 0 1-3 3h-1.5M8.5 20H7a3 3 0 0 1-3-3v-1.5"/><path d="M7.5 12h9"/>',
  // 设置重做（总览 / 搜索 / 服务器分组）补的几枚，同一母题
  search: '<circle cx="10.6" cy="10.6" r="6.1"/><path d="M15.2 15.2 19.5 19.5"/>',
  users: '<circle cx="9.2" cy="8.6" r="3.2"/><path d="M3.8 19.2a5.4 5.4 0 0 1 10.8 0"/><path d="M15.4 5.6a3.2 3.2 0 0 1 0 6.1"/><path d="M17.4 14.2a5.4 5.4 0 0 1 2.8 5"/>',
  tiles: '<rect x="4" y="4.5" width="16" height="6.2" rx="2"/><rect x="4" y="13.3" width="7" height="6.2" rx="2"/><rect x="13" y="13.3" width="7" height="6.2" rx="2"/>',
  chats: '<path d="M4.5 7.4A2.9 2.9 0 0 1 7.4 4.5h6.2a2.9 2.9 0 0 1 2.9 2.9v3.4a2.9 2.9 0 0 1-2.9 2.9H9.8l-3.1 2.4v-2.4h.7a2.9 2.9 0 0 1-2.9-2.9z"/><path d="M16.5 9.6h.1a2.9 2.9 0 0 1 2.9 2.9v3.2a2.9 2.9 0 0 1-2.9 2.9h-.2v2.2l-2.9-2.2h-3.1a2.9 2.9 0 0 1-2.4-1.3"/>',
  x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
};

// 各 agent 的品牌标（真标，不是自绘字形）的地址：Claude Code 是原版小螃蟹（2026-11-27 起取代菊花，随分页改名 Claude Code），
// 其余是自有素材；明暗两版的按界面明暗取。在 $derived / 模板里调用。
const BASE = import.meta.env.BASE_URL;
export function agentMark(id, dark) {
  switch (id) {
    case 'claude': return claudeCrab;
    case 'gemini': return BASE + 'assets/icons/gemini.svg';
    // Media Studio（2026-11-04 起接替 Gemini 的位置）：画框里四个种类色节点由一条细线串起（标由 studio-frontend 画）
    case 'studio': return `${BASE}assets/icons/studio-${dark ? 'light' : 'dark'}.svg`;
    // Codex：桌面版首页那枚单色线稿云朵（和主页入口、分页首页同一枚）
    case 'codex': return `${BASE}assets/icons/codex-${dark ? 'light' : 'dark'}.svg`;
    case 'agy': return BASE + 'assets/icons/antigravity.svg';
    case 'dimensio': return `${BASE}assets/icons/dimensio-${dark ? 'light' : 'dark'}.svg`;
    default: return '';
  }
}
