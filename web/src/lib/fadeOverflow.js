// 标题放不下时右缘渐隐、不用省略号（维护者 12-11：侧栏里被行尾图标挡住的标题「不要…，直接渐隐虚化」；同日「别的分页也这么做」）。
// 只量、不滚：溢出了就在节点上挂 data-ov；渐隐由下面注入的一条全局规则按 [data-fo][data-ov] 画（右缘 --fo-fade，缺省 24px，
// 渐变到透明），没溢出就原样。组件自己写了 [data-ov] 的遮罩（Claude 侧栏的 .d-title、协作行 Row 的 dense 标题）以自己的为准。
// 会话标题那种悬停会滚的用 lib/marquee.js（它自己也挂 data-ov），这里给只要渐隐的标题。
// 宽度变（侧栏拉宽、行尾按钮伸出来把标题挤窄）由 ResizeObserver 重量——回调在布局之后、绘制之前，挤窄的那一帧就换成渐隐，
// 不会先露一帧硬切；文字变了宽度不一定变（本来就顶满），另由 MutationObserver 重量；网页字体晚到也重量一次。
// 用法：use:fadeOverflow，或 use:fadeOverflow={false} 关掉（共用组件只在某些形态下要）。节点要自带 overflow:hidden 与不折行。
// 宽度会做动画的标题（工作空间顶栏的位置名、路径段：胶囊收起、新一段从零长出来）用 use:fadeOverflow={{ ramp: true }}：
// 渐隐宽度跟着溢出量走（溢出量的两倍，封顶 24px；ramp 给数字就按它封顶），差一点就放下时只剩一丝，正好放下时是零——
// 字是被连续抹出来的，收尾不会有「最后一个字从半透明跳成实的」那一下。做法是每次量完把 --fo-fade 写在节点上，规则还是下面那一条。
// （维护者 12-11：省略号在宽度动画里每帧重算，字一个个蹦出来「太拖沓」。）
// dimensio 前端是另一个包，有一份同规格的 TS 副本（harness/web/src/lib/fade-overflow.ts），改规格两处一起改；
// ramp 这一档只有这份有（dimensio 那边没有会动宽度的标题），那边用到时照搬 check 里那几行。

const STYLE_ID = 'fo-style';   // 两份副本共用这个 id：同一个文档里只注入一次
const CSS = `
[data-fo][data-ov] { text-overflow: clip;
  -webkit-mask-image: linear-gradient(to right, #000 calc(100% - var(--fo-fade, 24px)), transparent);
  mask-image: linear-gradient(to right, #000 calc(100% - var(--fo-fade, 24px)), transparent); }
`;

const live = new Set();
const ramps = new WeakMap();   // 节点 → 渐隐宽度的上限（px）；只有 ramp 档的节点在里面
let ro = null;

function check(node) {
  const d = node.scrollWidth - node.clientWidth, ov = d > 1;
  const cap = ramps.get(node);
  if (cap) {
    const w = ov ? Math.min(cap, d * 2) + 'px' : '';
    if (node.style.getPropertyValue('--fo-fade') !== w) { if (w) node.style.setProperty('--fo-fade', w); else node.style.removeProperty('--fo-fade'); }
  }
  if (ov === ('ov' in node.dataset)) return;
  if (ov) node.dataset.ov = '';
  else delete node.dataset.ov;
}

function observer() {
  if (!ro && typeof ResizeObserver !== 'undefined') ro = new ResizeObserver((es) => { for (const e of es) check(e.target); });
  return ro;
}

let ready = false;
function setup() {
  if (ready || typeof document === 'undefined') return;
  ready = true;
  if (!document.getElementById(STYLE_ID)) {
    const st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent = CSS;
    document.head.appendChild(st);
  }
  document.fonts?.addEventListener?.('loadingdone', () => { for (const n of live) check(n); });
}

const DEFAULT_FADE = 24;
// 参数：true / 不给＝开；false＝关；{ on, ramp }——ramp: true 按 24px 封顶，给数字按它封顶
const read = (p) => (p && typeof p === 'object'
  ? { on: p.on !== false, cap: p.ramp ? (typeof p.ramp === 'number' ? p.ramp : DEFAULT_FADE) : 0 }
  : { on: p !== false, cap: 0 });

export function fadeOverflow(node, param = true) {
  let mo = null;
  const setCap = (cap) => {
    if (cap) { ramps.set(node, cap); return; }
    if (ramps.delete(node)) node.style.removeProperty('--fo-fade');
  };
  const start = () => {
    if (mo) { check(node); return; }
    setup();
    live.add(node);
    node.dataset.fo = '';
    const ob = observer();
    ob?.observe(node);
    mo = new MutationObserver(() => check(node));
    mo.observe(node, { childList: true, characterData: true, subtree: true });
    // 挂上的第一次不在这里量：观察者在这一帧布局之后、绘制之前自己会报一次。一页几十个标题一挂一量，每个都逼浏览器当场重排，推入一页要多卡一倍
    if (!ob) check(node);
  };
  const stop = () => {
    if (!mo) return;
    live.delete(node);
    ro?.unobserve(node);
    mo.disconnect();
    mo = null;
    delete node.dataset.ov;
    delete node.dataset.fo;
    node.style.removeProperty('--fo-fade');
  };
  const apply = (p) => {
    const { on, cap } = read(p);
    setCap(on ? cap : 0);
    if (on) start(); else stop();
  };
  apply(param);
  return {
    update: apply,
    destroy() { stop(); ramps.delete(node); },
  };
}
