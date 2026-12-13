// 样稿配置。外框和舞台都会读这份文件，所以这里只放数据和动作函数，不要 import 样稿组件或样式。
// 动作函数的第一个参数是 Scene.svelte 导出的接口（export function 的那些），第二个是 kit（时钟、act）。
// 动作函数里不能等虚拟时间（逐帧时没人推时间就永远等不到）；要分几步演，就在里面用 setTimeout 排后面几步。
export default {
  id: '{{id}}',
  title: '{{title}}',
  // 第一个是默认版本。只有一个版本时外框不出版本切换和并排对照
  variants: [
    { id: 'new', label: '新版' },
    { id: 'old', label: '现状' },
  ],
  themes: ['dark', 'light'],
  devices: ['desktop', 'phone'],
  scenarios: [
    { id: 'open', label: '展开', run: (s) => s.open(), duration: 520 },
    { id: 'close', label: '收起', setup: (s) => s.open(), run: (s) => s.close(), duration: 420 },
  ],
  // notes[版本][动作] = [[开始毫秒, 结束毫秒, 一句话]]；开始写 -1 表示全程适用
  notes: {
    new: {
      open: [
        [0, 90, '按下：卡片先往回收一点，松手才放出去'],
        [0, 460, '尺寸、圆角、投影、内容都读同一根弹簧的进度，同一帧算出来'],
        [-1, -1, '展开途中再点：从当前的形状和速度直接掉头'],
      ],
      close: [[0, 300, '收起比展开短，不过冲']],
    },
    old: {
      open: [[0, 300, '现状：高度走 CSS 过渡，内容一上来就整块显出来']],
    },
  },
  params: [
    { id: 'stiffness', label: '弹簧刚度', min: 120, max: 900, step: 10, value: 420 },
    { id: 'damping', label: '阻尼比', min: 0.4, max: 1.2, step: 0.01, value: 0.78 },
  ],
  help: ['直接点卡片也能展开、收起。'],
};
