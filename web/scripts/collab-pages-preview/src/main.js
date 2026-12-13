// 预览页入口：字体同正式版（Claude、Antigravity 两页的字体在这里面），四套宿主令牌，翻译层先就绪（?lang=en 可以看英文），再挂预览页。
// 不引正式版的 app.css 与各页的主题文件：它们带着整页的全局规则，这里只要各页的令牌（hosts.css 里照抄了用得到的那几个）。
// i18n-ignore-file（开发专用页）
import '../../../src/visuals/fonts.css';
import './hosts.css';
import { mount } from 'svelte';
import { initI18n } from '../../../src/lib/i18n.js';

initI18n()
  .then(() => import('./Preview.svelte'))
  .then((m) => mount(m.default, { target: document.getElementById('app') }));
