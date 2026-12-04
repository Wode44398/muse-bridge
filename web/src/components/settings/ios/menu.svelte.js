// 选择项在宽屏上的样子：不推入选择页，从行尾的当前值那里长出一张锚定的小菜单（手机上照旧推入选择页）。
// 状态只有一份：哪一行（锚点元素）、有哪些选项、现在是哪个、选了交给谁。菜单组件是 PickMenu.svelte，外壳挂在面板里。
export function createPickMenu() {
  let menu = $state(null);   // null | { anchor: Element, title, options: [{ value, label, desc?, disabled? }], value, onpick }
  // 菜单开着时再点同一行＝收起：按下那一刻菜单先收了（点外面），紧跟着的这次点击不该把它重新打开
  let shut = { row: null, at: 0 };
  function open(anchor, o) {
    if (!anchor) return;
    if (shut.row === anchor && performance.now() - shut.at < 400) return;
    // 锚在行尾那个值上（没有就锚整行）：菜单从那里长出来
    const el = anchor.querySelector?.('.r-d') || anchor;
    menu = { ...o, anchor: el, row: anchor };
  }
  function close() { if (menu) shut = { row: menu.row, at: performance.now() }; menu = null; }
  function pick(v) { const m = menu; menu = null; if (m && v !== m.value) m.onpick?.(v); }
  return { get menu() { return menu; }, open, close, pick };
}
