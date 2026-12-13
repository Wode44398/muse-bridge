// 预览页入口：全局样式与字体同正式版的 main.js，翻译层先就绪（?lang=en 可以看英文），再挂预览页。
// i18n-ignore-file（开发专用页）
import '../../../src/app.css';
import '../../../src/visuals/fonts.css';
import { mount } from 'svelte';
import { initI18n } from '../../../src/lib/i18n.js';

initI18n()
  .then(() => import('./Preview.svelte'))
  .then((m) => mount(m.default, { target: document.getElementById('app') }));
