// 按需加载的那一整块：外壳，和「外面给的名字落到哪里」。host.svelte.js 动态引它，别处不引。
export { default as Shell } from './SettingsShell.svelte';
export { isAdminPlace, place } from './shell/nav.svelte.js';
