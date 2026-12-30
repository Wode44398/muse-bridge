// Codex 在设置里的适配层。面板在 panels/，由 ../../panels/index.js 按需取
import settings from './settings.svelte.js';
import pool from './pool.svelte.js';
import memory from './memory.svelte.js';
import desktop from './desktop.svelte.js';
import local from './local.svelte.js';
import prompt from './prompt.svelte.js';
import dispatch from './dispatch.svelte.js';
export default [settings, pool, memory, desktop, local, prompt, dispatch];
