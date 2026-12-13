<script>
  // 一轮 = 你的话 + 工作记录 + 回答（视图模型见 lib/codex/turns.js）。
  // 你发的语音（附件 kind:'voice'）不进附件那一排：它就是你的话本身，画成一条能播的气泡（VoiceMsg）。
  // 顺序：你的话（附件在上）→ 工作记录 → 计划 → 这一轮画的图表 / 生成的媒体 → 回答 → 前沿 → 收尾的提醒、计划、改动卡、产物。
  // 图表和媒体不放进工作记录里：记录跑完会收成一行，它们得一直看得见。
  // 前沿（Front）= 跑着时排在最下面的那颗小球和「正在思考 · 0:12」：新的东西都长在它上面，跑完退场。
  // 会话协作（components/collab/inpage/RelayCard，四个分页同一张卡）：
  //   派出卡  这一轮里开成了的 start_session 合成一张，放在工作记录之后、回答之前（记录收起时它仍看得见）；那几行从记录里拿掉。
  //           发消息、读会话的工具行不动。
  //   已回报  以转来卡开头的一轮（这条线程是被派活的成员），结果交回去了：回答之后一行「已回报 · 交给了谁」（看调用台账）。
  import { onMount, tick, untrack } from 'svelte';
  import Icon from './Icon.svelte';
  import WorkLog from './WorkLog.svelte';
  import LogRow from './LogRow.svelte';
  import Front from './Front.svelte';
  import PlanCard from './PlanCard.svelte';
  import Answer from './Answer.svelte';
  import TurnFoot from './TurnFoot.svelte';
  import GenImage from './GenImage.svelte';
  import VoiceMsg from './VoiceMsg.svelte';
  import WidgetFrame from '../claude/WidgetFrame.svelte';
  import ChatMediaImage from '../claude/ChatMediaImage.svelte';
  import ChatMediaVideo from '../claude/ChatMediaVideo.svelte';
  import ChatMediaAudio from '../claude/ChatMediaAudio.svelte';
  import { codexArtifactUrl, openPreview, kindOf } from '../../lib/preview.svelte.js';
  import { openQuoted, parseChatRefName } from '../../lib/sessionRef.svelte.js';
  import { send, enqueue, codex, leadOf, openThread, refreshSessions } from '../../lib/codex/store.svelte.js';
  import { isWidgetRow, mediaKindOf, mediaFromText, mediaPaths, spawnedInThread } from '../../lib/codex/thread/words.js';
  import { sentByTurn } from '../../lib/codex/turns.js';
  import { openPop } from '../../lib/codex/ui.svelte.js';
  import { ui } from '../../lib/state.svelte.js';
  import { familyLinks } from '../../lib/collabFamily.svelte.js';
  import { outItem } from '../../lib/collab/relayCore.js';
  import { stripBootNote } from '../../lib/collab/envelope.js';
  import RelayCard from '../collab/inpage/RelayCard.svelte';
  import { pageSource } from '../collab/inpage/wiring.js';
  import { renameInTop } from './TopBar.svelte';
  import { riseIn } from '../../lib/codex/thread/fx.js';
  import { logRows } from '../../lib/codex/thread/front.js';

  let { turn, sid = '', last = false, running = false, ask = null } = $props();

  // 刚发出去的这一轮（不是打开旧线程、也不是重连接上的）：你的话就在自己的位置上从下面升起来
  const fresh = untrack(() => turn.live && turn.startedAt && Date.now() - turn.startedAt < 2500);
  const rise = (node) => { if (fresh) riseIn(node, { delay: 30 }); };
  // 这一轮挂上以后才长出来的记录（第一条步骤来了）：里面的行照常一条条长出来；打开线程时已有的直接摆好
  let mounted = $state(false);
  onMount(() => { mounted = true; });

  /* ---------------- 你的话 ---------------- */

  const baseName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');
  // 气泡里显示（与选中复制）的字：主页「＋新目标」开的规划者线程，第一句末尾那段给模型的话不照登；重试发给服务端的仍是原文
  const userShown = $derived(stripBootNote(turn.user?.text || ''));
  const voices = $derived((turn.user?.attachments || []).filter((a) => a?.kind === 'voice'));
  const atts = $derived((turn.user?.attachments || []).filter((a) => a?.path && a.kind !== 'voice').map((a) => {
    // 引用的对话：侧车里记着 kind:'chat' + 来源；没记的老消息按存盘名认回来（<ts>-chatref-<agent>~<id>--<标题>.md，旧格式算 Codex 自己的）
    const ref = a.kind === 'chat' && a.quoteId ? null : parseChatRefName(a.path, 'codex');
    if (a.kind === 'chat' || ref) {
      return {
        ...a, kind: 'chat',
        quoteId: a.quoteId || ref?.id || '', quoteAgent: a.quoteAgent || ref?.agent || 'codex',
        name: String((a.kind === 'chat' && a.name) || ref?.title || a.name || baseName(a.path)),
      };
    }
    const name = String(a.name || baseName(a.path));
    // 引用的文件夹（侧栏项目拖进输入栏）：不按名字猜类型
    const k = a.kind === 'folder' ? 'folder' : kindOf(name);
    return { ...a, name, kind: k === 'other' ? a.kind || 'other' : k };
  }));
  function openAtt(a) {
    const files = atts.filter((x) => x.kind !== 'chat');
    const items = files.map((x) => ({ origin: 'codex', id: sid, path: x.path, name: x.name, kind: x.kind, size: x.size, mime: x.mime }));
    openPreview(items, Math.max(0, files.indexOf(a)));
  }
  // 对话卡：本页的线程照常打开，别家的去那一家的分页打开（认不出会话 id 的老卡就当文件预览那份记录）
  function openChat(a) {
    if (a.quoteId) openQuoted(a, 'codex', openOwn);
    else openPreview([{ origin: 'codex', id: sid, path: a.path, name: a.name, kind: 'text', size: a.size, mime: a.mime }], 0);
  }

  /* ---------------- 图表与媒体 ---------------- */

  const outs = $derived.by(() => {
    const list = [];
    for (const r of turn.rows) {
      if (isWidgetRow(r)) {
        const failed = r.status === 'fail';
        list.push({
          type: 'widget', key: 'w:' + r.id,
          seg: {
            kind: 'widget', id: r.id, title: String(r.args.title || ''),
            loading: Array.isArray(r.args.loading_messages) ? r.args.loading_messages.map(String).slice(0, 4) : [],
            code: r.args.widget_code, status: failed ? 'error' : r.status === 'run' ? 'streaming' : 'ready',
            error: failed ? String(r.text || '').slice(0, 300) : '',
          },
        });
        continue;
      }
      const mk = mediaKindOf(r);
      if (mk) {
        const segs = mediaFromText(mk, r.text, r.args?.prompt || r.args?.text || '');
        for (const seg of segs) list.push({ type: 'media', key: 'm:' + seg.id, seg });
        // 认不出作品 id（写到了 outputPath 之类）：按回执里的文件路径从产物接口取
        if (!segs.length && r.status === 'ok') for (const p of mediaPaths(r.text)) list.push({ type: 'file', key: 'f:' + r.id + p, path: p });
        continue;
      }
      // Codex 自带生图：开始画就占位，画完原地显影（见 GenImage）
      if (r.kind === 'image' && r.gen) list.push({ type: 'gen', key: 'g:' + r.id, row: r });
    }
    return list;
  });

  // 图表里的按钮替你发话：跑着就排进「稍后发送」
  const widgetSend = (text) => (running ? enqueue(text) : send(text));

  /* ---------------- 会话协作：派出卡、已回报 ---------------- */

  const dark = $derived(ui.theme !== 'light');
  // 派出去的是另一条 Codex 线程时，这一页自己知道它在不在跑、等不等批准（数据层没连上时派出卡的行退到这个）
  const hintOf = (agent, id) => {
    if (agent !== 'codex') return null;
    const l = leadOf(id);
    return l === 'think' || l === 'exec' || l === 'write' ? { busy: true, pending: false } : l === 'ask' ? { busy: false, pending: true } : null;
  };
  // 整条线程照先后认（同标题的派活各对各的会话，见 words.js 的 spawnedInThread）
  const spawned = $derived(spawnedInThread(sid ? codex.threads[sid]?.turns || [] : [], turn, { sid, links: familyLinks('codex'), hintOf }));
  const outCard = $derived(outItem(spawned.rows));
  // 成员这一侧：只有以转来卡开头的轮才去对台账（整条线程的转来轮一起对位，见 turns.js 的 sentByTurn）
  const isMember = $derived(!!turn.relay?.items?.some((it) => it && it.k === 'in'));
  const sent = $derived(isMember && sid ? sentByTurn(codex.threads[sid]?.turns || [], pageSource.callsOf('codex', sid)).get(turn.key) || [] : []);
  // 卡上点了本页的线程：照常打开（还没进列表的也打得开，顺手刷新列表）
  function openOwn(id) {
    if (!id) return;
    codex.drawer = false;
    openThread(id);
    if (!codex.sessions.some((s) => s.id === id)) refreshSessions();
  }
  // 派出卡里本页线程那一行的长按 / 右键：同侧栏那张线程菜单（重命名改在顶栏标题上，先打开它）；别家的行没有菜单
  function menuOut(target, at) {
    if (!target || !target.mine || !target.sessionId) return;
    const id = target.sessionId;
    openPop('thread', (at && at.el) || null, { id, title: target.title || '', onrename: async () => {
      if (codex.sessionId !== id) { codex.drawer = false; await openThread(id); }
      await tick();
      if (codex.sessionId !== id) return;   // 等历史载入时切到了别的线程：不改
      renameInTop();
    } });
  }

  // 记录里有东西要画才占位（跑着时还没有步骤、或只有一条正在写的思考，由前沿画，这里不留一道空缝）；收进派出卡的行不算
  const showLog = $derived(logRows(turn).some((r) => !spawned.ids.has(r.id)) || (!turn.live && (!!turn.thinking || turn.status === 'stopped' || turn.status === 'error')));
</script>

<div class="turn">
  {#if atts.length}
    <div class="u-atts">
      {#each atts as a}
        {#if a.kind === 'image'}
          <button class="u-img sq" onclick={() => openAtt(a)} title={a.name}><img src={codexArtifactUrl(sid, a.path, { name: a.name })} alt={a.name} loading="lazy" /></button>
        {:else if a.kind === 'chat'}
          <!-- 引用的对话：点了去被引的那段对话（任何一家） -->
          <button class="u-file sq" onclick={() => openChat(a)} title={a.name}><Icon name="msg" size={16} /><span>{a.name}</span></button>
        {:else if a.kind === 'folder'}
          <!-- 引用的文件夹：只是一个路径，没有可预览的内容 -->
          <span class="u-file dir sq" title={a.path}><Icon name="folder" size={16} /><span>{a.name}</span></span>
        {:else}
          <button class="u-file sq" onclick={() => openAtt(a)} title={a.name}><Icon name="file" size={16} /><span>{a.name}</span></button>
        {/if}
      {/each}
    </div>
  {/if}
  <!-- 会话协作转来的消息开的这一轮：没有你的话，开头是「来自 …」那一行（同工作记录里插进来的那种，不随记录收起） -->
  {#if turn.relay}<LogRow row={turn.relay} {turn} {sid} />{/if}
  {#each voices as v, i (i)}<VoiceMsg clip={v} {sid} {fresh} />{/each}
  {#if userShown}<div class="msg-user sq sel-text" use:rise>{userShown}</div>{/if}

  {#if showLog}
    <div class="log-wrap"><WorkLog {turn} {sid} late={mounted} hide={spawned.ids} /></div>
  {/if}
  {#if outCard}<RelayCard item={outCard} agent="codex" sessionId={sid} {dark} onopen={openOwn} onmenu={menuOut} />{/if}

  {#if turn.plan?.steps?.length}<PlanCard plan={turn.plan} live={turn.live} />{/if}

  {#each outs as o (o.key)}
    {#if o.type === 'widget'}
      <div class="t-widget">{#key o.seg.id}<WidgetFrame seg={o.seg} live={turn.live} sendPrompt={widgetSend} />{/key}</div>
    {:else if o.type === 'gen'}
      <GenImage {sid} path={o.row.path} status={o.row.status} failure={o.row.failure} live={turn.live} />
    {:else if o.type === 'media'}
      <div class="t-media">
        {#key o.seg.id}
          {#if o.seg.mediaKind === 'image'}<ChatMediaImage id={o.seg.id} prompt={o.seg.prompt} ext={o.seg.ext || ''} />
          {:else if o.seg.mediaKind === 'video'}<ChatMediaVideo seg={o.seg} />
          {:else}<ChatMediaAudio seg={o.seg} />{/if}
        {/key}
      </div>
    {:else}
      {@const fk = kindOf(baseName(o.path))}
      {@const src = codexArtifactUrl(sid, o.path, { name: baseName(o.path) })}
      {#if fk === 'video'}
        <!-- svelte-ignore a11y_media_has_caption -->
        <video class="t-av sq" {src} controls preload="metadata"></video>
      {:else if fk === 'audio'}
        <audio class="t-aud" {src} controls preload="metadata"></audio>
      {:else}
        <button class="t-gen sq" onclick={() => openPreview({ origin: 'codex', id: sid, path: o.path, name: baseName(o.path), kind: 'image' })} title={o.path}>
          <img {src} alt="" loading="lazy" />
        </button>
      {/if}
    {/if}
  {/each}

  <Answer {turn} {sid} />
  {#each sent as item, i (i)}<RelayCard {item} agent="codex" sessionId={sid} {dark} />{/each}
  {#if turn.live}<Front {turn} {ask} />{/if}
  <TurnFoot {turn} {sid} {last} {running} />
</div>

<style>
  .u-atts { align-self: flex-end; display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; max-width: min(80%, 560px); margin-bottom: -4px; }
  .u-img { --r: 12px; overflow: hidden; border: 1px solid var(--line2); background: var(--fill1); }
  .u-img img { display: block; width: 72px; height: 72px; object-fit: cover; }
  .u-file { display: inline-flex; align-items: center; gap: 6px; height: 32px; max-width: 240px; padding: 0 10px; --r: 10px; background: var(--fill2); color: var(--fg2); font-size: 12.5px; transition: background-color var(--d-2); }
  .u-file:hover { background: var(--fill3); }
  .u-file.dir:hover { background: var(--fill2); }
  .u-file span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .log-wrap { display: flex; flex-direction: column; }
  .t-widget { margin: 2px 0; }
  .t-media { align-self: flex-start; max-width: 100%; }
  .t-gen { align-self: flex-start; --r: 12px; overflow: hidden; border: 1px solid var(--line2); background: var(--fill1); }
  .t-gen img { display: block; max-width: min(100%, 360px); max-height: 320px; object-fit: contain; }
  .t-av { align-self: flex-start; display: block; --r: 12px; max-width: min(100%, 480px); max-height: 320px; background: var(--fill2); }
  .t-aud { align-self: flex-start; width: min(100%, 420px); }
</style>
