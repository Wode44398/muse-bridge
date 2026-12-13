// 标题放不下时右缘渐隐、不用省略号（Svelte action）。只量、不滚：溢出了就在节点上挂 data-ov；渐隐由下面注入的一条全局规则
// 按 [data-fo][data-ov] 画（右缘 --fo-fade，缺省 24px，渐变到透明），没溢出就原样。
// 宽度变（侧栏拉宽、行尾按钮伸出来把标题挤窄）由 ResizeObserver 重量（布局之后、绘制之前，挤窄的那一帧就换成渐隐）；
// 文字变了另由 MutationObserver 重量；网页字体晚到也重量一次。节点要自带 overflow:hidden 与不折行。
// 用法：use:fadeOverflow，或 use:fadeOverflow={false} 关掉。
// 这是 bridge 前端 web/src/lib/fadeOverflow.js 的同规格 TS 副本（dimensio 前端是另一个包，引不到那边）；
// 改规格两处一起改。两份共用同一个样式 id，嵌在 bridge 里时同一个文档只注入一次。

const STYLE_ID = "fo-style";
const CSS = `
[data-fo][data-ov] { text-overflow: clip;
  -webkit-mask-image: linear-gradient(to right, #000 calc(100% - var(--fo-fade, 24px)), transparent);
  mask-image: linear-gradient(to right, #000 calc(100% - var(--fo-fade, 24px)), transparent); }
`;

const live = new Set<HTMLElement>();
let ro: ResizeObserver | null = null;

function check(node: HTMLElement) {
  const ov = node.scrollWidth - node.clientWidth > 1;
  if (ov === "ov" in node.dataset) return;
  if (ov) node.dataset.ov = "";
  else delete node.dataset.ov;
}

function observer(): ResizeObserver | null {
  if (!ro && typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver((es) => {
      for (const e of es) check(e.target as HTMLElement);
    });
  }
  return ro;
}

let ready = false;
function setup() {
  if (ready || typeof document === "undefined") return;
  ready = true;
  if (!document.getElementById(STYLE_ID)) {
    const st = document.createElement("style");
    st.id = STYLE_ID;
    st.textContent = CSS;
    document.head.appendChild(st);
  }
  document.fonts?.addEventListener?.("loadingdone", () => {
    for (const n of live) check(n);
  });
}

export function fadeOverflow(node: HTMLElement, on: boolean = true) {
  let mo: MutationObserver | null = null;
  const start = () => {
    if (mo) return;
    setup();
    live.add(node);
    node.dataset.fo = "";
    observer()?.observe(node);
    mo = new MutationObserver(() => check(node));
    mo.observe(node, { childList: true, characterData: true, subtree: true });
    check(node);
  };
  const stop = () => {
    if (!mo) return;
    live.delete(node);
    ro?.unobserve(node);
    mo.disconnect();
    mo = null;
    delete node.dataset.ov;
    delete node.dataset.fo;
  };
  if (on !== false) start();
  return {
    update(v: boolean) {
      if (v === false) stop();
      else start();
    },
    destroy: stop,
  };
}
