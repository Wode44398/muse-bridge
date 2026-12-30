<!-- Claude 页·舞台：空态落地页（问候 + 用量卡 + 输入框）/ 对话态（转录滚动区 + 悬浮输入栏与其上方各横条 + 会话信息面板）。 -->
<script>
  // Claude 聊天分页（从 App.svelte 抽出，原样保留已实测通过的流式/工具/历史/明暗主题/
  // AskUserQuestion/gen_media/动态工作流/侧边栏等）。顶层启动加载与路由现在归 App.svelte。
  import { fade, fly } from 'svelte/transition';
  import { sendComposer, receiveComposer, softDrop } from '../../../lib/transitions.js';
  import Composer from '../../Composer.svelte';
  import WorkspaceChips from '../../WorkspaceChips.svelte';
  import Thread from '../../Thread.svelte';
  import ClaudeLogo from '../../ClaudeLogo.svelte';
  import RefusalBand from '../RefusalBand.svelte';
  import PermissionCard from '../PermissionCard.svelte';   // 逐次工具审批卡（输入框上方停靠）
  import QueueBar from '../QueueBar.svelte';
  import PeerHoldBand from '../PeerHoldBand.svelte';
  import McpAuthBand from '../McpAuthBand.svelte';
  import LandingTexture from '../LandingTexture.svelte';
  import SessionRail from '../SessionRail.svelte';
  import CodeStatsCard from '../CodeStatsCard.svelte';
  import ClawdPet from '../ClawdPet.svelte';
  import { me, ui, session, settings, prefs } from '../../../lib/state.svelte.js';
  import { switchPageTheme } from '../../../lib/homeTheme.js';
  import { mountDrag } from '../../../lib/capsule.js';
  import { t, tc } from '../../../lib/i18n.js';
  import ArchivedBand from '../ArchivedBand.svelte';
  import LargeSessionBand from '../LargeSessionBand.svelte';
  import NoAccountBand from '../NoAccountBand.svelte';   // 没有能用的账号：引导去登录
  // 新对话入口 + 临时对话（原「快照」）按时间回收（S1-6，2026-10-22）
  import TempChatBand from '../TempChatBand.svelte';
  import { usePage } from '../../../lib/claudePage/context.js';
  import { touchGuard, clearSelectionIn } from '../../../lib/selection.js';
  import { chat } from '../../../lib/chat/store.svelte.js';

  const pc = usePage();
  const { saveCurQuick, onScroll, onWheel, onTouchStart, onTouchEnd, keepCurQuick } = pc;

  // 官方 /code 落地页问候（cc43287c9 nz，What’s up next, {name}?）
  // 只用真名字问候（显示名或登录名）；主机没起名时不写「Admin，…」
  const greetName = $derived(me.kind !== 'none' && (me.name || me.user) ? t('{name}，接下来做什么？', { name: me.name || me.user }) : t('接下来做什么？'));
  // 落地页的退场：发出第一条时问候 / 用量卡照旧飞走淡出（与输入框的形变是一套编排）；
  // 打开一个已有会话时（退场那一刻 session.id 已经换成它）直接让位——否则用量卡和星标会压在刚摆上来的对话上半帧到三分之一秒。
  // 给 1ms 而不是 0：时长 0 的退场 Svelte 不生成关键帧，元素原样可见，一直挂到输入框的形变（约 320ms）走完整块才拿掉
  const quit = (d) => (session.id ? 1 : d);
  // 桌宠头顶「等你回答」被点了：把对话滚到底，等着的那张卡就在最后
  const revealWaiting = () => { const el = pc.scrollEl; if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' }); };
  // 换对话：在 DOM 换内容之前清掉对话里的选区（点侧栏不会取消选区；Thread 按下标复用节点，不清的话选区和墨会跟到新对话的字上）
  $effect.pre(() => { session.id; clearSelectionIn(pc.scrollEl); });
</script>
<div class="stage" class:opening={!!chat.opening}>
{#if ui.view === 'greeting'}
  <!-- 空态 = Claude 桌面端 /code 落地页：左上问候 + 用量卡（claude/CodeStatsCard），输入框沉到底部——
       位置、外边距与聊天态 .composer-wrap/.composer-inner 完全一致（只挪位置、样式不动），
       发出第一条时 crossfade 两端几何相同，输入框原地不跳。 -->
  <main class="hero" data-pet-zone>
    <!-- 官方 Code 空态的字符风背景（LandingTextureLayer 移植）：只在空会话里，离开空态随 .hero 一起卸载 -->
    <!-- 离开 Claude 页（分页休眠、仍挂着）就停帧：它只认窗口失焦，以前切回主页后还要再跑满 180 秒预算、和壁纸抢 GPU。
         用 animate 不用 shown：只停在当前这一帧，回来接着动，不淡出淡入（同 ClawdPet 的判法；侧滑返回中途仍看得见，照动） -->
    <LandingTexture animate={ui.screen === 'claude' || ui.claudeSliding} />
    <div class="hero-scroll">
      <div class="hero-col">
        <div class="greeting">
          <span class="logo-fly" data-pet-avoid use:mountDrag={{ config: () => ({ kind: 'new', model: settings.model, effort: settings.effort }) }} in:fade={{ duration: 420, delay: 80 }} out:fly={{ x: -80, y: -22, duration: quit(320), easing: softDrop }}><ClaudeLogo anim="static" size={24} interactive onpress={switchPageTheme} /></span>
          <h1 data-pet-avoid in:fly={{ y: 22, duration: 480, delay: 130 }} out:fade={{ duration: quit(150) }}>{greetName}</h1>
        </div>
        <div class="hero-stats" data-pet-ground="stats" data-pet-inset="6" in:fly={{ y: 24, duration: 520, delay: 170 }} out:fade={{ duration: quit(120) }}><CodeStatsCard /></div>
      </div>
    </div>
    <div class="hero-foot" data-pet-host>
      <!-- 归属状态栏（目录/分支/worktree）：刻意放在 crossfade 元素【外面】——
           .hero-composer 与 .composer-inner 是同一 key 的形变两端，塞进去会让两端盒子
           内容不等、形变歪掉。故两处都做成输入框的前置兄弟。 -->
      {#if pc.showChips}
        <div class="hero-chips" in:fly={{ y: 30, duration: 540, delay: 190 }} out:fade={{ duration: 120 }}><WorkspaceChips name={pc.dockName} armable={!session.id} /></div>
      {:else if pc.curQuick}
        <!-- 只有文件的那种（orphanBlank）已经在倒计时，也能直接存为工作空间；全新的空白临时对话只说规矩 -->
        <div class="hero-chips" in:fly={{ y: 30, duration: 540, delay: 190 }} out:fade={{ duration: 120 }}><TempChatBand days={pc.curQuickDays} policy={pc.quickPol} canSave={pc.orphanBlank} busy={pc.quickBusy} onSave={saveCurQuick} /></div>
      {/if}
      <div class="hero-band" data-pet-ground="desk" data-pet-pref="3" in:fly={{ y: 30, duration: 540, delay: 190 }} out:fade={{ duration: 120 }}><NoAccountBand /></div>
      <div class="hero-composer" in:fly={{ y: 30, duration: 540, delay: 210 }} out:sendComposer={{ key: 'composer' }}><Composer /></div>
    </div>
  </main>
{:else}
  <!-- 首尾两条渐隐带 = claude.ai /code 转录滚动区原件（app.css .scroll-fade-strip-*）：sticky + 负 margin
       不占位，不改 scrollHeight，onScroll/atBottom 的粘底判定不受影响；尺寸与底带钉位见下方 .scroll 规则。 -->
  <div class="scroll" bind:this={pc.scrollEl} use:touchGuard onscroll={onScroll} onwheel={onWheel} ontouchstart={onTouchStart} ontouchend={onTouchEnd} ontouchcancel={onTouchEnd}>
    <div class="scroll-fade-strip-top" aria-hidden="true"></div>
    <Thread />
    <!-- 跟底余量：贴底时下面变矮先由它垫住、再慢慢收回（高度由 lib/claudePage/follow.js 写），平时高 0 -->
    <div class="follow-slack" aria-hidden="true" bind:this={pc.slackEl}></div>
    <div class="scroll-fade-strip-bottom" aria-hidden="true"></div>
  </div>
  <div class="composer-wrap" data-pet-zone data-pet-host bind:this={pc.composerWrapEl}>
    {#if pc.showChips}
      <!-- foot = 滚到底才显形。直接复用 atBottom（粘底判定）作单一真相：它同时决定「新内容
           要不要跟着滚」，两件事本就是同一个「人在不在底部」。另立紧阈值反而会在正文
           延后加载撑高后卡在离底几十像素、芯片打不开。class: 指令写法编译器认得，样式不会被剪。 -->
      <div class="chips-slot" class:foot={pc.atBottom}><WorkspaceChips name={pc.dockName} /></div>
    {:else if pc.curQuick}
      <div class="chips-slot" class:foot={pc.atBottom}><TempChatBand days={pc.curQuickDays} policy={pc.quickPol} canSave={!!session.id && !pc.curQuickWarn} busy={pc.quickBusy} onSave={saveCurQuick} /></div>
    {/if}
    <!-- 会话记录过大的建议：只是提醒，优先级最低，排在最上面、离输入框最远 -->
    <div class="band-slot" data-pet-ground="desk" data-pet-pref="3"><LargeSessionBand sessionId={session.id} onNew={pc.curQuick ? pc.newQuick : pc.newChat} /></div>
    <!-- 临时对话快到清理的时候（S1-6）：同 aux band 槽位，不受「滚到底才显形」约束 -->
    <!-- 槽常驻、显隐交给组件里的 {#if show}：横条的进出场过渡挂在组件根上，只有它自己的 {#if} 翻转才播 -->
    <div class="band-slot" data-pet-ground="desk" data-pet-pref="3"><TempChatBand mode="warn" show={!!pc.curQuickWarn} days={pc.curQuickDays} canSave busy={pc.quickBusy} onSave={saveCurQuick} onKeep={keepCurQuick} /></div>
    <!-- 安全栅门回退横条（官方 /code 输入框上方 aux band：Switched to X · Why? · Edit prompt and retry）：
         与归属芯片同层、同宽同轴，同样放在 crossfade 元素（.composer-inner）【外面】（理由同上：
         形变两端盒子内容必须相等）。芯片规矩一并适用——底必须不透明 + 上缘渐隐罩（正文从悬浮
         输入栏底下穿过）；但它不受「滚到底才显形」约束：这是一条要人处理的通知，不是装饰。
         高度随内容进 .composer-wrap 的 ResizeObserver 量进 --composer-h，滚动区底衬自动加高。 -->
    <div class="band-slot" data-pet-ground="desk" data-pet-pref="3"><RefusalBand sessionId={session.id} /></div>
    <!-- 逐次工具审批卡（官方 dock 形态）：同槽位规矩，没卡时整槽收起 -->
    <div class="band-slot" data-pet-ground="desk" data-pet-pref="3"><PermissionCard sessionId={session.id} /></div>
    <!-- 排队消息栏（官方 QueuedMessageBar：输入框正上方，与提示条同层）：同样放在 crossfade 元素外面 -->
    <div class="band-slot" data-pet-ground="desk" data-pet-pref="3"><QueueBar /></div>
    <!-- 没有能用的 Claude 账号（成员）：引导去登录自己的，或改用模型中心的模型 -->
    <div class="band-slot" data-pet-ground="desk" data-pet-pref="3"><NoAccountBand /></div>
    <!-- 「此会话已归档」横条（官方同款）：同层、同理放在 crossfade 元素外面 -->
    <div class="band-slot" data-pet-ground="desk" data-pet-pref="3"><ArchivedBand sessionId={session.id} /></div>
    <!-- 其它 Claude 会话（Desktop / 终端）发来、等你确认的消息（session-peers.mjs，设置「暂存等我确认」） -->
    <div class="band-slot" data-pet-ground="desk" data-pet-pref="3"><PeerHoldBand /></div>
    <!-- 这一轮报了 needs-auth 的远程连接器：一键授权（lib/mcpAuth.svelte.js） -->
    <div class="band-slot" data-pet-ground="desk" data-pet-pref="3"><McpAuthBand sessionId={session.id} /></div>
    <div class="composer-inner" bind:this={pc.composerInnerEl} in:receiveComposer={{ key: 'composer' }} out:sendComposer={{ key: 'composer' }}><Composer placeholder={tc('claude', '发消息…')} /></div>
  </div>
  <!-- 会话信息面板（官方 Session rail）：停靠在舞台右侧 / 窄时弹层，开关在右上角工具条第一颗 -->
  <SessionRail name={pc.dockName} path={pc.dockWs} />
{/if}
<!-- 正在打开一个本机没缓存的会话：旧内容已淡掉（见 .opening 样式），稍等一下还没到才出这个标记——快的时候不闪 -->
<!-- 桌宠 Clawd（设置 → Claude 里的开关，默认开）：站在上面标了 data-pet-ground / data-pet-shelf 的地方，避开标了 data-pet-avoid 的 -->
{#if prefs.clawd.on}<ClawdPet atBottom={ui.view === 'greeting' || pc.atBottom} onReveal={revealWaiting} />{/if}
{#if chat.opening}<div class="opening-mark" aria-hidden="true" in:fade={{ duration: 200, delay: 260 }} out:fade={{ duration: 100 }}><ClaudeLogo anim="thinking" size={26} /></div>{/if}
</div>

<style>
  .stage { flex: 1; position: relative; min-height: 0; display: flex; flex-direction: column; }
  /* 打开没缓存的会话时：正文（落地页的问候与用量卡 / 上一个会话的转录）先淡掉，输入框不动；内容一到再淡回来 */
  .hero-scroll, .scroll { transition: opacity 180ms var(--ea-fade); }
  .stage.opening .hero-scroll, .stage.opening .scroll { opacity: 0; transition-duration: 120ms; }
  .opening-mark { position: absolute; left: 0; right: 0; top: 38%; display: flex; justify-content: center; pointer-events: none; z-index: 2; }
  /* 空态（官方 /code 落地页）：上半区可滚（问候 + 用量卡），底部是输入框。
     edge-to-edge 后页面顶到物理屏顶，顶距要再加状态栏高度（--sat）。 */
  .hero { position: absolute; inset: 0; display: flex; flex-direction: column; }
  .hero > .hero-scroll, .hero > .hero-foot { position: relative; z-index: 1; }
  /* 上下沿用 alpha 遮罩渐隐，不用页底色罩：用量卡垫着不透明页底色，屏矮时被滚动区下沿一刀切断，
     看着像一条白块把画面截断（维护者 11-25 手机截图）。遮罩只淡化滚动区自己的内容，背后的字符风照常透出，
     输入区就是浮在背景上。下沿渐隐段 = 底内边距（32px），滚到底时内容恰好落在全不透明段、不被淡掉；
     上沿渐隐段收在状态栏 + 48px 以内（右上那组悬浮按钮底下），静止时问候（顶距 ≥ 60px + 状态栏）碰不到。 */
  .hero-scroll { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; -webkit-overflow-scrolling: touch;
    padding: calc(clamp(60px, 11vh, 112px) + var(--sat)) 16px 32px;
    --hero-fade-top: calc(var(--sat) + 48px); --hero-fade-bottom: 32px;
    -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 var(--hero-fade-top), #000 calc(100% - var(--hero-fade-bottom)), transparent 100%);
    mask-image: linear-gradient(to bottom, transparent 0, #000 var(--hero-fade-top), #000 calc(100% - var(--hero-fade-bottom)), transparent 100%); }
  /* 与输入框卡片同一根轴（760 列、左缘对齐）：问候和卡片贴列左缘，官方同款 */
  .hero-col { max-width: 760px; margin: 0 auto; display: flex; flex-direction: column; align-items: flex-start; gap: 24px; }
  /* 官方问候（cc43287c9 nz）：22px 星芒 + text-title 22/28、常规字重（wght 360）、主文字色 */
  .greeting { display: flex; align-items: center; gap: 8px; }
  .logo-fly { display: inline-flex; flex: none; }
  .greeting h1 { font-family: var(--sans); font-weight: 400; font-size: 22px; line-height: 28px; color: var(--text); margin: 0; }
  .hero-stats { width: 100%; max-width: 480px; background: var(--bg); border-radius: 8px; }   /* 卡片自身是 5% 半透明底：垫一层页面底色，背后的字符风不透上来（观感与原来一样） */
  /* 底部输入区 = 聊天态 .composer-wrap 的几何（6/8/安全区 内边距、760 居中），只是放在文档流里不悬浮 */
  .hero-foot { flex: none; padding: 6px 8px max(10px, var(--sab)); }
  .hero-composer { max-width: 760px; margin: 0 auto; }
  /* 归属状态栏两处的对齐槽：与输入框卡片同宽同轴（.composer-wrap 整层 pointer-events:none，
     故聊天态这一槽要自己把事件收回来，否则芯片点不动）。 */
  .hero-chips { max-width: 760px; margin: 0 auto; }
  /* 空态的提示条：垫页底色（横条只有一层很淡的底），背后的字符风不透上来；没东西可显时不占位 */
  .hero-band { display: flow-root; max-width: 760px; margin: 0 auto; background: var(--bg); border-radius: 10px; }
  .hero-band > :global(*) { margin-bottom: 6px; }
  .hero-band:not(:has(:global(*))) { display: none; }
  /* 聊天态的归属芯片只在【滚到底】时显形：不动布局，只淡入 + 6px 上浮。
     高度恒占着（--composer-h 不变），所以显隐不会改滚动区内边距、不会在底部抖一下。
     transform 常驻（收起态也写 translateY(0) 而非 none）——保证 .chips-slot 始终是层叠
     上下文，::before 那层渐隐罩的绘制顺序不会在过渡中途翻。
     双向过渡：位移走 --ea-std，透明度走 --ea-fade（运动令牌见 app.css）。 */
  .chips-slot {
    position: relative; max-width: 760px; margin: 0 auto;
    opacity: 0; transform: translateY(6px); pointer-events: none;
    transition: opacity var(--mo-quick) var(--ea-fade), transform var(--mo-quick) var(--ea-std);
  }
  .chips-slot.foot { opacity: 1; transform: translateY(0); pointer-events: auto; }
  /* 这一槽自己是个层叠上下文（上面那条 transform），芯片的弹出菜单困在里面：开着菜单时把整槽抬到桌宠那一层（1）之上，不然他会站在菜单前面 */
  .chips-slot:has(:global(.backdrop)) { z-index: 2; }
  /* 协作芯片点开的卡（components/collab/inpage/CollabPop，挂在 .wchips 上）同理 */
  .chips-slot:has(:global(.wchips > .co-pop)) { z-index: 2; }
  /* 芯片是几条窄胶囊，挡不住整行正文——正文从悬浮输入栏下方穿过时，会有残字从芯片旁边
     露出来。补一层向上渐隐到页底色的薄罩把正文先化掉（官方在芯片行与输入框之间也垫了
     一层同作用的 pointer-events:none 元素）。z-index:-1 只退到 .composer-wrap 这个
     层叠上下文的底，仍盖在滚动区之上。 */
  .chips-slot::before {
    content: ''; position: absolute; left: -8px; right: -8px; top: -26px; bottom: -4px;
    /* 渐隐段用绝对长度收在芯片【上方】：到芯片顶边（距罩顶 26px）就已经是纯 --bg，
       芯片那一带整条实心，正文残字不会再从胶囊缝里冒出来。 */
    background: linear-gradient(to bottom, transparent 0, var(--bg) 26px);
    pointer-events: none; z-index: -1;
  }
  /* 回退横条的槽：RefusalBand 没东西可显时自己什么都不渲染 → 槽随之 display:none（不占那 6px
     堆叠间距、::before 罩也不留在输入卡上方）。底必须不透明——横条本身只有 4% 的底色（官方 --t1），
     不垫页底色就会透出从输入栏底下穿过的残字；同芯片再补一层向上渐隐的薄罩，最下 6px 实心，
     正好盖住与归属芯片之间的堆叠间距。z-index:-1 退到 .composer-wrap 这个层叠上下文的底、仍盖着滚动区。 */
  /* 进出场：横条组件的根元素挂 lib/transitions.js 的 bandIn / bandOut，高度、内外边距、透明度逐帧走，
     槽本身不做动画，只跟着内容的高度长缩（ClaudePage 的 ResizeObserver 逐帧把它量进 --composer-h）。
     间距统一 6px：每条横条自带 6px 下外边距（横条之间、最下一条到输入卡都是它），这 6px 由过渡一起长出来，
     不会一帧跳出来。flow-root 把这段外边距收进槽里——槽的不透明底和上面的渐隐罩（bottom:0）因此连
     横条下方这 6px 也一起盖住。归属芯片行到第一条横条的距离由芯片行自己的下外边距给，这里不再另加。
     .qb-menu 之类 position:fixed 的浮层也会吃到这条外边距，但对定位没有影响。 */
  .band-slot { position: relative; display: flow-root; max-width: 760px; margin: 0 auto; pointer-events: auto;
    background: var(--bg); border-radius: 10px; }
  .band-slot > :global(*) { margin-bottom: 6px; }
  .band-slot:not(:has(:global(*))) { display: none; }
  .band-slot::before { content: ''; position: absolute; left: -8px; right: -8px; top: -26px; bottom: 0;
    background: linear-gradient(to bottom, transparent 0, var(--bg) 20px); pointer-events: none; z-index: -1; }

  /* 滚动区吃满整个 stage；底部留出卡片高度（+8px 呼吸），最后一条消息能滚到卡片上方 */
  /* overflow-x 必须显式 hidden：只写 overflow-y:auto 时 CSS 会把另一根轴算成 auto，
     于是任何一处超宽内容（宽表格、长公式、宽卡片）都能把【整条会话】变成可左右拖的画布。
     超宽内容各自在自己身上横滚（见 Thread 里 pre / table 的规则），这里只做兜底闸。 */
  .scroll { flex: 1; overflow-y: auto; overflow-x: hidden; -webkit-overflow-scrolling: touch; padding-bottom: calc(var(--composer-h, 84px) + 8px); }
  /* 对话列的拇指不常显（维护者 12-13）：Claude 页其余滚动条照官方常显，唯独这一条右缘就是和工作区的接缝，
     常显的拇指在那儿立成一道竖线、像把两栏隔开。改回全站那套浮隐：滚动时、鼠标移到滚条上时
     lib/scrollbars.js 挂 data-sb 才显形，停下 1 秒再隐身。槽宽不变（--sb-w 照量），不重排。
     优先级 0,3,1 压过 app.css 里 .claude-slide 的常显色与悬停色（0,2,1）。 */
  .scroll:not([data-sb])::-webkit-scrollbar-thumb { background-color: transparent; }
  /* 官方 /code 转录渐隐尺寸：顶带 32px、底带 48px（桌面原值）。底带要钉在输入卡片上沿——官方是
     scroller 高 100%+On、strip bottom:On；这里等价物是 .scroll 的 padding-bottom（= 卡片高 + 8），而
     Chromium 的 sticky 约束框已经扣掉滚动容器自身的 padding（实测 bottom 写成卡片高会离卡片再高一个
     卡片高，2026-09-11 无头 Edge 量出 244 = 2×122），所以底带 bottom:0 就正好落在卡片上沿；滚到底时
     带子的静态位置也在这条线上，钉住与不钉住无缝衔接。
     手机端官方那两档占屏太宽（32/48 在 6 寸屏上吃掉近一行正文），收到 18/28；断点与 layout.svelte.js 的
     compact(<700) 同源。 */
  /* 顶带桌面端加长并下移（维护者 09-23）：32 → 52px，头上先垫 --sf-lead 12px 实色再开始官方那段梯度，
     渐隐起点等于整体下移 12px、渐隐段本身 40px（原 32）。不用 top 偏移去「挪」——那样带子上方会漏出一条
     正文。实色头正好把标题栏带（WCO 40px 拖拽区）的上半截衬成一块干净底，拖拽区看得出来。 */
  .scroll { --sf-top: 52px; --sf-lead: 12px; --sf-bottom: 48px; --scroll-fade-color: var(--bg); }
  .scroll > .scroll-fade-strip-top { --scroll-fade-size: var(--sf-top);
    background: linear-gradient(to bottom,
      var(--scroll-fade-color) var(--sf-lead),
      color-mix(in srgb, var(--scroll-fade-color) 85%, transparent) calc(var(--sf-lead) + (100% - var(--sf-lead)) * .13),
      color-mix(in srgb, var(--scroll-fade-color) 50%, transparent) calc(var(--sf-lead) + (100% - var(--sf-lead)) * .40),
      color-mix(in srgb, var(--scroll-fade-color) 15%, transparent) calc(var(--sf-lead) + (100% - var(--sf-lead)) * .70),
      transparent); }
  /* 底带钉到【卡片】上沿而不是底衬边缘：底衬 = 整个 wrap 高（含透明的芯片槽），卡片顶到 wrap 底只有
     --composer-card-top，差值用负 bottom 补回去（sticky 负偏移合法）。没量到时两者相等 → bottom:0。 */
  /* 再减 10px：底衬比卡片高出的 8px「呼吸」留白本来落在带子和卡片之间，那一条正文完全没被盖——
     手机上（带子只 28px）就是一道亮缝（维护者 09-11 第三张截图）。带子下沿压到卡片上沿下方 2px，
     被卡片（z-index 更高）盖住，实底与卡片无缝相接。 */
  .scroll > .scroll-fade-strip-bottom { --scroll-fade-size: var(--sf-bottom); bottom: calc(var(--composer-card-top, var(--composer-h, 84px)) - var(--composer-h, 84px) - 10px); }
  @media (max-width: 599px), (max-width: 699px) and (max-device-aspect-ratio: 699/1000) { .scroll { --sf-top: 18px; --sf-lead: 0px; --sf-bottom: 28px; } }
  /* 输入栏卡片：绝对定位悬浮在正文之上，无实心背景/隔层——正文向上滚时从卡片下方穿过 */
  .composer-wrap { position: absolute; left: 0; right: var(--sb-w, 0px); bottom: 0; z-index: 5;
    padding: 6px 8px max(10px, var(--sab)); background: transparent; pointer-events: none; }
  /* 卡片【下方】那段底部留白（手机手势条安全区可达 30–40px）是透明的：正文从卡片底边和屏幕底之间
     透出来（维护者 09-11 截图第二处）。垫一层页底色，再往上盖住卡片下半段（卡片圆角外的缝也一并封住）；
     z-index:-1 退到 .composer-wrap 这个层叠上下文的底，仍在滚动区之上。 */
  .composer-wrap::after { content: ''; position: absolute; left: 0; right: 0; bottom: 0;
    height: calc(max(10px, var(--sab)) + 28px); background: var(--bg); pointer-events: none; z-index: -1; }
  .composer-inner { max-width: 760px; margin: 0 auto; pointer-events: auto; }


</style>
