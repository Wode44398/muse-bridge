// dimensio 在设置里的适配层。面板在 panels/，由 ../../panels/index.js 按需取
import settings from './settings.svelte.js';
import dispatch from './dispatch.svelte.js';
import local from './local.svelte.js';
export default [settings, dispatch, local];
