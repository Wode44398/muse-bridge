// Antigravity 在设置里的适配层。面板在 panels/，由 ../../panels/index.js 按需取
import settings from './settings.svelte.js';
import pool from './pool.svelte.js';
import { mcp, plugins } from './cli.svelte.js';
import prompt from './prompt.svelte.js';
import dispatch from './dispatch.svelte.js';
export default [settings, pool, mcp, plugins, prompt, dispatch];
