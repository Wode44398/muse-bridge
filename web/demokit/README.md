# 样稿台（web/demokit）

做界面样稿（demo）的共用底座：一份配置 + 一个组件 = 能直接双击打开的单文件样稿，自带外框（版本对照、明暗、设备、慢放、逐帧、时间轴、说明、调参）和闪动检测。
样稿目录本身不在这个仓库里，命令一律传样稿目录的路径。

```
node web/demokit/cli.mjs new <名字> [--title 标题]      在当前目录下建 <名字>/（模板：配置 + 本体 + README + 现状/）
node web/demokit/cli.mjs dev <样稿目录>                 开发服，改源码即时热更新（端口从 5290 往上找空的）
node web/demokit/cli.mjs build <样稿目录>               打成 <样稿目录>/index.html（单文件，资源全内联）
node web/demokit/cli.mjs check <样稿目录> [--quick]     闪动检测，报告写进 <样稿目录>/检测/
```

## 样稿目录长什么样

```
<名字>-demo/
  src/demo.config.js   配置：标题、版本、动作、逐条说明、可调参数（只放数据和动作函数，不 import 组件和样式）
  src/Scene.svelte     本体（或 src/scene.js 导出 { mount(target, props) }）
  src/demo.vite.js     （可选）样稿自带的 Vite 插件，常用来把正式版里的一块换成新版，见下文
  src/…                本体用到的其余组件、数据
  README.md            现状与根因、方向、来源、移植要点、检测结论
  现状/                现状截图
  index.html           build 产物，交付的就是它
  检测/                check 产物
```

正式版组件直接引用：`import X from '@web/components/…'`（`@web` = `web/src`，`@pub` = `web/public`，`@hx` = harness 前端）。不要复制、仿写正式版组件；现状那一版也尽量挂正式版组件本身。

## 配置（src/demo.config.js）

```js
export default {
  id: 'toolbar-liquid',                 // 外框在本机记选择用的键
  title: '工作空间顶栏 · 液态展开',
  variants: [{ id: 'new', label: '新版' }, { id: 'old', label: '现状' }],   // 第一个是默认；两个以上可并排对照
  themes: ['dark', 'light'],            // false = 不出明暗切换
  devices: ['desktop', 'phone'],        // 预设 desktop 1081×704、phone 393×852、tablet 820×1180；也可写 { id, label, w, h }
                                        // 不写 phone 的（只有电脑版的页面）：手机上打开时把第一档整块等比缩小显示，不按手机宽度重排
  scenarios: [                          // 动作：外框的「演一遍」、逐帧、时间轴，和检测，都按动作来；第一个是默认选中的
    { id: 'open', label: '展开', run: (s, kit) => s.open(), duration: 560 },
    { id: 'close', label: '收起', setup: (s) => s.open(), run: (s) => s.close(), duration: 460 },
    { id: 'tour', label: '完整演示', run: (s) => s.tour(), duration: 40000, check: false },   // check:false = 检测默认不测
  ],
  notes: { new: { open: [[0, 90, '按下：…'], [-1, -1, '全程适用的一句']] } },   // notes[版本][动作] = [[开始ms, 结束ms, 一句话]]
  params: [                             // 调参面板：数值（min/max/step）、开关（value 是布尔）、选项（options，多于 5 个变下拉）、颜色（type: 'color'）
    { id: 'stiffness', label: '弹簧刚度', min: 120, max: 900, step: 10, value: 420, group: '动效' },   // group 相同的排在一个小标题下
    { id: 'glass', label: '材质', options: [{ id: 'clear', label: '通透' }, { id: 'ink', label: '墨' }], value: 'clear', group: '材质' },
    { id: 'tint', label: '着色', type: 'color', value: '#3a6df0', group: '材质' },
  ],
  help: ['直接点卡片也能展开、收起。'],
  compare: true,                        // false = 不出并排对照
};
```

动作函数的第一个参数是本体导出的接口（Svelte 组件里 `export function open()` 那些），第二个是 kit。
**动作函数里不能等虚拟时间**（逐帧时没人推时间就永远等不到）：要分几步演，就在里面用 `setTimeout` 排后面几步。

## 本体（src/Scene.svelte）

外框经 props 传进来：`variant`、`theme`、`dark`、`device`、`params`（调参面板的值，改了原地更新）、`kit`。

- `export function reset()`：复位到初始状态。没有的话外框会整个重挂来复位（慢一点，也对）。
- `kit.act(id)`：用户在舞台里直接点出了某个动作时报一声，外框从这一刻计时、换说明。
- `kit.setParams({ … })`：舞台把参数的实际值回写给调参面板（选了一个预设、一次改好几项时）。
- 舞台是一个视口等于设备尺寸的 iframe：媒体查询、`vh`、`position: fixed`、正式版的全局样式都按这块算，和外框互不干扰。根元素铺满即可。
- 明暗：舞台页的 `<html>` 上已经挂好 `data-theme`、`.dark`、`color-scheme`，正式版组件直接就对。
- 一直在动的装饰（壁纸、转圈）给元素加 `data-kit-live`，检测的「停下后还在动」就不算它。

## 换掉正式版里的一块（src/demo.vite.js，可选）

新版只改了正式版页面里的一块（比如设置里某个分区的一个子组件）时，整页照样挂正式版组件，只把那一块换成样稿里的新版：
`src/demo.vite.js` 默认导出 Vite 插件数组，或 `({ WEB, REPO, KIT, demo, norm }) => 插件数组`，dev / build / check 都会带上。

```js
// 正式版 Customize.svelte 里 import 的 PluginsPanel 换成样稿的 PanelSwitch（它按版本挂正式版或新版）
import { join } from 'node:path';
export default ({ WEB, demo, norm }) => {
  const official = norm(join(WEB, 'src/components/ext/PluginsPanel.svelte')).toLowerCase();
  return [{
    name: 'swap-plugins-panel', enforce: 'pre',
    async resolveId(id, importer, opts) {
      if (!importer || !id.endsWith('PluginsPanel.svelte') || norm(importer).toLowerCase().startsWith(norm(demo.src).toLowerCase())) return null;
      const r = await this.resolve(id, importer, { ...opts, skipSelf: true });
      return r && norm(r.id).toLowerCase() === official ? join(demo.src, 'PanelSwitch.svelte') : null;
    },
  }];
};
```

样稿自己文件里的 import 不换（上面第一个判断），所以「现状」那一版在样稿里直接 `import X from '@web/…'` 照样拿到正式版。

挂整页正式版组件时常碰到：正式版模块里的懒加载 `import()`（如 `lib/pluginUi`、`lib/pluginApps` 会把大半个 app 拉进来），单文件 IIFE 打包报「UMD and IIFE are not supported for code-splitting builds」。样稿用不到那些懒加载的功能时，在同一个 `demo.vite.js` 里加一个 `transform`，把 `web/src` 里的 `import(` 换成拒绝的 Promise，例子见 `bridge前端设计/未实装/extensions-layout-demo/src/demo.vite.js`。

## 一只表

整页的时间只有一只表（`clock/clock.js`，构建时作为舞台页第一个脚本内联）。1× 时它是透明的：rAF 原样交给浏览器，动画由浏览器自己跑，样稿的时序和正式版一样。
慢放、逐帧、卡顿仿真时接管：每帧只取一次时间，这一帧所有 rAF 回调拿到同一个值；CSS 过渡和 WAAPI 动画全部暂停、每帧按同一个时间拨 `currentTime`；
`setTimeout` / `setInterval`、`performance.now`、`Date.now` 都按虚拟时间走。所以样稿里**不要**自己再接管 rAF、写慢放时钟。

逐帧时触发动作后，先在同一时刻跑一轮 rAF 回调再出第一帧：浏览器里点击之后的第一帧也是先跑回调、再画到屏幕上（组件挂上后在回调里摆位置，那个没摆好的样子用户看不到）。

外框的按键：R 演一遍，P 逐帧，逗号 / 句号 上一帧 / 下一帧。拖时间轴是从头重演到那一刻，同一时刻每次画面一样。
左下角的动作菜单选了就演一遍（逐帧时停在第 0 帧）；第一个动作是打开时默认选中的，放「完整演示」最省事。

卡顿仿真：动作开始后的一段时间里，主线程按手机录屏量到的节奏掉帧（rAF 回调、计时器、布局类动画停住），合成线程动画（transform / opacity / filter）照走。

## 闪动检测（check）

用无头 Edge（真 GPU）逐帧演每个动作两遍——正常一遍、卡顿仿真一遍——截图并记元素轨迹，查五类问题，有「必须改」的退出码为 1：

| 问题 | 怎么判 | 常见根因 |
|---|---|---|
| 闪一下 | 某处这一帧和前后两帧都差得多，前后两帧彼此却差不多，成片；把前后两帧按形状对齐后，这一帧比两边都亮（或都暗）。面积不到 600 像素的只提醒（半透明几层交错时常见误报） | 换材质 / 贴图、组件重挂、画布清空一帧、过渡起点错 |
| 撕裂 / 局部倒退 | 卡顿那一遍出现正常那一遍从没有过的画面，或某块画面的进度往回跳 | 同一块画面一半跟合成线程（CSS 过渡）走、一半跟主线程（rAF）走 |
| 来回跳 / 跳了又回 | 元素位置 8 帧内反向 3 次以上；或一帧突然挪开 ≥4px、停住、十二帧内又反向挪 | `{#key}` 新旧同时占位、滚动条冒出又消失、高度先撑后塌 |
| 两个驱动抢同一个属性 | 脚本逐帧写的内联样式属性上，同时挂着这个属性的 CSS 过渡或动画 | 逐帧驱动的元素忘了去掉 `transition` |
| 提醒：画布改尺寸 / 停下后还在动 | 动作期间 canvas 改了两次以上尺寸；结束 0.8 秒后画面仍在变 | 每帧按准确尺寸建纹理；装饰动画没标 `data-kit-live` |

```
check <样稿目录>                       全部设备 × 全部版本 × 第一个明暗 × 全部动作
  --quick                              只看第一个设备、第一个版本
  --device phone --variant new --scenario open,close --theme all
  --out <目录>  --timeout <分钟，默认 20>  --headed（有界面的 Edge，只在主会话里用）
check --plan <计划.json>               检测正式版页面（实装后用同一套判据再跑一遍）
```

检测计划（正式版页面）：

```json
{ "name": "主页协作通知块", "url": "http://127.0.0.1:5173/", "devices": ["phone"],
  "ready": "document.querySelector('.home')",
  "cookies": [{ "name": "…", "value": "…", "url": "http://127.0.0.1:5173" }],
  "scenarios": [{ "id": "fan", "label": "展开一叠", "setup": "", "run": "document.querySelector('.slot .hit').click()", "duration": 700 }] }
```

时钟和探针在文档创建时注入；每个动作重新加载页面、停稳、执行 setup、记一帧「动作前」、执行 run，再逐帧演。

判据的自测：`node web/demokit/check/selftest.mjs`（标定样稿 `check/fixtures/flicker-demo` 每个版本带一种已知毛病，改了判据或阈值后跑）。

## 目录

```
cli.mjs            命令行入口（只做分派）
cli/               new / dev / build、共用 Vite 配置
clock/             时钟（clock.js）、舞台页最先跑的存储垫片（boot.js）
kit/               外框（shell/）、舞台运行时（frame/）、两个包的入口
check/             闪动检测：无头 Edge、页面探针、分析、报告、自测与标定样稿
template/          new 用的样稿骨架
```
