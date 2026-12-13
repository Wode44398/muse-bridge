// 工作台（图像页打开一件之后）和外壳之间共用的一点状态。工作台开没开不在这里：看 studio.focus?.page === 'image'（benchOn）。
// 外壳只读 crumb、把右上胶囊里给工作台留的那个节点登记到 capEl；其余都是工作台自己的。
export const bench = $state({
  crumb: { title: '', ver: 0 },   // 左上胶囊：作品名（提示词摘要）和链上第几版（0 = 不显示）
  capEl: null,                    // 右上胶囊里给工作台挂控件（缩放 / 导出 / 更多）的节点，外壳 bind:this 到这里
  railW: 0, sideW: 0,             // 工作台左工具栏、右列此刻占的宽度（外壳摆左右胶囊时让开）
  // —— 工作台和输入栏（CreateFrame / Composer，同属工作台这条线）之间 ——
  on: false,                      // 工作台的版面已经铺开（输入栏挪到画布下沿、手机上贴底）
  mask: null,                     // 画着的蒙版：{ n: 笔数, thumb: 缩略 SVG } 或 null；输入栏挂一枚「蒙版」标签
  clearMask: null,                // () => void：标签上的 ×
  halt: null,                     // () => void：这条链有一轮在等结果且能取消时，发送键变成停止
  submit: null,                   // (text) => Promise<{ ok, error }>：工作台里发送（有蒙版时走 benchRun）
});
