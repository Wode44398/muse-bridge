// 舞台给样稿组件的 props：明暗、参数改了组件原地更新，不用重挂。
export function createProps(init) {
  const s = $state(init);
  return s;
}
