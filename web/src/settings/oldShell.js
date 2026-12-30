// 旧外壳按需加载的那一整块：手机与网页的一套、桌面客户端的一套、叠在上面的服务器管理。host.svelte.js 动态引它，别处不引。
// 删旧外壳时这个文件一起删。
export { default as Settings } from '../components/Settings.svelte';
export { default as SettingsDesktop } from '../desktop/settings/SettingsDesktop.svelte';
export { default as ServerAdmin } from '../components/admin/ServerAdmin.svelte';
