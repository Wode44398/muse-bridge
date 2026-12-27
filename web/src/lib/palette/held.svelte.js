// 主页的 Dock 此刻是不是借给了命令面板（面板开着时它变成了搜索框，见 components/palette/PullPanel.svelte 与 Palette.svelte）。
// 主页据此不再画那块藏起来的玻璃。单独一个小文件：主页不用为这一个开关去引整个面板。
export const held = $state({ dock: false });
