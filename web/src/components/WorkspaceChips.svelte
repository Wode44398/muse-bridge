<script>
  // 输入框上方的「归属状态栏」——把 claude.ai /code 那套芯片搬了过来：
  //   目录芯片（点开 → 工作台·文件） + 分支/worktree 分体胶囊（点开 → 工作台·审阅）。
  //
  // 形制逐条对齐官方实测规格（bridge前端设计/claude页面设计参考资源/code分页-状态栏芯片/规格.md，
  // 2026-08-21 从 claude.ai DOM + 桌面客户端 ion-dist 源码两路取的）：
  //   高 24 / 左右 padding 6 / 图标文字间距 6 / 圆角 6 / 字 13-19 / 标签 max-w 160；
  //   分支与 worktree 不是两颗芯片，是【同一颗胶囊的左右两半】——底色与描边挂外层、
  //   两半透明且圆角继承，中间 1px×10 分隔线在 hover/focus 整颗时淡出。
  //
  // 最左边是「电脑」芯片（DeviceChip，官方那颗运行环境芯片的 bridge 版）：Claude 跑在服务端，
  // 这颗芯片说的是这个会话连着你哪台电脑（设备）——看屏幕、操作电脑都经它。
  //
  // 协作芯片（全 agent 协作第二批，四页共用的 components/collab/inpage/CollabChip）：只在这个项目是协作空间时出现，
  // 插在目录芯片之后；点开的卡（CollabPop）挂在这一排上（.wchips 相对定位、折行不横滚，不裁切），量着芯片的位置往上长。
  // 不是协作空间、协作没开时 spaceOf 回 null，这一排与原来逐字相同。临时对话没有这一排（ClaudeStage 换成 TempChatBand）。
  // 按 bridge 自己的规矩改的一处：
  //   · worktree 勾选框不用官方那抹蓝（#2a78d6）——本页配色铁律「彩色只留星芒」，
  //     故走 .submit 同款黑白反相（底 --text / 勾 --bg）。
  //
  // worktree 半区两种身份（官方同款：新对话前是开关，会话开跑后只读）：
  //   · armable（空态、还没有会话）且工作空间是 git 主检出 → 【开关】：勾上再发第一条消息，
  //     服务端先从当前分支切一个 worktree（<仓库>/.claude/worktrees/<名>，分支 claude/<名>），
  //     整个会话在里面跑、主检出不动（src/claude-worktrees.mjs）。勾选状态记在 prefs，跨对话保留。
  //   · 当前工作空间本身就是 linked worktree（worktree 会话、或项目目录就是个 worktree）→
  //     【只读指示】已勾，告诉你「不是主检出」——正是删 worktree 前最该看见的一眼。
  import { dock, openDock, ensureDockMeta } from '../lib/dock.svelte.js';
  import { prefs, savePrefs, session, ui } from '../lib/state.svelte.js';
  import { t } from '../lib/i18n.js';
  import PrChip from './claude/PrChip.svelte';   // 当前会话绑定了拉取请求时，分支胶囊后面接一颗「#123 ●」
  import DeviceChip from './claude/DeviceChip.svelte';
  import SharedFolderTag from './claude/workspace/SharedFolderTag.svelte';   // 插件标成「与 Antigravity 共用」的文件夹
  import CollabChip from './collab/inpage/CollabChip.svelte';
  import CollabPop from './collab/inpage/CollabPop.svelte';
  import { spaceOf } from '../lib/collab/pages.svelte.js';
  import { openSession } from '../lib/chat.svelte.js';

  // name = 当前项目名（真实项目里就等于文件夹名；快照对话的桶目录名是 UUID，只有项目名可读）
  // armable = 还没有会话的新对话空态——只有这时 worktree 勾选框能点
  let { name = '', armable = false } = $props();

  const ws = $derived(dock.ws || '');
  const meta = $derived(dock.meta);
  // 项目名优先，兜底取路径末段：Windows 反斜杠与 POSIX 斜杠都吃，末尾分隔符先削掉
  const folder = $derived(name || (ws ? ws.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || ws : ''));
  const branch = $derived(meta?.git ? meta.branch || null : null);
  const isWorktree = $derived(!!meta?.git && !!meta.worktree);
  const canToggle = $derived(armable && !!meta?.wtNew);   // 服务端认可（git 主检出、支持 worktree 会话）才给开关
  function toggleWorktree() { prefs.worktree = !prefs.worktree; savePrefs(); }
  // 快照访客（/c/ 公开链接）不给看归属：服务端本就不下发真实路径，前端也别露目录名
  const show = $derived(!!ws && ws !== 'snap' && !dock.snap);

  $effect(() => { if (show && !dock.meta) ensureDockMeta(); });

  // —— 协作芯片 ——（项目 id 与目录都给：服务端总览里 Claude 的项目 id 与这一页是同一张项目表）
  const space = $derived(show ? spaceOf('claude', { id: session.projectId || undefined, path: ws }) : null);
  const dark = $derived(ui.theme !== 'light');
  let popOpen = $state(false);
  let chipEl = $state(null);
  // 卡跟着「哪个协作空间里的哪条会话」走：换了会话、这条会话不在协作空间里了（space 变空），都收起——不然切走再切回来卡会自己弹出来
  const popKey = $derived(space ? space.key + '|' + (session.id || '') : '');
  $effect(() => { void popKey; popOpen = false; });
  const openOwn = (id) => { if (id) openSession(id); };
</script>

<!-- 协作芯片的小图形用这一排自己的字形（Anthropicons U+E106，一前一后两个人），与文件夹、分支同尺寸同字重 -->
{#snippet collabIcon()}<span class="ic" aria-hidden="true">&#xe106;</span>{/snippet}

{#if show}
  <div class="wchips" class:co={!!space} data-pet-shelf="chips" data-pet-pref="2" data-pet-inset="0">
    <DeviceChip />
    <button class="chip" title={ws} onclick={() => openDock('files')}>
      <span class="ic" aria-hidden="true">&#xe072;</span>
      <span class="lbl">{folder}</span>
      <SharedFolderTag {ws} />
    </button>
    {#if space}<CollabChip agent="claude" sessionId={session.id || ''} {space} open={popOpen} {dark} bind:el={chipEl} ontoggle={(v) => (popOpen = v)} icon={collabIcon} />{/if}

    {#if branch}
      <div class="split">
        <button class="half" title={t('分支 · 审阅变更')} onclick={() => openDock('review')}>
          <span class="ic" aria-hidden="true">&#xe078;</span>
          <span class="lbl">{branch}</span>
        </button>

        {#if canToggle}
          <span class="divi" aria-hidden="true"></span>
          <button class="half wt" role="checkbox" aria-checked={prefs.worktree} title={t('在仓库的隔离副本中工作')} onclick={toggleWorktree}>
            <span class="cb">
              <span class="box" class:off={!prefs.worktree}>
                {#if prefs.worktree}
                  <svg width="6" height="5" viewBox="0 0 5.875 5.375" fill="none" aria-hidden="true">
                    <path d="M.6 2.8 2.3 4.8 5.3.6" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                {/if}
              </span>
            </span>
            <span class="lbl">worktree</span>
          </button>
        {:else if isWorktree}
          <span class="divi" aria-hidden="true"></span>
          <span class="half wt ro" title={t('此工作空间为 git worktree，而非主检出')}>
            <span class="cb">
              <span class="box">
                <svg width="6" height="5" viewBox="0 0 5.875 5.375" fill="none" aria-hidden="true">
                  <path d="M.6 2.8 2.3 4.8 5.3.6" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </span>
            </span>
            <span class="lbl">worktree</span>
          </span>
        {/if}
      </div>
    {/if}
    {#if !armable}<PrChip />{/if}
    {#if popOpen && space}
      <CollabPop anchor={chipEl} agent="claude" sessionId={session.id || ''} {space} {dark} onopen={openOwn} onclose={() => (popOpen = false)} />
    {/if}
  </div>
{/if}

<style>
  /* 令牌只挂在本组件根上——本页 CSS 会被打进宿主 bundle，裸 :root 会漏给别人
     （apk218 暗色错乱就是这么来的）。 */
  .wchips {
    --wc-h: 24px; --wc-pad: 6px; --wc-gap: 6px; --wc-r: 6px;
    /* 官方 effect-contained-default：亮色一圈 1px 内描边 + 极淡投影，暗色【两条全无】 */
    --wc-ring: none;
    --wc-bg: color-mix(in srgb, #fff 7%, var(--bg)); --wc-bg-hi: color-mix(in srgb, #fff 10%, var(--bg));
    display: flex; flex-wrap: wrap; align-items: center;
    gap: var(--wc-gap);
    /* 官方是行 pb-p3(4) + composer 列 gap-g5(6)，这里合成 10px 与输入框卡片的间距；
       左缘与输入框卡片齐平（官方也是齐平，不做视觉内缩） */
    padding: 0 0 4px; margin-bottom: 6px;
    min-width: 0;
    /* 协作芯片照这一排的芯片：高 24、左右 6、圆角 6、字 13，底不透明（同 .chip） */
    --co-chip-h: var(--wc-h); --co-chip-px: var(--wc-pad); --co-chip-r: var(--wc-r); --co-chip-fs: 13px;
    --co-chip-bg: var(--wc-bg); --co-chip-on: var(--wc-bg-hi); --co-chip-fg: var(--serif);
    --co-chip-ring: var(--wc-ring);   /* 亮色下这一排的芯片带一圈内描边，协作芯片同样带上 */
  }
  /* 协作空间里：协作芯片点开的卡挂在这一排上，相对它摆位 */
  .wchips.co { position: relative; }
  :global(html[data-theme="light"]) .wchips {
    --wc-ring: inset 0 0 0 1px rgba(11, 11, 11, .1), 0 1px 2px rgba(11, 11, 11, .04);
    --wc-bg: color-mix(in srgb, #000 5%, var(--bg)); --wc-bg-hi: color-mix(in srgb, #000 7%, var(--bg));
  }

  /* 芯片原语（官方 z_ 常量的等价物）：描边一律靠 box-shadow，不用 border */
  .chip, .half {
    display: flex; align-items: center; gap: var(--wc-gap);
    height: var(--wc-h); padding: 0 var(--wc-pad);
    border: 0; border-radius: var(--wc-r);
    font-size: 13px; line-height: 19px; color: var(--serif);
    min-width: 0; max-width: 100%;
    transition: background-color var(--mo-micro) var(--ea-std), color var(--mo-micro) var(--ea-std);
  }
  /* 底色要【不透明】：聊天态输入栏是悬浮层、正文从下面穿过（.composer-wrap 无实心隔层），
     半透明芯片会让标题字直接叠进芯片文字里。这里把半透明的 --hover 铺在 --bg 上合成出
     同一个视觉色，但整块挡光——与输入卡片 var(--card) 的不透明取向一致。 */
  /* 悬停 / 按下也必须不透明：以前写 background 简写，一悬停就把垫着的那层 --bg 清掉、换成半透明的
     --hover-strong，过渡中途先暗一下、停住后正文还会从芯片里透出来。改成与页底色预混好的实色，
     只过渡 background-color（亮暗两套比例与 --hover / --hover-strong 叠在 --bg 上的观感一致）。 */
  .chip { background-color: var(--wc-bg); box-shadow: var(--wc-ring); }
  .chip:active { background-color: var(--wc-bg-hi); color: var(--text); }
  .half:not(.ro):active { background-color: var(--hover-strong); color: var(--text); }
  @media (hover: hover) {
    .chip:hover { background-color: var(--wc-bg-hi); color: var(--text); }
    .half:not(.ro):hover { background-color: var(--hover-strong); color: var(--text); }
  }

  /* 分体胶囊：底色与描边在外层，两半透明 + 圆角继承（官方 group/split 的搬运） */
  .split {
    display: inline-flex; align-items: center;
    border-radius: var(--wc-r);
    background-color: var(--wc-bg);
    box-shadow: var(--wc-ring);
    min-width: 0; max-width: 100%;
  }
  .split .half { background: transparent; border-radius: inherit; }
  /* worktree 半区：左右 padding 不对称（官方 pl-p4 5 / pr-p5 6）、间距 g2 3；
     官方 Checkbox.Root 自身就是 cursor-default（开关态也是），只读态另外不给 hover */
  .half.wt { gap: 3px; padding: 0 6px 0 5px; cursor: default; }
  .divi {
    width: 1px; height: 10px; flex: none; background: var(--divider);
    transition: opacity var(--mo-micro) var(--ea-std);
  }
  .split:hover .divi, .split:focus-within .divi { opacity: 0; }

  /* 图标 = 已内置的 Anthropicons 字形：U+E072 Folder / U+E078 GitBranch / U+E106 Users（协作芯片）。
     liga 关掉直接吃 PUA 码位；轴位取官方芯片实测的 opsz16 / wght533。 */
  .ic {
    flex: none; width: 16px; height: 16px; font-size: 16px; line-height: 1;
    display: flex; align-items: center; justify-content: center;
    font-family: var(--icons);
    font-feature-settings: "liga" 0;
    font-variation-settings: "opsz" 16, "wght" 533;
  }
  .lbl { max-width: 160px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  /* 勾选框：外槽 16 / 内框 11.2 / 圆角 2.4（官方数值），勾是一笔三点的折线 */
  .cb { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; padding: 2.4px; }
  .box {
    display: flex; align-items: center; justify-content: center;
    width: 100%; height: 100%; border-radius: 2.4px;
    background: var(--text); color: var(--bg);
    transition: background-color var(--mo-micro) var(--ea-std), box-shadow var(--mo-micro) var(--ea-std);
  }
  /* 未勾：透明底 + 1px 内环（官方 inset 0 0 0 1px var(--t5)，t5 = 正文色 25%）；勾上去环填实 */
  .box.off { background: transparent; box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--text) 25%, transparent); }
</style>
