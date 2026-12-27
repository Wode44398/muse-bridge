<script>
  // 线稿小图形（14 格），颜色跟 currentColor。四个分页里的往来卡、协作芯片、文件夹行用。
  //   活动类型：shell 运行命令 / edit 编辑 / read 读取 / search 检索 / view 查看媒体 / plan 规划 / wait 等待
  //            ——这七种的路径与 ../Row.svelte 里行的第二行画的是同一组（inpage.render.test.js 核对两处逐字一致）
  //   整组的状态：pause 暂停 / offline 等待网络恢复（同样画在行里，两处一致）；play 继续（只作按钮）
  //   往来方向：out 派出 / in 转来 / back 回报
  //   另有：team 协作（一前一后两个人，照 Anthropicons U+E106 的比例画进 14 格；12-15 换掉原来像哑铃的「两点一线」）、check 对勾、chev 向右的箭头、folder 文件夹（工作空间：外派成员住在哪 / 组在哪）
  // 认不出的 k 画成空的（占位不变）。只画，不带读屏文字（aria-hidden），说明由外层给。
  let { k = '', size = 14 } = $props();
</script>

<svg class="gy" viewBox="0 0 14 14" width={size} height={size} aria-hidden="true">
  {#if k === 'shell'}<path d="M3 4.3 5.9 7 3 9.7M7.5 10h3.5" />
  {:else if k === 'edit'}<path d="M9.3 2.7 11.3 4.7 5.2 10.8 2.7 11.3 3.2 8.8Z" />
  {:else if k === 'read'}<path d="M3.7 2.3h4.2l2.4 2.4v7H3.7ZM5.6 7.2h2.8M5.6 9.3h2.8" />
  {:else if k === 'search'}<circle cx="6.1" cy="6.1" r="3.4" /><path d="M8.7 8.7 11.3 11.3" />
  {:else if k === 'view'}<rect x="2.1" y="3.1" width="9.8" height="7.8" rx="1.9" /><path class="f" d="M6 5.5v3L8.6 7Z" />
  {:else if k === 'plan'}<path d="M4 2.5v9M4 6c0 2.5 6 .9 6 3.5v2" />
  {:else if k === 'wait'}<circle cx="7" cy="7" r="4.7" /><path d="M7 4.4V7l1.9 1.1" />
  {:else if k === 'pause'}<path d="M5 3.7v6.6M9 3.7v6.6" />
  {:else if k === 'offline'}<path d="M1.9 5.7a7.3 7.3 0 0 1 2.7-1.8M6.8 3.4a7.3 7.3 0 0 1 5.3 2.3M4 8a4.3 4.3 0 0 1 2.4-1.2M8.8 7.2A4.3 4.3 0 0 1 10 8M3 2.4l7.8 9" /><circle class="f" cx="7" cy="10.6" r=".85" />
  {:else if k === 'out'}<circle class="f" cx="3.6" cy="10.4" r="1.5" /><path d="M6 8 11 3M7.4 3H11v3.6" />
  {:else if k === 'in'}<circle class="f" cx="3.6" cy="10.4" r="1.5" /><path d="M11 3 6.4 7.6M6.4 4.4v3.2h3.2" />
  {:else if k === 'back'}<path d="M11.2 3.2v3.3a2.4 2.4 0 0 1-2.4 2.4H3.4M5.9 6.3 3.3 8.9l2.6 2.6" />
  {:else if k === 'team'}<circle cx="3.9" cy="6" r="1.45" /><circle cx="9.3" cy="4.5" r="1.9" /><path d="M1.6 11.7v-.3a2 2 0 0 1 2-2h1.3M6.4 11.7v-.9a2.4 2.4 0 0 1 2.4-2.4h1a2.4 2.4 0 0 1 2.4 2.4v.9" />
  {:else if k === 'check'}<path d="M3 7.5 5.8 10.2 11 4.2" />
  {:else if k === 'chev'}<path d="M5.2 3.6 8.6 7 5.2 10.4" />
  {:else if k === 'play'}<path class="f" d="M4.9 3.5v7a.5.5 0 0 0 .76.43l5.6-3.5a.5.5 0 0 0 0-.86l-5.6-3.5a.5.5 0 0 0-.76.43Z" />
  {:else if k === 'folder'}<path d="M2.2 4.1c0-.6.4-1 1-1h2.4l1.1 1.2h4.1c.6 0 1 .4 1 1v4.6c0 .6-.4 1-1 1H3.2c-.6 0-1-.4-1-1Z" />
  {/if}
</svg>

<style>
  .gy { flex: none; display: block; fill: none; stroke: currentColor; stroke-width: 1.25; stroke-linecap: round; stroke-linejoin: round; }
  .gy .f { fill: currentColor; stroke: none; }
</style>
