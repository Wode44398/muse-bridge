<script>
  // 设置 ›「协作」：协作的设置（全局上限、各 agent 擅长、各协作空间的设置）。两套设置外壳共用这一个面板（同 HomeLayoutPanel / PageGrantsPanel 的 variant 做法）：
  //   touch   手机 / 网页的 iOS 外壳（components/Settings.svelte）：一页一个 pid（'collab' | 'collab:sp:<键>' | 'collab:hint:<agent>' | 'collab:lim:…'）
  //   desktop 桌面客户端的外壳（desktop/settings/SettingsDesktop.svelte）：分区 'collab'，子页从外壳的 clSub 读
  // 状态是一份（./store.svelte.js）；面板挂着时拉协作空间的完整条目与擅长表、订阅 collab.space / collab.agents。
  // 外部直达：./nav.js 的 openCollabSettings(工作空间键)。
  import TouchPages from './TouchPages.svelte';
  import DeskPages from './DeskPages.svelte';
  import { mountCollabSettings } from './store.svelte.js';

  let { variant = 'touch', pid = 'collab' } = $props();
  $effect(() => mountCollabSettings());
</script>

{#if variant === 'desktop'}<DeskPages />{:else}<TouchPages {pid} />{/if}
