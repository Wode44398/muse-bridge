<script>
  // 工作台侧栏里的「工作空间」——电脑上就该是电脑的样子。
  //
  // 从前侧栏恒挂手机版 FilesPanel：在 PC 上是一列 56px 高的大行、没有列、没有右键、
  // 没有键盘，和同一台机器上整页工作空间（FilesDesktop 那套 Explorer 级密度）完全两个东西。
  // 这里把「挂哪一套」收成【唯一一个判断点】，Claude 工作台 / Codex 工作区 / dimensio 工作台
  // 三家共用：
  //   · 侧列形态 + 精确指针（鼠标/触控板）→ FilesDesktop（内嵌形态；全盘位置栏 + 完整路径地址栏，
  //     ws 只是起点：落进含它的那个位置，不再把整页圈死在会话目录里）
  //   · 手机 / 触屏 / 底部 sheet        → FilesPanel（iOS 文件 app 那套）
  // 折叠屏展开态宽度够但仍是手指，所以判据必须是「宽 + 指针精度」两条，缺一不可。
  //
  // 公开快照访客恒走 FilesPanel：只有它有 guest 形态（去掉分享铸造/发给 AI 这些不属于访客的入口）。
  import FilesPanel from '../FilesPanel.svelte';
  import FilesDesktop from '../FilesDesktop.svelte';
  import { pointer } from '../../lib/layout.svelte.js';

  let {
    wide = false, guest = false, ws = '', rootName = '', initialPath = null, initialOpen = '',
    previewHost = '', onExit = null,
    // sessionKey：这张文件卡的挂载键（宿主 + 工作空间 + 定位目标）。同一个键重挂（工作区换形态）时接着刚才的文件夹、
    // initialOpen 不再重放，见 lib/files/wsSession.js；不给＝每次挂载都从起点来
    sessionKey = '',
    // home：会话的工作目录（绝对路径）。电脑形态侧栏「通用」里那一行直达它；缺省＝ws
    home = '',
    // theme：''＝跟全站 data-theme；'light'/'dark'＝宿主自有明暗档（dimensio），强制跟宿主
    theme = '',
  } = $props();

  const desktopUi = $derived(wide && pointer.fine && !guest);
</script>

<!-- hostChrome：三家宿主都给文件视图配了和别的工具同款的标题行 / 收起钮，页面自己的返回只管上一级 -->
{#if desktopUi}
  <FilesDesktop embedded hostChrome workspaceRoot={ws} home={home || ws} {rootName} {initialPath} {initialOpen} {sessionKey} {previewHost} {onExit} {theme} />
{:else}
  <FilesPanel hostChrome {guest} workspaceRoot={ws} {rootName} {initialPath} {initialOpen} {sessionKey} {previewHost} {onExit} {theme} />
{/if}
