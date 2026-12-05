// 分页休眠的两件善后（App.svelte 的 .keep：不卸载，休眠 = .dormant → content-visibility:hidden + visibility:hidden + inert）。
//
// ① 页里正在跑的 CSS 动画：休眠时暂停，醒来接着播（2026-11-27 起的规矩，意思不变，写法换了）。
//    以前是一条通配规则 `.keep.dormant *, *::before, *::after { animation-play-state: paused !important }`，两头都不好：
//    · 醒来那一刻整页每个元素连 ::before / ::after 的样式都要重算一遍——12-05 真机（折叠屏内屏）Codex 页 150–175ms、
//      Claude 页 75–86ms、agy 页 50ms，正好压在开 / 收分页的转场里；
//    · 睡下那一刻反而没生效：类一挂上整棵子树就被 content-visibility 锁住，里面的样式不算，规则落不到元素上。
//    现在：睡下之前（分页还没上锁）把此刻真在跑的那几个 CSS 动画的宿主元素挂上 data-dormant-pause，规则按属性命中
//   （app.css），当场把它们的样式算掉，暂停就在上锁之前落定；醒来把属性摘掉。失效只落在这几个元素上。
//    睡着的分页整棵子树不算样式，新插进来的元素的 CSS 动画要等醒来才开始，所以睡下前那一刻标一次就够。
//    不用 Animation.pause()：被脚本暂停过的 CSS 动画以后就不再听 animation-play-state 了，
//    而 agy 语音提示、Codex 强度滑块、发送键都靠 CSS 切暂停。
//
// ② 残留的选区：在 Claude 页正文上点一下会留下一个看不见的折叠光标；分页一休眠，它就落在不渲染的子树里，
//    浏览器每次更新样式布局、每次触摸命中测试都要从它往后找「下一个可见位置」，把后面几千个节点扫一遍——
//    真机每次 10–30ms，主页上点图标、开关分页的每一帧都在付。休眠时把选区收起来：折叠光标看不见，直接丢；
//    选中的一段文字记下来，回到这一页时原样放回去。
//
// 由 App.svelte 在 ui.screen 变化时调 syncDormancy（$effect.pre：DOM 更新之前，要睡的页还没挂上 .dormant）。

const ATTR = 'data-dormant-pause';
const asleep = new WeakSet();
const marked = new WeakMap();      // keep → 挂了属性的元素
const parked = new Map();          // 分页键 → { a, ao, f, fo }（选中的那段）

function keyOf(keep) { return keep?.dataset?.keep || ''; }

function sleep(keep) {
  if (asleep.has(keep)) return;
  asleep.add(keep);
  parkSelection(keep);
  // 挂载时就是睡着的（预取、没进过的页）：子树从没算过样式，里面没有在跑的动画
  if (keep.classList.contains('dormant')) return;
  const els = [];
  let list = [];
  try { list = keep.getAnimations({ subtree: true }); } catch { return; }
  for (const a of list) {
    if (typeof CSSAnimation !== 'undefined' && !(a instanceof CSSAnimation)) continue;   // 脚本动画本来就不受 animation-play-state 管
    if (a.playState !== 'running') continue;
    const el = a.effect?.target;
    // shadow DOM 里的够不着（文档级规则进不去，旧通配规则也一样）
    if (!el || el.getRootNode() !== document || el.hasAttribute(ATTR)) continue;
    el.setAttribute(ATTR, '');
    els.push(el);
  }
  marked.set(keep, els);
  // 当场算掉这几个元素的样式：等到下一帧，分页已经上锁，暂停就落不下去了
  if (els.length) { try { getComputedStyle(els[0]).animationPlayState; } catch {} }
}

function wake(keep) {
  if (!asleep.has(keep)) return;
  asleep.delete(keep);
  for (const el of marked.get(keep) || []) el.removeAttribute(ATTR);
  marked.delete(keep);
}

// 选区在这个要睡的分页里：收起来（折叠光标丢掉，选中的一段记下）
function parkSelection(keep) {
  const sel = document.getSelection?.();
  if (!sel || !sel.rangeCount) return;
  const a = sel.anchorNode, f = sel.focusNode;
  if (!a || !keep.contains(a)) return;
  const key = keyOf(keep);
  // 只看属性（isContentEditable 会当场算样式）；输入框里的光标与选区不记——离开分页时输入框本来就失焦了
  const editable = (n) => { const el = n.nodeType === 1 ? n : n.parentElement; return !!el?.closest?.('[contenteditable]:not([contenteditable="false"]),input,textarea'); };
  if (!sel.isCollapsed && key && f && keep.contains(f) && !editable(a)) {
    parked.set(key, { a, ao: sel.anchorOffset, f, fo: sel.focusOffset });
  }
  try { sel.removeAllRanges(); } catch {}
}

// 回到这一页：此刻没有别的选区、记下的节点还在，就原样放回去（方向也保留）
function restoreSelection(key) {
  const p = parked.get(key);
  if (!p) return;
  parked.delete(key);
  const sel = document.getSelection?.();
  if (!sel || (sel.rangeCount && !sel.isCollapsed)) return;
  if (!p.a.isConnected || !p.f.isConnected) return;
  try { sel.setBaseAndExtent(p.a, p.ao, p.f, p.fo); } catch {}
}

// 主页（.home 外面那层 display:none）上残留的选区同理：分页盖住主页时它也落在不渲染的地方
function parkHomeSelection(screen) {
  if (screen === 'home') return;
  const sel = document.getSelection?.();
  if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
  const n = sel.anchorNode, el = n && (n.nodeType === 1 ? n : n.parentElement);
  if (el?.closest?.('.home')) { try { sel.removeAllRanges(); } catch {} }
}

export function syncDormancy(screen) {
  if (typeof document === 'undefined') return;
  for (const keep of document.querySelectorAll('.keep[data-keep]')) {
    if (keyOf(keep) === screen) wake(keep);
    else sleep(keep);
  }
  parkHomeSelection(screen);
  // 放回选区要等这一拍的 DOM 更新完（.dormant 摘掉、分页解锁）：此刻它还锁着，放进去又得扫一遍
  if (parked.has(screen)) queueMicrotask(() => { if (!document.querySelector(`.keep[data-keep="${CSS.escape(screen)}"].dormant`)) restoreSelection(screen); });
}
