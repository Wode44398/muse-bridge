<script>
  // 一条会话：标志 + 状态环 ｜ 任务（上）· 当前活动（下）｜ 右侧一栏：进入当前状态至今（规划者是「已回报 / 成员数」，已回报的成员是对勾）。
  // 状态用图形说：环说轮到谁，第二行开头的小图形说在做哪一类事（运行命令 / 编辑 / 读取 / 检索 / 查看媒体 / 规划 / 等待），后面只写对象；
  // 没有对象可写时（规划者写看板、Codex「更新计划」）图形后面写这一类活动的名称，不让第二行只剩一个小图形。
  // 需要用户处理的几种状态在第二行开头带一个中性标签（待批准 / 待回复 / 待接任 / 已完成 / 失败），颜色与环一致；整行不铺彩色底。
  // 规划者那一行就是工作组的头：标题是目标，环按成员数分段。已回报的成员收成单行、减淡，留在调用树上；没有动静的成员同样是单行，右侧空着。
  // 头行自己已读 / 没有动静、第二行又没有可画的时候也收成单行（标志与标题照旧，不留一行空白）；排成几行、第二行画什么都由 shape.js 定。
  // s 是视图里 sess 的一项（lib/collab/viewCore.js）。第二行的文字——对象、题面、结果、「思考中」「等待 2 项回报」——数据层已经给成成品
  //（过了 i18n 与活动的节奏），这里原样显示；规划者空缺的那一行 agent 为空、need.kind 是 vacant。
  import { fly, slide } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import Mark from './Mark.svelte';
  import { agentName } from '../../lib/collab/agents.js';
  import { longPress } from '../../lib/longPress.js';
  import { fadeOverflow } from '../../lib/fadeOverflow.js';
  import { calm } from './calm.js';
  import { lineOf, rowForm, metaKindOf } from './shape.js';
  import { t, tc } from '../../lib/i18n.js';

  // now：算时长用的表（毫秒时间戳）。onopen(s, 这一行的按钮)；onmenu(行的键, { x, y, el, via })：长按 / 右键，el 是这一行的容器。
  // lead：规划者那一行（progress / segs / open / ontoggle 只它用）。quiet：过渡不演（主页不在眼前）。
  // 下面三个是四个分页里用的（components/collab/inpage：侧栏的工作组块、对话里的派出卡、协作芯片的卡），缺省都不开，主页通览不传：
  //   dense     小一号，颜色跟所在分页走（--co-*，见 inpage/pageTokens.css）；头行只要有进度就写进度（shape.js 的 metaKindOf）
  //   selected  这条会话就是所在分页里打开着的那条：底色用那一页的选中色
  //   readonly  只显示、不可点（页内规划者空缺的头行：接任在主页通览的工作组详情里）
  // cut：保尾截断的拆分 { head, tail }（lib/collab/pagesCore.js 的 splitTitles，按同一层的兄弟行算）；给了就把标题画成两段——
  //   开头一段可收缩、超长带省略号，结尾一段不收缩（最多占标题宽的 60%），兄弟行之间不会截成一模一样；不给照旧从尾部截断。
  // loc：这条会话住在组的协作空间外面时它住的工作空间名（页内组块用，inpage/GroupBlock 的 far）：两行的写在第二行开头
  //（「文件夹 名字 ·」再接活动），单行的跟在标题后面。不给 = 照旧。
  // fin：工作组派出去的都已回报（页内头行用，shape.js 的 groupHead().finished）——右侧的「n/n」平时不写，悬停才出。
  // 页内（dense）头行的展开箭头在有悬停的设备上平时也不占位，悬停 / 键盘聚焦时才长出来、把右侧那一栏往左挤（维护者 12-10）；触屏照旧常显。
  // 页内（dense）的标题放不下时右缘渐隐、不用省略号（lib/fadeOverflow.js 挂 data-ov）；标题框停在右侧挡住它的东西（时长 / 进度、展开箭头）前 4px（维护者 12-11）。
  // resume：这个组暂停着时行尾的「继续」{ busy, run }（页内头行用，lib/collab/groupActs.svelte.js 的 groupCtl）；不给就不出。
  // hold：按住出菜单（缺省开）。关掉时只认右键——行外面另有「长按拿起 = 拖去引用」的手势、原地松手由它补回菜单（inpage/GroupBlock 的 dnd）。
  let { s, now = 0, dark = false, onopen = null, onmenu = null, lead = false, progress = '', segs = null, open = true,
        ontoggle = null, quiet = false, pending = false, dense = false, selected = false, readonly = false, cut = null, hold = true, fin = false, loc = '', resume = null } = $props();
  const split = $derived(cut && s && cut.tail && cut.head + cut.tail === s.title ? cut : null);

  const isVacant = $derived(s?.need?.kind === 'vacant');
  // 排成几行：full 两行 / compact 成员的单行（小一号、减淡）/ single 工作组头行的单行（只是没有第二行）
  const form = $derived(rowForm(s, lead));
  const compact = $derived(form === 'compact');
  // 第二行开头的标签：词与颜色（颜色同环）
  const TAGS = {
    permission: [t('待批准'), 'need'], question: [t('待回复'), 'need'], vacant: [t('待接任'), 'need'], pending: [t('待处理'), 'need'],
    done: [t('已完成'), 'done'], err: [t('失败'), 'err'], ask: [tc('collab', '待规划者确认'), 'ask'],
  };
  // 活动的中性名称：有图形、对象却是空的时候写在图形后面（普通字体，颜色同第二行别的文字）
  const ACTS = {
    shell: tc('collab', '运行命令'), edit: tc('collab', '编辑'), read: tc('collab', '读取'), search: tc('collab', '检索'),
    view: tc('collab', '查看媒体'), plan: tc('collab', '规划'), wait: tc('collab', '等待'),
  };
  const executing = $derived(dense && !!s?.group && s.st === 'run');
  const bgPhase = $derived(s?.step?.bgPhase);
  // 后台状态要能在窄侧栏读全，跨工作空间的目录名改与标题同行。
  const locInTitle = $derived(loc && (form !== 'full' || bgPhase));
  const line = $derived.by(() => {
    const l = lineOf(s);
    if (executing && (!l || s.step?.w === 'think')) return { tag: '', k: '', text: t('执行中'), mono: false };
    if (!l) return null;
    const tag = executing ? [t('执行中'), 'run'] : TAGS[l.tag];
    return { tag: tag ? tag[0] : '', tone: tag ? tag[1] : '', k: dense && bgPhase && !s.step.task ? '' : l.k, text: l.named ? ACTS[l.k] || '' : l.text, mono: l.mono, tail: l.tail || '' };
  });
  const halt = $derived(lead && !!s?.halt);
  const lineKey = $derived((halt ? 'halt|' : '') + (line ? `${line.tag || ''}|${line.k || ''}|${line.text}|${line.tail || ''}` : ''));
  // 右侧一栏：只在「换了一种内容」时换场（时长 → 进度 → 对勾）；数字原地更新
  const metaKind = $derived(metaKindOf(s, { lead, progress, page: dense }));
  // 时长前面也带上「交回」的图形：答复已经交回、规划者还没回应，它自己还在跑或在等后台
  const mailed = $derived(!lead && metaKind === 'time' && !!s?.todo);
  function since(t0) {
    const min = Math.floor(Math.max(0, now - t0) / 60000);
    if (min < 1) return tc('collab', '刚刚');
    if (min < 60) return t('{n} 分钟', { n: min });
    return t('{n} 小时', { n: Math.floor(min / 60) });
  }
  const metaText = $derived(metaKind === 'prog' ? progress : metaKind === 'time' ? since(s.t0) : '');
  const stateWord = $derived(!s ? '' : s.st === 'need' ? (isVacant ? t('待接任') : s.need?.kind === 'question' ? t('待回复') : s.need?.kind === 'pending' ? t('待处理') : t('待批准'))
    : s.st === 'done' ? t('已完成') : s.st === 'err' ? t('失败') : s.st === 'seen' ? (lead ? t('已完成') : t('已回报'))
    : s.st === 'paused' ? t('已暂停') : s.st === 'bg' ? (bgPhase || s.step?.w === 'offline' ? s.step.t + (s.step.tail ? ' ' + s.step.tail : '') : s.step?.w === 'reports' ? t('等待回报') : t('后台运行中'))
    : s.st === 'idle' ? t('空闲') : executing ? t('执行中') : t('运行中'));
  // 读屏：答复待处理是附在状态后面的一句（图形不念）
  const spoken = $derived(!s?.todo || lead ? stateWord : s.todo === 'ask' ? t('{state}，答复待规划者确认', { state: stateWord }) : t('{state}，答复待规划者处理', { state: stateWord }));
  const label = $derived(!s ? '' : readonly ? (s.agent ? t('{agent}，{title}，{state}', { agent: agentName(s.agent), title: s.title, state: spoken }) : t('{title}，{state}', { title: s.title, state: stateWord }))
    : isVacant ? t('{title}，待接任。打开工作组详情', { title: s.title })
    : t('{agent}，{title}，{state}。打开该会话', { agent: agentName(s.agent), title: s.title, state: spoken }));
  // Svelte 的过渡是 WAAPI 起的，不归全局那条压 CSS 时长的规则管：不演的时候给 1ms（给 0 不出关键帧）。
  // 不演 = 主页不在眼前，或系统开了「减少动态效果」，或用户关了转场（calm.js）
  const d = (ms) => (quiet || calm() ? 1 : ms);
  let hit = $state();
</script>

{#snippet title()}
  {#if split}
    <!-- 悬停看完整标题；读屏走按钮的 aria-label（本来就是完整标题） -->
    <span class="tt cut" title={s.title}><span class="th" use:fadeOverflow={dense}>{split.head}</span><span class="tl" use:fadeOverflow={dense}>{split.tail}</span></span>
  {:else}
    <span class="tt" use:fadeOverflow={dense}>{s.title}</span>
  {/if}
{/snippet}
{#snippet place()}
  <span class="loc"><svg class="ag" viewBox="0 0 14 14" aria-hidden="true"><path d="M2.2 4.1c0-.6.4-1 1-1h2.4l1.1 1.2h4.1c.6 0 1 .4 1 1v4.6c0 .6-.4 1-1 1H3.2c-.6 0-1-.4-1-1Z" /></svg><span class="ln">{loc}</span></span>
{/snippet}

{#snippet glyph(k)}
  <svg class="ag" viewBox="0 0 14 14" aria-hidden="true">
    {#if k === 'shell'}<path d="M3 4.3 5.9 7 3 9.7M7.5 10h3.5" />
    {:else if k === 'edit'}<path d="M9.3 2.7 11.3 4.7 5.2 10.8 2.7 11.3 3.2 8.8Z" />
    {:else if k === 'read'}<path d="M3.7 2.3h4.2l2.4 2.4v7H3.7ZM5.6 7.2h2.8M5.6 9.3h2.8" />
    {:else if k === 'search'}<circle cx="6.1" cy="6.1" r="3.4" /><path d="M8.7 8.7 11.3 11.3" />
    {:else if k === 'view'}<rect x="2.1" y="3.1" width="9.8" height="7.8" rx="1.9" /><path class="f" d="M6 5.5v3L8.6 7Z" />
    {:else if k === 'plan'}<path d="M4 2.5v9M4 6c0 2.5 6 .9 6 3.5v2" />
    {:else if k === 'wait'}<circle cx="7" cy="7" r="4.7" /><path d="M7 4.4V7l1.9 1.1" />
    {:else if k === 'pause'}<path d="M5 3.7v6.6M9 3.7v6.6" />
    {:else if k === 'offline'}<path d="M1.9 5.7a7.3 7.3 0 0 1 2.7-1.8M6.8 3.4a7.3 7.3 0 0 1 5.3 2.3M4 8a4.3 4.3 0 0 1 2.4-1.2M8.8 7.2A4.3 4.3 0 0 1 10 8M3 2.4l7.8 9" /><circle class="f" cx="7" cy="10.6" r=".85" />
    {:else if k === 'back'}<path d="M11.2 3.2v3.3a2.4 2.4 0 0 1-2.4 2.4H3.4M5.9 6.3 3.3 8.9l2.6 2.6" />
    {:else if k === 'play'}<path class="f" d="M4.9 3.5v7a.5.5 0 0 0 .76.43l5.6-3.5a.5.5 0 0 0 0-.86l-5.6-3.5a.5.5 0 0 0-.76.43Z" />
    {/if}
  </svg>
{/snippet}

{#if s}
  <!-- 长按 / 右键挂在行的容器上（lib/longPress.js：自己吞掉随后的 click）；按钮不用 disabled——禁用的控件不派发指针与右键事件 -->
  <div class="row" class:compact class:single={form === 'single'} class:lead class:fin={lead && fin && metaKind === 'prog'} class:still={calm()} class:pending class:dense class:selected class:ro={readonly} data-st={s.st} data-sid={s.id}
    use:longPress={{ disabled: !onmenu, noHold: !hold, onTrigger: (i) => onmenu?.(s.id, i) }}>
    <button type="button" class="hit" bind:this={hit} aria-label={label} aria-busy={pending ? 'true' : undefined} aria-current={selected ? 'true' : undefined}
      aria-disabled={readonly ? 'true' : undefined} onclick={() => { if (!readonly) onopen?.(s, hit); }}>
      <span class="slot"><Mark agent={s.agent} st={s.st} size={dense ? (lead ? 26 : compact ? 20 : 24) : compact ? 22 : 28} segs={lead ? segs : null} {dark} /></span>
      <span class="tx">
        {#if locInTitle}
          <span class="ttl">{@render title()}{@render place()}</span>
        {:else}
          {@render title()}
        {/if}
        {#if form === 'full'}
          <span class="stp" transition:slide={{ duration: d(300), easing: cubicOut }}>
            {#key lineKey}
              <span class="stp-in" class:stalled={bgPhase === 'stalled'} in:fly={{ y: 7, duration: d(240), delay: d(70), easing: cubicOut }} out:fly={{ y: -6, duration: d(130) }}>
                {#if loc && !locInTitle}{@render place()}<span class="sep" aria-hidden="true">·</span>{/if}
                {#if halt}{@render glyph('pause')}<span class="tag">{t('已暂停')}</span>{#if line}<span class="sep" aria-hidden="true">·</span>{/if}{/if}
                {#if line}
                  {#if line.tag}<span class="tag" data-tone={line.tone}>{line.tag}</span>{/if}
                  {#if line.k}{@render glyph(line.k)}{/if}
                  <span class="obj" class:mono={line.mono}>{line.text}</span>{#if line.tail}<span class="tail">{line.tail}</span>{/if}
                {/if}
              </span>
            {/key}
          </span>
        {/if}
      </span>
      <span class="meta">
        {#key metaKind}
          <span class="meta-in" in:fly={{ y: 5, duration: d(220), delay: d(60), easing: cubicOut }} out:fly={{ y: -4, duration: d(120) }}>
            {#if metaKind === 'check'}<svg class="ck" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 7.5 5.8 10.2 11 4.2" /></svg>{:else if metaKind === 'pause' || metaKind === 'back'}{@render glyph(metaKind)}{:else}{#if mailed}{@render glyph('back')}{/if}{metaText}{/if}
          </span>
        {/key}
      </span>
    </button>
    {#if lead && ontoggle}
      <button type="button" class="tg" data-lp-ignore aria-label={open ? t('收起该工作组') : t('展开该工作组')} aria-expanded={open} onclick={ontoggle}>
        <svg class="chev" class:shut={!open} viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg>
      </button>
    {/if}
    <!-- 暂停着的组：行尾常显一枚「继续」。暂停不放在这里——它会占掉展开箭头的位置，误点就停下整组；在会话菜单、芯片的卡与详情里 -->
    {#if lead && resume}
      <button type="button" class="tg go" data-lp-ignore title={t('继续全组')} aria-label={t('继续全组')} aria-busy={resume.busy ? 'true' : undefined} disabled={resume.busy} onclick={resume.run}>{@render glyph('play')}</button>
    {/if}
  </div>
{/if}

<style>
  .row { position: relative; display: flex; align-items: stretch; min-width: 0; }
  /* 待用户处理的行：垫一层中性的底（不带颜色），和别的行拉开一档；颜色只留在环和标签上 */
  .row::before { content: ''; position: absolute; inset: 2px; border-radius: 14px; background: var(--plate); opacity: 0; transition: opacity .36s linear; pointer-events: none; }
  .row[data-st='need']::before { opacity: 1; }

  /* 颜色都写成带回落的：四个分页里由所在分页给 --co-*（inpage/pageTokens.css）；主页不定义它们，照墨色令牌走 */
  .hit { position: relative; flex: 1; min-width: 0; display: flex; align-items: center; gap: 11px; min-height: 50px; padding: 6px 12px 6px 10px;
         border: 0; border-radius: 16px; background: none; color: var(--co-fg, var(--i-label)); font: inherit; text-align: left; cursor: pointer;
         -webkit-tap-highlight-color: transparent; touch-action: manipulation;
         transition: min-height var(--row-h-dur, .34s) cubic-bezier(.2, .9, .25, 1), transform .5s cubic-bezier(.3, 1.4, .45, 1), opacity .2s linear; }
  .hit:active { transform: scale(.985); transition-duration: var(--row-h-dur, .34s), .09s, .2s; }
  /* 长按蓄力（按住约 0.1 秒后行的容器上挂 lp-arming）：再往回收一点，松手或弹出菜单时放开 */
  .row:global(.lp-arming) .hit { transform: scale(.965); transition-duration: var(--row-h-dur, .34s), .26s, .2s; }
  /* 不演动效时（calm.js）：行高与标志的大小直接到位，不带着下面的行慢慢挪；按下的回弹这类原地的反馈照旧 */
  .row.still { --row-h-dur: 0s; }
  .row.still :global(.mk) { transition: none; }
  @media (hover: hover) and (pointer: fine) {
    .hit:hover { background: var(--co-hover, var(--i-fill4)); }
  }
  /* 正在打开（点了行、那一家的数据层分块还在取）：保持按下的底色，直到转场起步 */
  .row.pending .hit { background: var(--co-hover, var(--i-fill4)); }
  .hit:focus-visible { outline: 2px solid var(--co-fg2, var(--i-label2)); outline-offset: -2px; }
  .lead .hit { padding-right: 2px; }
  .compact .hit { min-height: 34px; }
  /* 工作组头行的单行：标志仍是 28，行高收到刚好包住它；标题在这一行里垂直居中（.hit 本来就是居中对齐） */
  .single .hit { min-height: 40px; }

  .slot { position: relative; flex: none; width: 28px; height: 28px; display: grid; place-items: center; }
  .tx { position: relative; flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .tt { font-size: 14.5px; line-height: 20px; font-weight: 500; letter-spacing: -.1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
        transition: color .3s linear; }
  /* 保尾截断：两段同一行，开头收缩带省略号，结尾不收缩（最多占 60%，再长自己也带省略号）；空白照原样保留，不在两段的接缝处被吞掉 */
  .tt.cut { display: flex; min-width: 0; }
  .tt.cut > span { white-space: pre; overflow: hidden; text-overflow: ellipsis; }
  .th { flex: 0 1 auto; min-width: 0; }
  .tl { flex: 0 0 auto; max-width: 60%; }
  .lead .tt { font-size: 15px; font-weight: 600; letter-spacing: -.15px; }
  .compact .tt { color: var(--co-fg2, var(--i-label2)); font-weight: 400; font-size: 13.5px; }

  /* 第二行：［标签］［活动图形］对象。标签与图形都不占字重，对象是这一行的主角 */
  .stp { position: relative; display: block; height: 18px; overflow: hidden; }
  .stp-in { position: absolute; inset: 0; display: flex; align-items: center; gap: 5px; min-width: 0; font-size: 12.5px; line-height: 18px; color: var(--co-fg2, var(--i-label2)); white-space: nowrap; }
  .tag { flex: none; font-weight: 500; letter-spacing: .01em; }
  .tag[data-tone='need'] { color: var(--c-need-ink); }
  .tag[data-tone='done'] { color: var(--c-done-ink); }
  .tag[data-tone='err'] { color: var(--c-err-ink); }
  /* 待规划者确认：不等用户，不用琥珀色，靠字重与主文字色拉开 */
  .tag[data-tone='ask'] { color: var(--co-fg, var(--i-label)); font-weight: 650; }
  .ag { flex: none; width: 13px; height: 13px; fill: none; stroke: currentColor; stroke-width: 1.25; stroke-linecap: round; stroke-linejoin: round; opacity: .82; }
  .ag .f { fill: currentColor; stroke: none; }
  .obj { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .tail { flex: none; }
  .obj.mono { font-family: var(--co-mono, var(--cv-mono)); font-size: 11.75px; letter-spacing: 0; font-feature-settings: "calt" 0; }
  .row[data-st='need'] .obj { color: var(--co-fg, var(--i-label)); opacity: .86; }

  .meta { position: relative; flex: none; display: grid; justify-items: end; align-items: center; min-width: 34px;
          font-size: 12px; line-height: 16px; color: var(--co-fg3, var(--i-label3)); font-variant-numeric: tabular-nums; }
  .meta-in { grid-area: 1 / 1; white-space: nowrap; display: flex; align-items: center; justify-content: flex-end; gap: 4px; }
  /* 交回了还没人理的答复：比旁边的时长重一档 */
  .meta-in .ag { color: var(--co-fg2, var(--i-label2)); opacity: 1; }
  .ck { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }

  .tg { position: relative; flex: none; width: 32px; border: 0; padding: 0; background: none; color: var(--co-fg3, var(--i-label3)); cursor: pointer; display: grid; place-items: center;
        border-radius: 12px; -webkit-tap-highlight-color: transparent; }
  .tg:focus-visible { outline: 2px solid var(--co-fg2, var(--i-label2)); outline-offset: -4px; }
  @media (hover: hover) and (pointer: fine) { .tg:hover { color: var(--co-fg2, var(--i-label2)); background: var(--co-hover, var(--i-fill4)); } }
  .chev { width: 12px; height: 12px; transition: transform .3s cubic-bezier(.3, 1.3, .5, 1); }
  .chev.shut { transform: rotate(-90deg); }

  /* —— 页内（dense）：四个分页的侧栏、对话里的派出卡、协作芯片的卡。画法同上，小一号；尺寸都收在这一段，主页通览不带这个类 —— */
  .row.dense { border-radius: var(--co-row-r, 10px); }
  .row.dense::before { inset: 1px 0; border-radius: inherit; }
  /* 所在分页里打开着的那一条：垫的是那一页自己的选中色（待处理的行同时被选中时也用它） */
  .row.selected::before { opacity: 1; background: var(--co-sel, var(--plate)); }
  .dense .hit { gap: 9px; min-height: 42px; padding: 4px 8px 4px 6px; border-radius: inherit; }
  .dense.lead .hit { min-height: 44px; padding-right: 2px; }
  .dense.compact .hit { min-height: 30px; }
  .dense.single .hit { min-height: 34px; }
  .dense .slot { width: 26px; height: 26px; }
  .dense .tt, .dense.lead .tt, .dense.compact .tt { font-size: var(--co-row-fs, 13.5px); line-height: 18px; letter-spacing: 0; }
  .dense .stp { height: 16px; }
  .dense .stp-in { gap: 4px; font-size: 11.75px; line-height: 16px; color: var(--co-fg3, var(--i-label2)); }
  .dense .tag { letter-spacing: 0; }
  .row .stp-in.stalled { color: var(--c-need-ink); font-weight: 500; }
  .dense .ag { width: 12.5px; height: 12.5px; opacity: .85; }
  .dense .obj.mono { font-size: 11px; }
  .row.dense[data-st='need'] .obj { color: var(--co-fg2, var(--i-label)); opacity: 1; }
  /* 右侧一栏贴着自己的字走（不再垫 30 宽的空白），离标题 4px（flex 间距 9 减 5）。右缘照旧对齐，只是标题不再停在一截空白前 */
  .dense .meta { min-width: 0; margin-left: -5px; font-size: 11.5px; }
  /* 展开箭头：宽与右边距由所在分页给，好让箭头中心落在那一页行尾图标的同一列上（Claude：⋮ 28 宽、离行尾 2 → 中心离行尾 16） */
  .dense .tg { width: var(--co-tail-w, 26px); margin-right: var(--co-tail-mr, 0px); border-radius: 8px; }
  /* 渐隐：页内标题放不下时右缘 24px 渐隐到透明（替代省略号）；保尾截断的开头一段后面紧跟着结尾，渐隐短一点 */
  .dense .tt:global([data-ov]), .dense .tt.cut > span:global([data-ov]) { text-overflow: clip;
    mask-image: linear-gradient(to right, #000 calc(100% - 24px), transparent);
    -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 24px), transparent); }
  .dense .tt.cut > .th:global([data-ov]) {
    mask-image: linear-gradient(to right, #000 calc(100% - 14px), transparent);
    -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 14px), transparent); }
  /* 住在组的协作空间外面的成员：它住的工作空间（文件夹图形 + 名字），不抢标题的字重 */
  .ttl { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .ttl .tt { flex: 0 1 auto; min-width: 0; }
  .loc { flex: 0 1 auto; max-width: 52%; min-width: 0; display: inline-flex; align-items: center; gap: 3px; color: var(--co-fg2, var(--i-label2)); font-size: 11.5px; line-height: 16px; white-space: nowrap; }
  .ttl .loc { flex: none; color: var(--co-fg3, var(--i-label3)); }
  .loc .ln { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .loc .ag { width: 11.5px; height: 11.5px; }
  .sep { flex: none; opacity: .6; }
  /* 页内头行的右侧让位（维护者 12-10）：派出去的都已回报时「n/n」平时不写；有悬停的设备上展开箭头平时不占位。
     悬停 / 键盘聚焦这一行时两样从零宽长出来，标题往左让。触屏没有悬停：箭头照旧常显（收起 / 展开只能靠它），「n/n」不出 */
  .dense.lead .meta { transition: max-width .2s cubic-bezier(.3, .9, .3, 1), opacity .15s linear; max-width: 48px; }
  .dense.lead.fin .meta { max-width: 0; opacity: 0; overflow: hidden; }
  /* 触屏：派出去的都已回报时右侧那一栏是零宽，挡住标题的是展开箭头——标题框伸进箭头按钮左边的空白，停在箭头墨迹前 4px
    （标题框右缘 = 右侧栏左缘 − 9 − margin-left，右侧栏左缘 = 箭头按钮左缘 − 2；箭头展开时墨迹离按钮中心 3px，
     要框缘落在 按钮左缘 + 半宽 − 3 − 4 → margin-left = −(4 + 半宽)） */
  /* 继续：行尾常显，不随悬停收起 */
  .tg.go { color: var(--co-fg2, var(--i-label2)); }
  .tg.go .ag { opacity: 1; }
  .tg.go:disabled { opacity: .45; cursor: default; }
  @media (hover: none) {
    .dense.lead.fin:has(.tg) .meta { margin-left: calc(-4px - var(--co-tail-w, 26px) / 2); }
  }
  @media (hover: hover) {
    .dense.lead .tg { width: 0; margin-right: 0; opacity: 0; overflow: hidden; pointer-events: none;
                      transition: width .2s cubic-bezier(.3, .9, .3, 1), margin-right .2s cubic-bezier(.3, .9, .3, 1), opacity .15s linear; }
    .dense.lead:has(.tg) .hit { padding-right: 8px; transition: padding-right .2s cubic-bezier(.3, .9, .3, 1), transform .5s cubic-bezier(.3, 1.4, .45, 1); }
    .dense.lead:hover .tg, .dense.lead:has(:focus-visible) .tg { width: var(--co-tail-w, 26px); margin-right: var(--co-tail-mr, 0px); opacity: 1; pointer-events: auto; }
    .dense.lead:has(.tg):hover .hit, .dense.lead:has(.tg):has(:focus-visible) .hit { padding-right: 2px; }
    .dense.lead.fin:hover .meta, .dense.lead.fin:has(:focus-visible) .meta { max-width: 48px; opacity: 1; }
  }
  @media (hover: hover) {
    .dense.lead .tg.go { width: var(--co-tail-w, 26px); margin-right: var(--co-tail-mr, 0px); opacity: 1; pointer-events: auto; }
    .dense.lead .tg.go:disabled { opacity: .45; }
    .dense.lead:has(.go) .tg:not(.go) { margin-right: 0; }
    .dense.lead:has(.tg.go) .hit { padding-right: 2px; }
  }
  .row.still .meta, .row.still .tg, .row.still .hit { transition: none; }
  /* 只显示、不可点的行（页内规划者空缺的头行）：没有悬停底、不缩、指针不变 */
  .row.ro .hit { cursor: default; }
  .row.ro .hit:active { transform: none; }
  @media (hover: hover) and (pointer: fine) { .row.ro .hit:hover { background: none; } }
</style>
