<script>
  // 单轮消息视图（11-18 翻新）：用户气泡；助手消息按块顺序切成「步骤段」与「正文段」——
  // 连续的思考 / 工具调用并成一段步骤（StepGroup：两步以上折成一行汇总，点开看明细），正文照常排版；其后是审批卡、提问卡、交付物与错误重试。
  // 回答中间还可能夹着：中途插话（用户在它干活时又发的一条）、媒体进度卡（生成图片 / 视频时读秒，生成完原地换成成品）。
  // 会话之间的往来（全 agent 协作第二批）用四页共用的往来卡（components/collab/inpage/RelayCard.svelte）：
  //   转来的消息 / 回报 / 回执 → 转来卡、回报卡（正文走这一页的 Markdown）；这条消息里开成了的「另开 … 会话」合成一张派出卡，
  //   放在那一段步骤之后（没开成的仍是步骤行）；以转来卡开头的一轮，结果交回去了的在回答之后出一行「已回报」。
  //   拉取请求的检查结果不是往来，照原来那一行。
  import { renderMarkdown, renderStreamingMarkdown, streamBlocks } from '../../lib/md.js';
  import { onMdClick } from '../../lib/linkNav.js';
  import { agyArtifactUrl, openPreview } from '../../lib/preview.svelte.js';
  import { attDragSrc } from '../../lib/dragOut.js';
  import { attLook } from '../../lib/agy/attach-look.js';
  import { agyPoolResetAt as poolResetAt } from '../../lib/agy/pool-logic.js';
  import { openQuoted } from '../../lib/sessionRef.svelte.js';
  import { isVoiceAtt } from '../../lib/agy/voice-peaks.js';
  import { relativeToWorkspace } from '../../lib/agy/workspace-logic.js';
  import { resolveAgyLocalLink, isStartSessionTool, spawnPlan, pullSpawns, relayCardsOf, relayTurnsOf, isRelayUser } from '../../lib/agy/logic.js';
  import { agy, locateAgyFileInWorkspace, openAgySession, sendAgyMessage } from '../../lib/agy/store.svelte.js';
  import { openAgyAgentsPanel } from '../../lib/dock.svelte.js';
  import { agySubagents, isMultiAgentTool, isSwarmTool, matchSendMessageToSubagent } from '../../lib/agy/subagents.svelte.js';
  import { agySwarm } from '../../lib/agy/swarm.svelte.js';
  import { t, tr } from '../../lib/i18n.js';
  import { untrack } from 'svelte';
  import { claudeFade } from '../../lib/claudeFade.js';
  import { emphDecel, standard } from '../../lib/agy/motion.js';
  import StepGroup from './StepGroup.svelte';
  import { slide } from 'svelte/transition';
  import { layout } from '../../lib/layout.svelte.js';
  import WidgetFrame from '../claude/WidgetFrame.svelte';
  import { widgetSegOf } from '../../lib/agy/widget.js';
  import { mediaSegOf, inlineMediaPaths, pathKey } from '../../lib/agy/media.js';
  import { relayedMessage, RELAY_NOTE } from '../../lib/agy/relay.js';
  import { relayHeadParts } from '../../lib/collabRelayText.js';
  import { stripBootNote } from '../../lib/collab/envelope.js';
  import { agyIsDark } from '../../lib/agy/theme-toggle.js';
  import { familyLinks } from '../../lib/collabFamily.svelte.js';
  import { outItem, reportsForTurns, sentItem } from '../../lib/collab/relayCore.js';
  import { useCalls, callsOf } from '../../lib/collab/calls.svelte.js';
  import RelayCard from '../collab/inpage/RelayCard.svelte';
  import AgyMediaCard from './AgyMediaCard.svelte';
  import AgySubagentCard from './AgySubagentCard.svelte';
  import AgySwarmCard from './AgySwarmCard.svelte';
  import PermissionCard from './PermissionCard.svelte';
  import QuestionCard from './QuestionCard.svelte';
  import AgyTurnFoot from './AgyTurnFoot.svelte';
  import AgyAttachment from './AgyAttachment.svelte';
  import AgyVoiceBubble from './AgyVoiceBubble.svelte';

  const {
    msg,
    sessionId = '',
    sessionCwd = '',
    isLast = false,
    reconnecting = false,
    onRetry = null,
  } = $props();

  // 吐字（11-19）：复用 Claude 页的「先排版后显形」引擎（lib/claudeFade.js：抖动缓冲匀速播放、表格整行到齐），
  // 换成 Google 系的显形质感——每个字由虚到实「凝」出来：0.62s 内透明度走 emphasized decelerate（先快后缓），
  // 虚化从 5px 按 standard 曲线收干净；写头因此是一小段柔焦的光晕，而不是一刀切的边。
  const AGY_FX = { dur: 620, ease: emphDecel, blur: 5, blurEase: (p) => 1 - standard(p) };

  // 刚发出的这条（本地 id = 'u-<时间戳>'）：气泡从输入框方向升上来；打开历史 / 重连补发的不演
  const freshUser = untrack(() => msg.role === 'user' && /^u-\d+$/.test(String(msg.id || '')) && Date.now() - Number(String(msg.id).slice(2)) < 2500);
  const live = $derived(msg.status === 'streaming');
  // bridge 自动转进来的消息（子会话汇报、会话间消息、回执、CI 事件）：不是用户本人打的，不画成用户气泡。
  // 历史里的（一条用户消息）与在跑时插进来的（steer 块带 relay）走同一个画法：往来卡（转来 / 回报，默认展开）；
  // 拉取请求的检查结果照原来的一行。挂上无头转来轮时，用户那句可能被截断：总线 agy.run 给过的来源（msg.relaySource）优先
  const relayed = $derived(msg.role === 'user' ? relayedMessage(msg.text, msg.relaySource || null) : null);
  const relayCards = $derived(relayed && relayed.kind !== 'ci' ? relayCardsOf(msg.text, msg.relaySource || null).items : []);
  // 用户气泡里显示（也就是能选中复制）的字：主页「＋新目标」开的规划者会话，第一条末尾服务端补的那句给模型的话不照登；
  // 发给服务端、重新生成用的仍是原文 msg.text
  const userText = $derived(msg.role === 'user' ? stripBootNote(msg.text || '') : '');
  // 往来卡上点了本页这一家的会话：走原来的打开函数；别家的由卡自己跳去那一家的分页
  const openOwnSession = (id) => openAgySession(id);
  const dark = $derived(agyIsDark());
  // 拉取请求的检查结果那一行（不是往来）：抬头照原来——relayHeadParts 认出 ci 给「bridge 转来：拉取请求的检查结果」；
  // 认不出时的回退同原来（这一行只剩 ci 会走到，回退在这里只是兜底）
  const relayFallback = () => t('Bridge 转发的消息');

  let copied = $state(false);
  let copyTimer = null;
  const pendingPermissions = $derived(
    Array.isArray(msg.permissions) ? msg.permissions.filter((p) => p.status === 'pending') : []
  );

  // 连续的 thinking / tool 块并成一个步骤段，text 块与多代理卡片单独内联成段（不重复叠一层单行工具步骤）
  const segmentsBase = $derived.by(() => {
    const out = [];
    const blocks = Array.isArray(msg.blocks) ? msg.blocks : [];
    const tools = blocks.filter((b) => b.type === 'tool').map((b) => b.tool);
    const swarmTools = tools.filter(isSwarmTool);
    const subTree = agySubagents.sessionId === sessionId ? agySubagents.tree : null;
    const hasSessionSwarm = Boolean(agySwarm.sessionId === sessionId && agySwarm.data?.hasSwarm);
    const shownAgentIds = new Set();
    let emittedSwarmCard = false;
    blocks.forEach((blk, bi) => {
      if (blk.type === 'text') {
        out.push({ kind: 'text', key: 't' + bi, bi, blk });
        return;
      }
      if (blk.type === 'steer') {
        const relay = blk.relay || String(blk.text || '').startsWith(RELAY_NOTE) ? relayedMessage(blk.text, blk.source) : null;
        const cards = relay && relay.kind !== 'ci' ? relayCardsOf(blk.text, blk.source || null).items : [];
        out.push({ kind: 'steer', key: 'u' + (blk.id || bi), blk, relay, cards });
        return;
      }
      if (blk.type !== 'thinking' && blk.type !== 'tool') return;
      // Native Swarm 创建/加人操作：整条消息聚合为一张 AgySwarmCard，避免拉多名成员时连续刷出多张占位卡
      if (blk.type === 'tool' && String(blk.tool?.name || '').toLowerCase() === 'swarm') {
        const act = String(blk.tool?.args?.action || '').toLowerCase();
        if (act === 'add' || act === 'title') {
          if (!emittedSwarmCard) {
            emittedSwarmCard = true;
            out.push({ kind: 'swarm', key: 'sw-' + bi, swarmTools });
          }
          return;
        }
      }
      // 多代理 / 子代理派出（排除已用媒体卡的生图子代理）：直接以行内卡片嵌入对话流，不再在上方重复画单行步骤
      if (blk.type === 'tool' && isMultiAgentTool(blk.tool)) {
        out.push({ kind: 'subagent', key: 'ag' + bi, tool: blk.tool, msgTools: tools });
        return;
      }
      const last = out[out.length - 1];
      if (last && last.kind === 'steps') last.items.push({ bi, blk });
      else out.push({ kind: 'steps', key: 's' + bi, items: [{ bi, blk }] });
      // bridge 工具中枢的内嵌图表（visualize_show_widget）：步骤里留一行，图表本身紧跟着画进对话
      const w = blk.type === 'tool' ? widgetSegOf(blk.tool) : null;
      if (w) out.push({ kind: 'widget', key: 'w' + bi, seg: w });
      // 生成媒体的工具调用：步骤里留一行，进度卡 / 成品紧跟着摆进对话
      const m = blk.type === 'tool' ? mediaSegOf(blk.tool, { tools, live: msg.status === 'streaming' }) : null;
      if (m) out.push({ kind: 'media', key: 'm' + bi, seg: m });
      // 后续轮次操作消息板或 Swarm 状态时，原地附一张聚合 Swarm 状态卡（同条消息只出一次）
      if (blk.type === 'tool' && !emittedSwarmCard && hasSessionSwarm && isSwarmTool(blk.tool)) {
        emittedSwarmCard = true;
        out.push({ kind: 'swarm', key: 'sw-live-' + bi, swarmTools });
      }
      // 后续轮次里通过 send_message 续联已知子代理团队时，就地附一张团队状态卡（同条消息内按代理去重）
      const targetSub = blk.type === 'tool' ? matchSendMessageToSubagent(blk.tool, subTree) : null;
      if (targetSub && targetSub.id && !shownAgentIds.has(targetSub.id)) {
        shownAgentIds.add(targetSub.id);
        out.push({ kind: 'subagent', key: 'ag-msg-' + bi, tool: blk.tool, msgTools: tools });
      }
    });
    return out;
  });

  const msgIndex = $derived(msg.role !== 'user' && sessionId ? agy.messages.indexOf(msg) : -1);
  // 开成了的「另开 … 会话」：不进步骤行，这条消息里的合成一张派出卡，挂在第一个所在的那一段步骤之后（lib/agy/logic.js 的 pullSpawns）。
  // 认目标照整条会话的先后逐个来（spawnPlan 维护已认走的会话）；这条消息里没有 start_session 时什么都不算
  const spawnTargets = $derived.by(() => {
    if (msgIndex < 0) return null;
    const blocks = Array.isArray(msg.blocks) ? msg.blocks : [];
    if (!blocks.some((b) => b.type === 'tool' && isStartSessionTool(msg.toolsById?.[b.toolCallId] || b.tool))) return null;
    return spawnPlan(agy.messages, { sid: sessionId, links: familyLinks('agy'), upTo: msgIndex });
  });
  const pulled = $derived(spawnTargets ? pullSpawns(segmentsBase, (blk) => spawnTargets.get(msgIndex + ':' + String(blk.toolCallId || '')) || null) : { segments: segmentsBase, rows: [] });
  // 派出卡的行：本页这一家的会话带上这一页知道的状态（在跑 / 待处理），数据层没连上时也不比原来差
  const outCard = $derived(pulled.rows.length ? outItem(pulled.rows.map((r) => ({
    ...r,
    ...(r.agent === 'agy' ? { hint: { busy: agy.activeSessionIds.includes(r.sessionId), pending: !!agy.pendingSessions[r.sessionId] } } : {}),
  }))) : null);
  const segments = $derived(pulled.segments.flatMap((s) => (s.kind !== 'out' ? [s] : outCard ? [{ ...s, item: outCard }] : [])));

  // —— 成员这一侧：以转来卡开头的一轮，结果交回去了的在回答之后出一行「已回报」（调用台账对位，lib/collab/relayCore.js）——
  const answersRelay = $derived(msgIndex > 0 && isRelayUser(agy.messages[msgIndex - 1]));
  $effect(() => {
    if (!answersRelay || !sessionId) return;
    return useCalls('agy', sessionId);
  });
  const sentRows = $derived.by(() => {
    if (!answersRelay) return [];
    const calls = callsOf('agy', sessionId);
    if (!calls.length) return [];
    const { turns, at } = relayTurnsOf(agy.messages);
    return reportsForTurns(turns, calls).map((r, k) => (at[k] === msgIndex ? sentItem(r) : null)).filter(Boolean);
  });
  // 等的是别的后台子代理（不是生图，没有进度卡）时，在回答末尾留一行「还在等」
  const waitingAgents = $derived(
    msg.background && !(msg.background.agents || []).some((a) => a.kind === 'image') ? (msg.background.agents || []).length : 0
  );

  // 图表里的 sendPrompt：当作用户消息发给 Antigravity；在跑或正在切会话时发不了（卡下提示「未发送」）。
  // sendAgyMessage 会清空输入框——用户正在写的草稿先存下、发出后原样放回。
  function sendWidgetPrompt(text) {
    if (agy.busy || agy.loadingSession) return false;
    const keepText = agy.draftText;
    const keepAtts = agy.draftAtts;
    const pending = sendAgyMessage(text, []);
    agy.draftText = keepText;
    agy.draftAtts = keepAtts;
    return pending.then(() => true, () => false);
  }

  // 点开一个文件（交付物卡、正文里的文件链接）：和 Claude 页一样进右侧工作区——文件页落到它所在的目录、
  // 面板里直接打开预览；不在会话目录里的（上传目录等）以它的父目录为根挂载。定位不了才回落全屏查看器。
  function openInWorkspace(filePath, name = '') {
    if (!filePath) return false;
    if (locateAgyFileInWorkspace(filePath, { openFile: true })) return true;
    openPreview({
      origin: 'agy',
      id: sessionId,
      path: filePath,
      name: name || filePath.split(/[\\/]/).pop() || t('文件'),
    });
    return true;
  }

  function handleInternalLink(rawHref) {
    if (/^https?:\/\//i.test(rawHref)) {
      try {
        const u = new URL(rawHref);
        const p = u.searchParams.get('path');
        if (p) return openInWorkspace(p, u.searchParams.get('name') || '');
      } catch {}
    }
    const resolved = resolveAgyLocalLink(rawHref, sessionCwd);
    if (!resolved) return false;
    return openInWorkspace(resolved);
  }

  // 用户自己发的附件：引用的对话跳原会话（别家的对话去那一家的分页打开）；会话目录里的文件 / 文件夹在工作区里定位；上传来的图片、视频、文件用查看器看。
  function openUserAtt(att) {
    if (att.kind === 'chat' && att.quoteId) { openQuoted(att, 'agy', openAgySession); return; }
    if (att.kind === 'folder') { if (att.path) locateAgyFileInWorkspace(att.path); return; }
    if (att.path && sessionCwd && relativeToWorkspace(att.path, sessionCwd) !== null) {
      openInWorkspace(att.path, att.name);
      return;
    }
    const look = attLook(att);
    if (att.url && !att.path) {
      openPreview({
        origin: 'url',
        url: att.url,
        name: att.name || 'image.png',
        kind: look.media || att.kind || 'image',
      });
    } else if (att.path) {
      openPreview({
        origin: 'agy',
        id: sessionId,
        path: att.path,
        name: att.name || att.path.split(/[\\/]/).pop(),
      });
    }
  }

  function openDeliverable(att) {
    if (att?.path) openInWorkspace(att.path, att.name);
  }

  // 附件分排：能出预览图的（图片 / 视频）在上，其余文件卡在下；原生语音单独按气泡样式展示
  const splitRows = (list) => {
    const all = Array.isArray(list) ? list : [];
    const nonVoice = all.filter((a) => !isVoiceAtt(a));
    return [nonVoice.filter((a) => attLook(a).media), nonVoice.filter((a) => !attLook(a).media)];
  };
  const voiceAttsOf = (list) => (Array.isArray(list) ? list.filter((a) => isVoiceAtt(a)) : []);
  // 进度卡上已经摆出来的成品，底部的交付物里不再摆第二遍
  const shownInline = $derived(inlineMediaPaths(segments.map((s) => s.seg)));
  // 手机档：这一轮做完后步骤行（思考 / 工具调用的汇总）整段收走，只留回答——窄屏上它被截成半句，做完了也没人再看；
  // 要翻过程去工作区的「活动」「审阅」。在跑、被停下、出错时照常留着；整条回答只有步骤（没有正文）时也留着，免得一片空白。
  const stepsGone = $derived(layout.compact && msg.status === 'done' && segments.some((s) => s.kind !== 'steps'));
  const delivRows = $derived(splitRows((Array.isArray(msg.attachments) ? msg.attachments : []).filter((a) => !shownInline.has(pathKey(a.path)))));
  const userRows = $derived(splitRows(msg.atts));
  const userVoices = $derived(voiceAttsOf(msg.atts));

  async function copyAnswer() {
    if (!msg.md) return;
    try {
      await navigator.clipboard.writeText(msg.md);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = msg.md;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch {}
      ta.remove();
    }
    copied = true;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => { copied = false; }, 1500);
  }
</script>

{#snippet relayRow(r, inTurn)}
  <!-- 拉取请求的检查结果（不是会话之间的往来）：原来那一行，文字与结构不变——认不出来源的分支：抬头、正文预览，点开是原文 -->
  {@const head = relayHeadParts(r, relayFallback())}
  <details class="agy-relay" class:agy-msg={!inTurn} class:in-turn={inTurn}>
    <summary>
      <span class="rl-t">{head.full}</span>
      {#if r.peek}<span class="rl-p"><span class="rl-pt">{r.peek}</span></span>{/if}
    </summary>
    <div class="rl-body sel-text">{r.body}</div>
  </details>
{/snippet}

{#snippet relayCardList(cards, inTurn)}
  <div class="agy-relay-cards sel-text" class:agy-msg={!inTurn} class:in-turn={inTurn}>
    {#each cards as item, ci (ci)}
      <RelayCard {item} agent="agy" {sessionId} {dark} md={renderMarkdown} onopen={openOwnSession} />
    {/each}
  </div>
{/snippet}

{#if relayed && relayed.kind === 'ci'}
  {@render relayRow(relayed, false)}
{:else if relayed}
  {#if relayCards.length}{@render relayCardList(relayCards, false)}{/if}
{:else if msg.role === 'user'}
  <div class="agy-msg user" data-agy-msg={msg.id || undefined}>
    {#if userRows[0].length + userRows[1].length > 0}
      <div class="agy-user-atts">
        {#each userRows as row, ri (ri)}
          {#if row.length > 0}
            <div class="agy-user-row">
              {#each row as att, ai (ai)}
                <AgyAttachment
                  {att}
                  {sessionId}
                  variant="user"
                  solo={ri === 0 && row.length === 1}
                  onopen={att.url || att.path || att.quoteId ? openUserAtt : null}
                  drag={() => attDragSrc(att)}
                />
              {/each}
            </div>
          {/if}
        {/each}
      </div>
    {/if}

    {#each userVoices as vatt, vi (vatt.path || vatt.url || vi)}
      <AgyVoiceBubble att={vatt} {sessionId} fresh={freshUser} />
    {/each}

    {#if userText}
      <div class="agy-user-bubble sel-text" class:sent={freshUser}>{userText}</div>
    {/if}
  </div>
{:else}
  <div class="agy-msg ai" data-agy-msg={msg.id || undefined}>
    {#if !isLast && msg.status === 'streaming' && msg.blocks.length === 0 && !msg.permissions?.length && !msg.questions?.length}
      <div class="agy-wait-row">
        <span class="agy-pulse-dot"></span>
        <span>{t('正在思考…')}</span>
      </div>
    {/if}

    {#each segments as seg (seg.key)}
      {#if seg.kind === 'steps'}
        {#if !stepsGone}
          <div class="agy-steps-slot" out:slide={{ duration: 260 }}>
            <StepGroup items={seg.items} {msg} {sessionId} />
          </div>
        {/if}
      {:else if seg.kind === 'widget'}
        <div class="agy-widget">{#key seg.seg.id}<WidgetFrame seg={seg.seg} live={msg.status === 'streaming'} sendPrompt={sendWidgetPrompt} />{/key}</div>
      {:else if seg.kind === 'media'}
        <AgyMediaCard seg={seg.seg} {sessionId} onopen={openDeliverable} />
      {:else if seg.kind === 'swarm'}
        <AgySwarmCard swarmTools={seg.swarmTools} {sessionId} />
      {:else if seg.kind === 'subagent'}
        <AgySubagentCard tool={seg.tool} msgTools={seg.msgTools} />
      {:else if seg.kind === 'out'}
        <div class="agy-relay-cards in-turn"><RelayCard item={seg.item} agent="agy" {sessionId} {dark} md={renderMarkdown} onopen={openOwnSession} /></div>
      {:else if seg.kind === 'steer' && seg.relay && seg.relay.kind === 'ci'}
        {@render relayRow(seg.relay, true)}
      {:else if seg.kind === 'steer' && seg.relay}
        {#if seg.cards.length}{@render relayCardList(seg.cards, true)}{/if}
      {:else if seg.kind === 'steer'}
        {@const rows = splitRows(seg.blk.atts)}
        {@const steerVoices = voiceAttsOf(seg.blk.atts)}
        <div class="agy-steer">
          {#if rows[0].length + rows[1].length > 0}
            <div class="agy-user-atts">
              {#each rows as row, ri (ri)}
                {#if row.length > 0}
                  <div class="agy-user-row">
                    {#each row as att, ai (ai)}
                      <AgyAttachment
                        {att}
                        {sessionId}
                        variant="user"
                        solo={ri === 0 && row.length === 1}
                        onopen={att.url || att.path || att.quoteId ? openUserAtt : null}
                        drag={() => attDragSrc(att)}
                      />
                    {/each}
                  </div>
                {/if}
              {/each}
            </div>
          {/if}
          {#each steerVoices as vatt, vi (vatt.path || vatt.url || vi)}
            <AgyVoiceBubble att={vatt} {sessionId} fresh={live} />
          {/each}
          {#if seg.blk.text}
            <div class="agy-user-bubble sel-text" class:sent={live}>{seg.blk.text}</div>
          {/if}
        </div>
      {:else}
        {@const blk = seg.blk}
        {@const liveText = msg.status === 'streaming' && seg.bi === msg.blocks.length - 1}
        {@const chunks = liveText ? streamBlocks(blk, blk.text) : [blk.text]}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div class="agy-md sel-text" use:claudeFade={{ key: (msg.id || '') + ':' + seg.key, live: liveText, fx: AGY_FX }} onclick={(e) => onMdClick(e, handleInternalLink)}>{#each chunks as chunk, ci (ci)}{@const isTail = liveText && ci === chunks.length - 1}{@html isTail ? renderStreamingMarkdown(chunk) : renderMarkdown(chunk)}{/each}</div>
      {/if}
    {/each}

    {#if waitingAgents > 0}
      <button type="button" class="agy-wait-row agy-wait-btn" onclick={() => openAgyAgentsPanel()}>
        <span class="agy-pulse-dot"></span>
        <span>{t('后台子代理仍在运行，返回结果后将继续回复…')}</span>
        <span class="msr agy-wait-chev" aria-hidden="true">expand_more</span>
      </button>
    {/if}

    {#if pendingPermissions.length > 0}
      {#each pendingPermissions as perm (perm.requestId)}
        <div class:agy-rise={live}><PermissionCard {perm} {sessionCwd} /></div>
      {/each}
    {/if}

    {#if Array.isArray(msg.questions) && msg.questions.length > 0}
      {#each msg.questions as qItem (qItem.requestId)}
        <div class:agy-rise={live}><QuestionCard question={qItem} /></div>
      {/each}
    {/if}

    {#if delivRows[0].length + delivRows[1].length > 0}
      <div class="agy-deliverables" class:agy-rise={isLast}>
        {#each delivRows as row, ri (ri)}
          {#if row.length > 0}
            <div class="agy-deliv-row" class:files={ri === 1}>
              {#each row as att (att.path)}
                {@const dlSrc = agyArtifactUrl(sessionId, att.path, { dl: true, name: att.name })}
                <AgyAttachment
                  {att}
                  {sessionId}
                  variant="deliv"
                  solo={ri === 0 && row.length === 1}
                  onopen={openDeliverable}
                  download={dlSrc}
                  drag={() => attDragSrc({ path: att.path, name: att.name, downloadUrl: dlSrc })}
                />
              {/each}
            </div>
          {/if}
        {/each}
      </div>
    {/if}

    {#each sentRows as item (item.to.agent + ':' + item.to.sessionId + ':' + item.at)}
      <RelayCard {item} agent="agy" {sessionId} {dark} onopen={openOwnSession} />
    {/each}

    <!-- 成员自己的账号用尽了、换到下一个接着做的 -->
    {#each msg.moves || [] as m, i (i)}<div class="agy-interrupted">{t('{reason}，已切换至「{to}」继续运行', { reason: tr(m.reason), to: tr(m.to) })}</div>{/each}

    {#if msg.status === 'interrupted' && !isLast}
      <div class="agy-interrupted">{t('已停止')}</div>
    {/if}

    {#if msg.status === 'error'}
      <div class="agy-err-banner" class:agy-rise={isLast}>
        <span class="msr4">error</span>
        <span class="err-txt sel-text">{tr(msg.error) || t('请求失败')}{#if msg.limit?.until > Date.now()}<small>{poolResetAt(msg.limit.until)}</small>{/if}</span>
        {#if onRetry}
          <button type="button" class="agy-err-retry" onclick={onRetry}>
            <span>{t('重试')}</span>
          </button>
        {/if}
      </div>
    {/if}

    {#if msg.status !== 'streaming' && (msg.md || (isLast && onRetry))}
      <div class="agy-ai-foot" class:arrive={isLast}>
        {#if msg.md}
          <button type="button" class="agy-act-btn" onclick={copyAnswer} title={t('复制回复')} aria-label={t('复制回复')}>
            <span class="msr">{copied ? 'check' : 'content_copy'}</span>
          </button>
        {/if}
        {#if isLast && onRetry}
          <button type="button" class="agy-act-btn" onclick={onRetry} title={t('重新生成')} aria-label={t('重新生成')}>
            <span class="msr">replay</span>
          </button>
        {/if}
      </div>
    {/if}

    {#if isLast}
      <AgyTurnFoot {msg} {sessionCwd} {reconnecting} bgTree={agySubagents.sessionId === agy.sessionId ? agySubagents.tree : null} />
    {/if}
  </div>
{/if}

<style>
  /* 留白给顶端的渐隐条：从活动面板跳过来时不被它盖住 */
  .agy-msg { display: flex; flex-direction: column; scroll-margin-top: 28px; }
  .agy-msg:not(:last-child) { margin-bottom: 26px; }

  /* —— 用户消息：右侧浅底气泡 —— */
  .agy-msg.user { align-items: flex-end; gap: 6px; }
  .agy-user-atts {
    display: flex;
    flex-direction: column;
    gap: 6px;
    width: min(85%, 620px);
  }
  .agy-user-row {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 6px;
  }
  /* 刚发出的气泡：从输入框方向升上来、略带放大落位（emphasized decelerate），右下角为原点 */
  .agy-user-bubble.sent {
    transform-origin: 100% 100%;
    animation: agy-sent 0.5s cubic-bezier(0.05, 0.7, 0.1, 1) backwards;
  }
  @keyframes agy-sent {
    from { opacity: 0; transform: translateY(26px) scale(0.94); }
    40% { opacity: 1; }
  }
  @media (prefers-reduced-motion: reduce) {
    .agy-user-bubble.sent { animation: none; }
  }
  /* 吐字引擎：还没轮到的字与盒子先隐形（排版已定，显形只改透明度 / 虚化） */
  .agy-md :global(.c-wait) { opacity: 0; }
  .agy-user-bubble {
    max-width: min(85%, 620px);
    padding: 11px 17px;
    /* 大圆角 + 右上（靠发送者一侧）一个小角：Gemini 的气泡形状 */
    border-radius: 22px 6px 22px 22px;
    background: var(--ag-bubble-bg);
    color: var(--ag-bubble-on);
    font-size: var(--ag-msg-size, 16px);
    line-height: 1.58;
    white-space: pre-wrap;
    word-break: break-word;
  }

  /* —— bridge 转来的消息：一行淡字，点开看全文 —— */
  .agy-relay { display: block; font-size: 12.5px; color: var(--ag-on-faint); }
  .agy-relay summary {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-width: 0;
    cursor: pointer;
    list-style: none;
    padding: 4px 0;
  }
  .agy-relay summary::-webkit-details-marker { display: none; }
  .agy-relay .rl-t { flex: none; color: var(--ag-on-dim); }
  .agy-relay .rl-p { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .agy-relay[open] .rl-p { display: none; }
  .agy-relay.in-turn { margin: 4px 0; }
  .agy-relay .rl-body {
    margin-top: 4px;
    padding: 10px 12px;
    border-radius: 10px;
    background: var(--ag-surface-1);
    color: var(--ag-on-dim);
    white-space: pre-wrap;
    word-break: break-word;
    line-height: 1.55;
    max-height: 320px;
    overflow: auto;
  }

  /* —— 会话之间的往来卡（共用组件；颜色、圆角走 theme.css 里 .agy-root 的 --co-* 映射）：卡占满对话列宽，几张之间留一点缝 —— */
  .agy-relay-cards { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
  .agy-relay-cards.in-turn { margin: 2px 0; }

  /* —— 助手消息：步骤段（思考 + 工具）紧凑成行，正文段正常排版 —— */
  .agy-msg.ai { gap: 10px; }
  .agy-steps-slot { display: flex; flex-direction: column; min-width: 0; }
  /* 中途插话：夹在回答中间的用户消息，画法与用户气泡一致，上下各让出一段，读起来是「又一问」而不是回答的一部分 */
  .agy-steer {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 6px;
    margin: 10px 0;
  }
  .agy-wait-row {
    display: flex;
    align-items: center;
    gap: 9px;
    height: 28px;
    color: var(--ag-on-dim);
    font-size: 13px;
  }
  .agy-wait-btn {
    align-self: flex-start;
    padding: 0 8px 0 4px;
    border-radius: 8px;
  }
  .agy-wait-btn:hover { background: var(--ag-hover); color: var(--ag-on); }
  .agy-wait-chev { font-size: 16px; transform: rotate(-90deg); color: var(--ag-on-faint); }
  .agy-pulse-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--ag-accent);
    animation: agy-pulse 1.2s ease-in-out infinite;
  }
  @keyframes agy-pulse { 50% { opacity: 0.3; transform: scale(0.8); } }

  /* —— 交付物：预览图一排、文件卡一排（画法在 AgyAttachment） —— */
  .agy-deliverables {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .agy-deliv-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  /* 文件卡排成等宽的格子：几张卡上下对齐，不随名字长短参差 */
  .agy-deliv-row.files {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(208px, 1fr));
  }
  .agy-deliv-row.files :global(.aa-card) {
    min-width: 0;
    max-width: none;
  }

  /* —— 状态 —— */
  .agy-interrupted {
    font-size: 12.5px;
    color: var(--ag-on-faint);
  }
  .agy-err-banner {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 10px 12px;
    border-radius: 12px;
    background: var(--ag-err-bg);
    color: var(--ag-err);
    font-size: 13px;
    line-height: 1.5;
  }
  .agy-err-banner .msr4 { font-size: 18px; margin-top: 1px; }
  .err-txt { flex: 1; min-width: 0; word-break: break-word; }
  .err-txt small { display: block; font-size: 12px; opacity: .8; }
  .agy-err-retry {
    flex: none;
    height: 26px;
    padding: 0 10px;
    border-radius: 13px;
    font-size: 12.5px;
    color: var(--ag-err);
    border: 1px solid var(--ag-err-bd) !important;
  }
  .agy-err-retry:hover { background: var(--ag-err-bg); }

  .agy-ai-foot {
    display: flex;
    gap: 2px;
    margin: -4px 0 0 -6px;
  }
  /* 收尾时复制 / 重新生成两颗键淡入，不是和最后一个字同一帧蹦出来 */
  .agy-ai-foot.arrive { animation: agy-foot-arrive 0.36s cubic-bezier(0.2, 0, 0, 1) 0.12s backwards; }
  @keyframes agy-foot-arrive { from { opacity: 0; transform: translateY(-3px); } }
  .agy-act-btn {
    width: 34px;
    height: 34px;
    border-radius: 9px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--ag-on-faint);
  }
  .agy-act-btn:hover { background: var(--ag-hover); color: var(--ag-on); }
  .agy-act-btn .msr { font-size: 18px; }
  :global(.agy-root.ag-touch) .agy-act-btn { width: 38px; height: 38px; }
  :global(.agy-root.ag-touch) .agy-act-btn .msr { font-size: 20px; }
</style>
