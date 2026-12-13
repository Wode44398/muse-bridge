// 手机 FilesPanel 与电脑 FilesDesktop 是两套外壳（操作习惯不同，不并成一个组件），但「人在哪、选着什么、滚到哪」应该是一份：
// 浏览器窗口宽度跨过电脑 / 手机的分界时 App 会换外壳，换上来的那一个从这里接着刚才的地方，而不是回到根目录。
// 约定：abs＝当前文件夹在服务端的绝对路径（两套外壳各自换算成自己的位置 + 相对路径）；names＝选中的文件名；top＝滚动位置。
// 视图与排序偏好不在这里：那两样本来就各自存在 localStorage、两端共用（lib/fileGrid.js）。
//
// 两种现场：
//   · 不带键 = 独立分页那一份。
//   · 带键 = 工作区里的文件卡，键由宿主给（宿主 + 工作空间 + 定位目标，见 dock/SharedPanel.svelte）。只管「重挂」这一下：
//     转屏、折叠屏开合、窗口跨过侧列断点时工作区换形态，文件卡整个重建——新的那张接着刚才的文件夹，不回定位目标的起点。
//     所以只认刚放下的现场（RELAY_MS）：隔久了是关掉再开，那该回起点。外壳卸载时要再记一笔（或 touchWsSession），时间戳才是卸载那一刻。
// 分享页、选择器各有自己的起点，不读也不写这里。
const KEEP_MS = 10 * 60 * 1000;   // 换外壳是一瞬间的事；隔太久的现场不再接（那时人多半已经想从头看了）
const RELAY_MS = 3000;
let last = null;
const relay = new Map();   // 挂载键 → 现场

/** 外壳在路径 / 选择 / 滚动变化时记一笔（便宜：只是换一个对象） */
export function saveWsSession({ abs = '', names = [], top = 0, walked = 0 } = {}, key = '') {
  // walked：人从落点往里走了几层（手机外壳的返回键只退这几层，见 files/panel/panelPages 的 base）
  const s = { abs: String(abs || ''), names: [...names], top: Math.max(0, +top || 0), walked: Math.max(0, walked | 0), at: Date.now() };
  if (!key) { last = s; return; }
  relay.delete(key);
  relay.set(key, s);
  if (relay.size > 16) relay.delete(relay.keys().next().value);
}
/** 带键的外壳卸载时调：现场没变，只把时间戳挪到卸载这一刻 */
export function touchWsSession(key) {
  const s = key ? relay.get(key) : null;
  if (s) s.at = Date.now();
}
/** 外壳挂载时取一次；取不到（没记过 / 太久）返回 null。带键的取过即删 */
export function takeWsSession(key = '') {
  const s = key ? relay.get(key) : last;
  if (key) relay.delete(key);
  if (!s || !s.abs || Date.now() - s.at > (key ? RELAY_MS : KEEP_MS)) return null;
  return { abs: s.abs, names: [...s.names], top: s.top, walked: s.walked || 0 };
}
export function clearWsSession() { last = null; }

// 定位目标里的「列表就位后顺手打开这个文件」（对话里的文件产物 / 链接「在工作区里打开」）：每个挂载键只兑现一次。
// 文件卡重挂时再打开一遍会出事——人可能早已走到别的文件夹、正开着别的预览：手机上视频点全屏要转横屏，
// 工作区跟着换形态重挂，重放的这一下把预览抢回文件卡，全屏的视频当场没了、换成那个旧文件，屏幕又转回来。
// 没有键（工作室作品架这类自己管起点的）照旧每次都开。
const opened = new Set();
export function claimInitialOpen(key) {
  if (!key) return true;
  if (opened.has(key)) return false;
  opened.add(key);
  if (opened.size > 64) opened.delete(opened.values().next().value);
  return true;
}
