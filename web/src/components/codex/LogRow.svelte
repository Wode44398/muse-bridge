<script>
  import UserAttachments from './UserAttachments.svelte';
  // 工作记录里的一条（种类见 lib/codex/turns.js 的头注释）。写法照 demo 的 rowHtml：图标 · 动词 · 宾语 · 后缀 … 右边结果，
  // 能展开的那几种（查看、命令、编辑、工具结果、子智能体、看过的图、审查）点这一行展开。
  // fresh = 这一条是在你眼前长出来的：从零高度弹开、字上扫一道光；原地换内容（等你批准 → 正在运行）时这一行从淡回到实。
  import { getContext, untrack } from 'svelte';
  import { codexPrefs } from '../../lib/codex/prefs.svelte.js';
  import { commandPreview, failureCount } from '../../lib/codex/thread/activity.js';
  import Icon from './Icon.svelte';
  import { t, tr } from '../../lib/i18n.js';
  import { renderMarkdown, renderStreamingMarkdown } from '../../lib/md.js';
  import { codexArtifactUrl } from '../../lib/preview.svelte.js';
  import { codexImages, codexMdClick, openCodexFile, viewCodexFile } from '../../lib/codex/thread/links.js';
  import { openCodexDock, openCodexAgents } from '../../lib/dock.svelte.js';
  import { OPEN_AGENT } from './agents/context.js';
  import { codex, openThread, findModel, refreshSessions, steer } from '../../lib/codex/store.svelte.js';
  import { accLabel } from '../../lib/codex/settings-logic.js';
  import { rolled, roll, anim, EASE, reduced } from '../../lib/codex/motion.js';
  import { diffLines } from '../../lib/codex/thread/diff.js';
  import {
    fmtSecs, exploreText, approvalTag, outLines, toolView, mediaKindOf, isWidgetRow, agentLine, agentName, reviewOf,
    firstLine, isMultiline, fillParts, sessionTargetOf, switchText,
  } from '../../lib/codex/thread/words.js';
  import { thinkHead, thinkHasBody } from '../../lib/codex/thread/thought.js';
  import { streamFade } from '../../lib/codex/thread/streamFade.js';
  import { grow, sweep, settleLine } from '../../lib/codex/thread/fx.js';
  import { copyText as copyToClipboard } from '../../lib/clipboard.js';
  import { ui } from '../../lib/state.svelte.js';
  import { openAgentSession } from '../../lib/collab/open.js';
  import { familyLinks } from '../../lib/collabFamily.svelte.js';
  import { relayHeadParts } from '../../lib/collabRelayText.js';
  import RelayCard from '../collab/inpage/RelayCard.svelte';

  let { row, turn, sid = '', fresh = false, answered = false, onDetail } = $props();

  let el = $state(null);
  let lineEl = $state(null);
  let verbEl = $state(null);
  let open = $state(false);
  $effect(() => { if (turn.focusItem && (turn.focusItem === row.id || row.ids?.includes(turn.focusItem))) open = true; });
  let everOpen = $state(false);   // 展开过就留着里面的东西：收起时要有内容可收（网格行高过渡），也免得反复建大段 diff
  let touched = false;          // 你自己点过展开 / 收起：之后不再替你自动开合
  let rawOpen = $state(false);
  let shotBad = $state(false);
  // 全局自愈（mediaHeal）会先换线路、换凭据，最后带 _heal 再试一次；那次也失败才算真的加载不出来
  const shotError = (e) => { if (/[?&]_heal=/.test(e.currentTarget.src)) shotBad = true; };

  const st = $derived(row.kind === 'explore' && row.status === 'ok' && failureCount([row]) ? 'fail' : row.status || '');
  $effect(() => { if (open) everOpen = true; });
  const baseName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');

  /* ---------------- 子智能体 ---------------- */

  // 这一条说的是哪几个（主智能体自己不算）：点了打开它的转录；在转录里点则往下钻一层
  const openAgent = getContext(OPEN_AGENT) || openCodexAgents;
  const agents = $derived(row.kind !== 'agent' ? [] : (row.threads || []).map((id, i) => ({ id, path: row.paths?.[i] || '' })).filter((a) => a.id && a.path !== '/root'));

  /* ---------------- 每种的样子 ---------------- */

  const view = $derived.by(() => {
    const r = row;
    switch (r.kind) {
      case 'explore':
        return { ico: 'file', verb: st === 'run' ? t('正在查看') : t('已查看'), obj: exploreText(r.items), roll: true, more: r.items.length > 0 };
      case 'cmd': {
        const tag = r.status === 'deny' ? t('已拒绝') : approvalTag(r.approval);
        const verb = r.status === 'run' ? t('正在运行') : r.status === 'wait' ? t('待批准') : r.status === 'deny' ? t('未运行命令') : t('已运行命令');
        const more = r.status !== 'wait' && r.status !== 'deny';
        return { ico: more ? 'term' : 'shield', verb, obj: more && codexPrefs.brief ? commandPreview(r.cmd) : r.cmd, mono: true, tag, more };
      }
      case 'edit': {
        const files = r.files || [];
        const one = files.length === 1 ? files[0] : null;
        const verb = st === 'run' ? t('正在编辑') : st === 'deny' ? t('未编辑') : t('已编辑');
        const tag = st === 'deny' ? t('已拒绝')
          : one?.move ? t('重命名为 {name}', { name: baseName(one.move) })
            : one?.type === 'add' ? t('新文件') : one?.type === 'delete' ? t('已删除') : '';
        return { ico: 'edit', verb, obj: one ? one.name || baseName(one.path) : t('{n} 个文件', { n: files.length }), mono: !!one, title: one?.path || '', tag, more: files.some((f) => f.diff) };
      }
      case 'web':
        return { ico: 'globe', verb: st === 'run' ? t('正在搜索网页') : t('已搜索网页'), obj: r.query };
      case 'tool':
      case 'mcp': {
        const v = toolView(r);
        const outText = r.kind === 'mcp' ? r.err : r.text;
        const inline = isWidgetRow(r) || mediaKindOf(r);
        return { ...v, more: !inline && !!String(outText || '').trim(), out: outText };
      }
      case 'agent':
        return { ico: 'codex', ...agentLine(r), more: !!r.prompt || agents.length > 1 };
      case 'image':
        if (r.gen && !r.path) return { ico: 'image', verb: st === 'run' && turn.live ? t('正在生成图片') : t('图片生成失败') };
        return { ico: 'image', verb: r.gen ? t('已生成图片') : t('已查看图片'), obj: baseName(r.path), mono: true, title: r.path, more: !r.gen && !!r.path };
      case 'review':
        return { ico: 'eye', verb: r.phase === 'exit' ? t('已完成审查') : t('开始审查'), obj: firstLine(r.text, 100), more: isMultiline(r.text, 100) };
      case 'think': {
        // 正在写的那一行：动词扫光，宾语是最新一段的小标题（Codex 的摘要习惯「**标题**」打头）
        const live = turn.live && turn.rows[turn.rows.length - 1] === r && turn.status !== 'write';
        const head = thinkHead(r.text);
        return { ico: 'eye', verb: live ? t('正在思考') : t('已完成思考'), obj: head, shimmer: live, more: thinkHasBody(r.text, head) };
      }
      default:
        return null;
    }
  });

  // 「自动审查」那条：开始时一行转圈，审完原地换成结论；后面已经有结论了就不再留那行「审查中」
  const reviewNote = $derived.by(() => {
    if (row.kind !== 'note' || row.code !== 'review') return null;
    const phase = row.data?.phase || '';
    if (phase === 'started') {
      const idx = turn.rows.indexOf(row);
      const later = turn.rows.some((r, i) => i > idx && r.kind === 'note' && r.code === 'review' && r.data?.phase !== 'started');
      return later || !turn.live ? { hide: true } : { running: true };
    }
    return reviewOf(row.data?.review);
  });

  const switchTo = $derived.by(() => {
    if (row.kind !== 'note' || row.code !== 'switch') return '';
    if (row.data?.to === 'hub') return t('模型中心');
    const acc = (codex.pool?.accounts || []).find((a) => a.id === row.data?.to);
    return acc ? accLabel(acc) : tr(row.data?.label || '') || row.data?.to || '';   // 名单里已经没有它了：用当时记下的名字
  });

  const modelName = (id) => findModel(id)?.name || id || '';

  /* ---------------- 命令的结果 ---------------- */

  const secs = $derived(fmtSecs(row.ms));
  const out = $derived(row.kind === 'cmd' && everOpen ? outLines(row.out) : { lines: [], cut: 0 });
  // 这一行是在你眼前跑完的：耗时从 0.0s 滚到真数，最后跳一下
  let landed = $state(false);
  let prevSt = untrack(() => row.status);
  $effect(() => {
    const s = row.status;
    if (s === prevSt) return;
    const was = prevSt;
    prevSt = s;
    if (was === 'run' && (s === 'ok' || s === 'fail') && turn.live) landed = true;
    if (was === 'wait' && s !== 'wait') { settleLine(lineEl); sweep(verbEl); }
  });

  function popSecs(node, text) {
    if (!landed || reduced()) { roll(node, text, { instant: true }); return { update(v) { roll(node, v); } }; }
    roll(node, '0.0s', { instant: true });
    requestAnimationFrame(() => {
      roll(node, text);
      anim(node, [{ transform: 'scale(1)' }, { transform: 'scale(1.12)', offset: 0.4 }, { transform: 'scale(1)' }], { dur: 320, delay: 200 });
    });
    return { update(v) { roll(node, v); } };
  }

  // 跑得久的命令（过了 0.8 秒还在跑）自己展开给你看输出，跑完过一会儿自己收起（成功快一点、失败多留一会儿）；
  // 一下就跑完的不弹开——不然每条快命令都是「弹开、0.7 秒后收起」一跳。你点过就听你的
  let auto = false;
  $effect(() => {
    if (row.kind !== 'cmd' || touched || codexPrefs.brief) return;
    const s = row.status;
    if (s === 'run' && turn.live) {
      if (open) return;
      const id = setTimeout(() => { if (!touched && row.status === 'run') { auto = true; open = true; } }, 800);
      return () => clearTimeout(id);
    }
    if (open && auto && (s === 'ok' || s === 'fail')) {
      const id = setTimeout(() => { if (!touched) { auto = false; open = false; } }, s === 'ok' ? 900 : 1600);
      return () => clearTimeout(id);
    }
  });

  function toggleDetail() {
    touched = true;
    open = !open;
    onDetail?.(open);
  }
  function toggle(e) {
    if (!view?.more || e.target.closest('button, a')) return;
    toggleDetail();
  }
  function onKey(e) {
    if ((e.key === 'Enter' || e.key === ' ') && view?.more && e.target === e.currentTarget) { e.preventDefault(); toggleDetail(); }
  }

  // 输出小窗口：贴着底部跟着滚；你往上翻了就停在那里
  let scr = $state(null);
  let stick = true;
  let fadeTop = $state(false);
  $effect(() => {
    out.lines.length;
    row.out;
    if (scr && stick) scr.scrollTop = scr.scrollHeight;
  });
  function onScr() {
    stick = scr.scrollHeight - scr.scrollTop - scr.clientHeight < 8;
    fadeTop = scr.scrollTop > 2;
  }

  let copied = $state(false);
  async function copyOut() {
    if (await copyToClipboard(String(row.out || ''))) { copied = true; setTimeout(() => { copied = false; }, 900); }
  }

  const termState = $derived(
    st === 'run' ? t('运行中') : st === 'ok' ? t('成功') : st === 'fail' ? (row.exit != null ? t('退出码 {n}', { n: row.exit }) : t('失败'))
      : st === 'stop' ? t('已停止') : '',
  );

  /* ---------------- 进出场 ---------------- */

  function enter(node) {
    node.dataset.item = row.itemId || row.id || '';
    if (!fresh) return;
    if (row.kind === 'compact') {
      if (!reduced()) anim(node, [{ opacity: 0, letterSpacing: '.3em' }, { opacity: 1, letterSpacing: '0' }], { dur: 520 });
      return;
    }
    grow(node, row.kind === 'steer' ? { dur: 380 } : {});
    sweep(node.querySelector('.row-txt .v'));
  }

  /* ---------------- 链接、预览 ---------------- */

  // 只有绝对路径能交给产物接口（相对路径不知道相对谁），相对的就只列出来
  const ABS = /^([A-Za-z]:[\\/]|\/)/;
  const mdLink = (e) => codexMdClick(e, sid);

  /* ---------------- 会话协作 ---------------- */

  // 转来的消息、回报、回执（row.relay）：四个分页同一张往来卡（components/collab/inpage/RelayCard，条目是 turns.js 的 relayRow 换算好的
  // row.items），正文走这一页的 Markdown。卡上点了本页的线程照常打开（还没进列表的也打得开，顺手刷新列表），别家的由卡自己跳过去。
  // 拉取请求的检查结果不是往来卡（items 为空）：照原来的框画。
  const dark = $derived(ui.theme !== 'light');
  function openOwn(id) {
    if (!id) return;
    codex.drawer = false;
    openThread(id);
    if (!codex.sessions.some((s) => s.id === id)) refreshSessions();
  }
  // 会话协作工具那一行联系的会话：认得出就可点
  const target = $derived(sessionTargetOf(row, { sid, links: familyLinks('codex') }));
  const openSession = (to) => { if (to?.agent && to.sessionId) openAgentSession({ agent: to.agent, sessionId: to.sessionId }); };
  // 异步提问快捷回复选项：仅在当前轮仍在跑且后面尚未出现用户插话时显示，点击直接插话回复
  const quickOpts = $derived.by(() => {
    if (row.kind !== 'mid' || !turn.live || answered || !Array.isArray(row.questions) || !row.questions.length) return [];
    const seen = new Set();
    const out = [];
    for (const q of row.questions) {
      for (const opt of Array.isArray(q?.options) ? q.options : []) {
        const s = String(opt || '').trim();
        if (s && !seen.has(s)) { seen.add(s); out.push(s); }
      }
    }
    return out;
  });
  let pickedOpt = $state('');
  async function pickAsyncOption(opt) {
    if (!opt || pickedOpt || !turn.live) return;
    pickedOpt = opt;
    const ok = await steer(opt);
    if (!ok) pickedOpt = '';
  }
</script>

{#snippet okMark()}<span class="res ok"><svg viewBox="0 0 14 14"><path d="M3 7.4l2.6 2.5L11 4.4" /></svg></span>{/snippet}
{#snippet badMark()}<span class="res bad"><svg viewBox="0 0 14 14"><path d="M4 4l6 6M10 4l-6 6" /></svg></span>{/snippet}
{#snippet spin()}<svg class="spin" viewBox="0 0 14 14"><circle cx="7" cy="7" r="5.2" /></svg>{/snippet}
{#snippet stopped()}<Icon name="pause" size={14} /><span>{t('已停止')}</span>{/snippet}

{#if row.kind === 'say'}
  <div class="row" use:enter>
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="note-p md sel-text" use:streamFade={{ live: turn.live }} use:codexImages={sid} onclick={mdLink}>{@html turn.live ? renderStreamingMarkdown(row.text) : renderMarkdown(row.text)}</div>
  </div>
{:else if row.kind === 'mid'}
  <div class="row mid-row" use:enter>
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="md mid-msg sel-text" use:streamFade={{ live: turn.live }} use:codexImages={sid} onclick={mdLink}>{@html turn.live ? renderStreamingMarkdown(row.text) : renderMarkdown(row.text)}</div>
    {#if quickOpts.length}
      <div class="mid-opts">
        {#each quickOpts as opt (opt)}
          <button type="button" class="mid-opt sq" disabled={!!pickedOpt} onclick={() => pickAsyncOption(opt)}>{opt}</button>
        {/each}
      </div>
    {/if}
  </div>
{:else if row.kind === 'steer'}
  {#if row.relay && row.items?.length}
    <div class="row relay-cards sel-text" use:enter>
      {#each row.items as item, i (i)}
        <RelayCard {item} agent="codex" sessionId={sid} {dark} md={renderMarkdown} onopen={openOwn} />
      {/each}
    </div>
  {:else if row.relay}
    {@const head = relayHeadParts({ kind: row.rk, from: null }, t('转来'))}
    <!-- 拉取请求的检查结果：原来的框，结构、文字、样式都不动 -->
    <div class="row" use:enter>
      <div class="relay sq">
        <div class="hd">
          <Icon name="msg" class="mi-ico" />
          <span class="rl-h" title={head.full}><span class="rl-lead">{head.lead}</span>{#if head.title}<span class="rl-ti">{head.title}</span>{/if}</span>
        </div>
        {#if row.text}<p class="sel-text">{row.text}</p>{/if}
      </div>
    </div>
  {:else}
    <div class="row steer-row" use:enter>
      <div class="steer-in">
        {#if row.attachments?.length}<UserAttachments attachments={row.attachments} {sid} {openOwn} compact />{/if}
        {#if row.text}<div class="msg-steer sq sel-text" class:pending={row.pending} class:failed={!!row.failed} title={row.pending ? t('正在发送…') : undefined}>{row.text}</div>{/if}
        {#if row.failed}<div class="steer-fail sel-text">{t('插话失败')} · {row.failed}</div>{/if}
      </div>
    </div>
  {/if}
{:else if row.kind === 'compact'}
  <div class="row" use:enter><div class="divider">{t('已压缩上下文')}</div></div>
{:else if row.kind === 'note'}
  {#if row.code === 'rerouted'}
    <div class="row nrow" use:enter>
      <div class="note sq">
        <span class="n-ico"><Icon name="model" /></span>
        <div class="n-txt">
          {#each fillParts(t('{from} 暂不可用，本轮已改用 {to}'), { from: modelName(row.data?.from), to: modelName(row.data?.to) }) as p}{#if p.key}<b>{p.text}</b>{:else}{p.text}{/if}{/each}
        </div>
      </div>
    </div>
  {:else if row.code === 'warning'}
    {@const msg = String(row.data?.message || '')}
    <div class="row nrow" use:enter>
      <div class="note sq" class:raw-open={rawOpen}>
        <span class="n-ico"><Icon name="warn" /></span>
        <div class="n-txt sel-text"><b>{t('Codex 警告')}</b> {firstLine(msg)}{#if isMultiline(msg)}<div class="raw">{msg}</div>{/if}</div>
        {#if isMultiline(msg)}<div class="n-act"><button class="tbtn" onclick={() => { rawOpen = !rawOpen; }}>{rawOpen ? t('收起') : t('展开')}</button></div>{/if}
      </div>
    </div>
  {:else if row.code === 'switch'}
    <div class="row" use:enter>
      <div class="row-line">
        <span class="row-ico"><Icon name="swap" /></span>
        <span class="row-txt"><span class="v">{switchText(row.data, switchTo)}</span></span>
      </div>
    </div>
  {:else if row.code === 'continued'}
    <div class="row" use:enter>
      <div class="row-line">
        <span class="row-ico"><Icon name="play" /></span>
        <span class="row-txt"><span class="v">{t('已从中断处继续')}</span></span>
      </div>
    </div>
  {:else if row.code === 'answered'}
    <div class="row" use:enter>
      <div class="row-line">
        <span class="row-ico"><Icon name="msg" /></span>
        <span class="row-txt" title={row.data?.question || undefined}>
          {#if row.data?.cancelled}<span class="v">{t('未回答此问题')}</span>
          {:else}<span class="v">{t('已回答')}</span> <span class="o">{row.data?.secret ? '••••' : (row.data?.picked || []).join(t('、'))}</span>{/if}
        </span>
      </div>
    </div>
  {:else if row.code === 'review' && reviewNote && !reviewNote.hide}
    <div class="row" class:x={!!reviewNote.reason && reviewNote.reason.length > 60} class:open use:enter>
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="row-line" bind:this={lineEl} onclick={() => { if (reviewNote.reason?.length > 60) open = !open; }} onkeydown={onKey} role={reviewNote.reason?.length > 60 ? 'button' : undefined} tabindex={reviewNote.reason?.length > 60 ? 0 : undefined}>
        <span class="row-ico"><Icon name="eye" /></span>
        <span class="row-txt">
          <span class="v" bind:this={verbEl}>{reviewNote.running ? t('自动审查中') : reviewNote.verdict === 'allow' ? t('自动审查：已允许') : reviewNote.verdict === 'deny' ? t('自动审查：已拦截') : t('自动审查已完成')}</span>
          {#if reviewNote.reason}<span class="o dim">{reviewNote.reason}</span>{/if}
        </span>
        <span class="row-meta">{#if reviewNote.running}{@render spin()}{/if}</span>
        {#if reviewNote.reason?.length > 60}<Icon name="chev" class="row-chev" />{/if}
      </div>
      {#if reviewNote.reason?.length > 60}<div class="row-more"><div><div class="inner"><p class="plain sel-text">{reviewNote.reason}</p></div></div></div>{/if}
    </div>
  {/if}
{:else if view}
  <div class="row" class:x={view.more} class:open={open && view.more} class:wait={st === 'wait'} bind:this={el} use:enter>
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="row-line" bind:this={lineEl} onclick={toggle} onkeydown={onKey} role={view.more ? 'button' : undefined} tabindex={view.more ? 0 : undefined} aria-expanded={view.more ? open : undefined}>
      <span class="row-ico" class:sonar={st === 'wait'}><Icon name={view.ico} /></span>
      <span class="row-txt" title={view.title || undefined}>
        <span class="v" class:shimmer={view.shimmer} bind:this={verbEl}>{view.verb}</span>
        {#if view.pre}<span class="dim">{view.pre}</span>{/if}
        {#if view.roll}<span class="o roll" use:rolled={view.obj}></span>{:else if view.obj}<span class="o" class:mono={view.mono}>{view.obj}</span>{/if}
        {#if view.post}<span class="dim">{view.post}</span>{/if}
        {#if view.tag}<span class="tag">· {view.tag}</span>{/if}
      </span>
      <span class="row-meta">
        {#if row.kind === 'cmd'}
          {#if st === 'run'}{@render spin()}
          {:else if st === 'ok'}{@render okMark()}<span>{t('成功')}</span>{#if secs}<span class="roll secs" use:popSecs={secs}></span>{/if}
          {:else if st === 'fail'}{@render badMark()}<span class="bad">{row.exit != null ? t('退出码 {n}', { n: row.exit }) : t('失败')}</span>{#if secs}<span class="roll secs" use:popSecs={secs}></span>{/if}
          {:else if st === 'stop'}{@render stopped()}
          {/if}
        {:else if row.kind === 'edit'}
          {#if st === 'stop'}{@render stopped()}
          {:else if st !== 'deny'}
            {@const a = (row.files || []).reduce((s, f) => s + f.a, 0)}
            {@const d = (row.files || []).reduce((s, f) => s + f.d, 0)}
            <span class="a roll" use:rolled={'+' + a}></span><span class="d roll" use:rolled={'−' + d}></span>
          {/if}
        {:else if row.kind === 'agent'}
          {#if st === 'run'}{@render spin()}
          {:else if st === 'ok'}{@render okMark()}<span>{t('完成')}</span>
          {:else if st === 'fail'}{@render badMark()}<span class="bad">{t('失败')}</span>
          {:else if st === 'stop'}{@render stopped()}{/if}
          {#if agents.length === 1}<button class="lnk" onclick={() => openAgent(agents[0].id)}>{t('查看过程')}</button>{/if}
        {:else if row.kind === 'tool' || row.kind === 'mcp' || row.kind === 'web' || row.kind === 'explore'}
          {#if st === 'run'}{@render spin()}
          {:else if st === 'fail'}{@render badMark()}<span class="bad">{t('失败')}</span>
          {:else if st === 'stop'}{@render stopped()}
          {:else}
            {#if view.link}<button class="lnk" onclick={() => openCodexDock(view.link.view)}>{view.link.label}</button>{/if}
            {#if target}<button class="lnk" onclick={() => openSession(target)}>{t('打开会话')}</button>{/if}
            {#if row.kind === 'tool' && secs}<span>{secs}</span>{/if}
          {/if}
        {:else if row.kind === 'image' && st === 'run' && turn.live}{@render spin()}
        {/if}
      </span>
      {#if view.more}<Icon name="chev" class="row-chev" />{/if}
    </div>
    {#if view.more}
      <div class="row-more"><div><div class="inner">
        {#if everOpen}
          {#if row.kind === 'explore'}
            <div class="files">
              {#each row.items as it}
                {#if it.type === 'read' && ABS.test(it.path || '')}<button class="fl" title={it.path} onclick={() => openCodexFile(sid, it.path)}>{it.path}</button>
                {:else if it.type === 'read'}<span>{it.path || it.name}</span>
                {:else if it.type === 'list'}<span>{(it.path || '.') + '/'}</span>
                {:else}<span>{t('已搜索')} “{it.query}”{it.path ? ' · ' + it.path : ''}</span>{/if}
              {/each}
            </div>
          {:else if row.kind === 'cmd'}
            {#if everOpen}
              <div class="term sq" style:--fade-top={fadeTop ? 1 : 0}>
                <div class="scr sel-text" bind:this={scr} onscroll={onScr}>
                  <div class="ln cmd">$ {row.cmd}</div>
                  {#if out.cut}<div class="ln dim">{t('（已省略前 {n} 行）', { n: out.cut })}</div>{/if}
                  {#each out.lines as ln, i (i)}<div class="ln">{ln}</div>{/each}
                </div>
                <div class="term-foot">
                  <span class="st">{termState}</span>
                  {#if row.cwd}<span class="cwd" title={row.cwd}>{row.cwd}</span>{/if}
                  <span class="grow"></span>
                  {#if row.out}<button class="lnk" onclick={copyOut}>{copied ? t('已复制') : t('复制输出')}</button>{/if}
                </div>
              </div>
            {/if}
          {:else if row.kind === 'edit'}
            <div class="diffs">
              {#each row.files as f}
                {@const dl = diffLines(f.diff, f.type)}
                <div class="diff sq">
                  <div class="hd"><Icon name="file" class="mi-ico" /><b class="mono dpath" title={f.path}>{f.path}</b><span class="grow"></span><span class="a">+{f.a}</span><span class="d">−{f.d}</span></div>
                  <div class="dbody sel-text"><div class="dl">
                    {#each dl.lines as l}
                      <div class="l" class:add={l.s === '+'} class:del={l.s === '-'} class:hunk={l.s === '@'}><span class="n">{l.n ?? ''}</span><span class="s">{l.s === '+' ? '+' : l.s === '-' ? '−' : ''}</span><span class="t">{l.s === '@' ? '⋯' : l.t}</span></div>
                    {/each}
                  </div></div>
                  {#if dl.more}<div class="dmore">{t('另有 {n} 行未显示', { n: dl.more })}</div>{/if}
                </div>
              {/each}
            </div>
          {:else if row.kind === 'agent'}
            <div class="sub-log">
              {#if row.prompt}<div class="ln plain sel-text">{row.prompt}</div>{/if}
              {#each agents.length > 1 ? agents : [] as a (a.id)}
                <button class="lnk sub-open" onclick={() => openAgent(a.id)}>{agentName(a)} ›</button>
              {/each}
            </div>
          {:else if row.kind === 'image'}
            {#if shotBad}<p class="plain">{t('图片加载失败')} · <button class="lnk" onclick={() => (shotBad = false)}>{t('重试')}</button></p>
            {:else}<button class="thumb sq" onclick={() => viewCodexFile(sid, row.path)} title={row.path}><img src={codexArtifactUrl(sid, row.path, { thumb: 'grid' })} alt="" loading="lazy" onerror={shotError} /></button>{/if}
          {:else if row.kind === 'review'}
            <p class="plain sel-text">{row.text}</p>
          {:else if row.kind === 'think'}
            <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
            <div class="think-md sel-text" use:codexImages={sid} onclick={mdLink}>{@html renderMarkdown(row.text)}</div>
          {:else if view.out}
            <pre class="tool-out sel-text">{view.out}</pre>
          {/if}
        {/if}
      </div></div></div>
    {/if}
  </div>
{/if}

<style>
  /* 命令输出：demo 只是演示滚动，这里要真能翻；脚注不能被限高裁掉 */
  .term { max-height: none; }
  .term .scr { max-height: 150px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--fill4) transparent; }
  .term-foot .cwd { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--mono); color: var(--fg4); }
  .term-foot .st { flex: none; }

  /* 等你批准：图标外一圈声纳（和侧栏状态列同一个节奏） */
  .row-ico.sonar::before { content: ""; position: absolute; left: 50%; top: 50%; width: 10px; height: 10px; margin: -5px 0 0 -5px; border-radius: 50%; box-shadow: 0 0 0 1.4px var(--fg); animation: cx-sonar calc(var(--k) * 1.7s) var(--ease-out) infinite; }

  .row-meta :global(svg) { flex: none; }
  .row-meta .lnk { font-size: 12px; }
  .row-meta .roll.secs { display: inline-flex; }

  /* 进度说明：正文小段，比回答小一号、淡一档 */
  .note-p.md { font-size: 13.5px; line-height: 1.6; color: var(--fg2); }
  .note-p.md :global(p) { margin: 0 0 6px; }
  .note-p.md :global(code) { font-size: .9em; }

  .nrow { padding: 3px 0; }
  .note .n-txt { overflow-wrap: anywhere; }

  /* 宽度上限设在外层容器，里层 .msg-steer 用 max-width:100%——否则 flex shrink-to-fit 后 76% 会把短词压扁换行（puck -> pu\nck） */
  .steer-in { display: flex; flex-direction: column; align-items: flex-end; gap: 3px; max-width: min(76%, 500px); }
  .msg-steer { transition: opacity var(--d-3); }
  .msg-steer.pending { opacity: .55; }
  .msg-steer.failed { opacity: .6; }
  .steer-fail { color: var(--fg3); font-size: 12px; }
  .mid-row { display: flex; flex-direction: column; gap: 8px; }
  .mid-msg { margin-top: 2px; }
  .mid-msg :global(a) { color: var(--link); text-decoration: none; }
  .mid-msg :global(a:hover) { text-decoration: underline; text-underline-offset: 3px; }
  .mid-msg :global(pre) { margin: 0 0 12px; padding: 10px 12px; border-radius: 12px; background: var(--term); border: 1px solid var(--line1); overflow-x: auto; font: 12.5px/1.6 var(--mono); }
  .mid-msg :global(pre code) { padding: 0; background: none; font-size: inherit; }
  .mid-msg :global(h1), .mid-msg :global(h2), .mid-msg :global(h3) { margin: 20px 0 8px; font-weight: 600; line-height: 1.35; }
  .mid-msg :global(blockquote) { margin: 0 0 12px; padding-left: 12px; border-left: 2px solid var(--line3); color: var(--fg2); }
  .mid-msg :global(hr) { border: 0; height: 1px; background: var(--line2); margin: 16px 0; }
  .mid-msg :global(table) { border-collapse: collapse; font-size: 13.5px; }
  .mid-msg :global(th), .mid-msg :global(td) { padding: 5px 10px; border-bottom: 1px solid var(--line2); text-align: left; }
  .mid-opts { display: flex; flex-wrap: wrap; gap: 6px; }
  .mid-opt {
    min-height: 30px; padding: 5px 11px; --r: 10px;
    background: var(--fill2); border: 1px solid var(--line2); color: var(--fg); font-size: 13px; line-height: 1.4;
    transition: background-color var(--d-2), border-color var(--d-2), opacity var(--d-2);
  }
  .mid-opt:hover:not(:disabled) { background: var(--fill3); border-color: var(--line3); }
  .mid-opt:disabled { opacity: .45; cursor: default; }
  /* 往来卡：一个条目一张，卡与卡之间留一道缝；离上一条记录的距离同原来那个框 */
  .relay-cards { display: flex; flex-direction: column; gap: 8px; padding-top: 8px; }
  /* 拉取请求的检查结果（原来的框，样式照旧）：抬头一句可截 */
  .relay .rl-h { flex: 0 1 auto; min-width: 0; display: flex; align-items: baseline; }
  .relay .rl-lead { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .relay .rl-ti { flex: 0 1 auto; min-width: 3.2em; margin-left: .3em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .files .fl { color: inherit; font: inherit; border-radius: 4px; }
  .files .fl:hover { color: var(--fg); text-decoration: underline; text-underline-offset: 3px; }

  .diffs { display: flex; flex-direction: column; gap: 8px; }
  .diff .hd .dpath { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; direction: rtl; text-align: left; }
  .diff .hd .a { color: var(--add); } .diff .hd .d { color: var(--del); }
  .dbody { overflow: auto; max-height: 360px; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--fill4) transparent; }
  .dl { display: grid; min-width: 100%; width: max-content; }
  .diff .l.hunk { color: var(--fg4); background: var(--fill1); }
  .diff .l .n, .diff .l .s { -webkit-user-select: none; user-select: none; }
  .dmore { padding: 4px 12px 6px; color: var(--fg3); font: 12px/1.5 var(--font); border-top: 1px solid var(--line1); }

  .sub-log .plain { white-space: pre-wrap; overflow-wrap: anywhere; color: var(--fg2); }
  .sub-open { align-self: flex-start; margin-top: 2px; }

  /* 思考摘要：小一号、淡一档；粗体小标题单独成行 */
  .think-md { color: var(--fg3); font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
  .think-md :global(p) { margin: 0 0 6px; }
  .think-md :global(p:last-child) { margin-bottom: 0; }
  .think-md :global(strong) { font-weight: 500; color: var(--fg2); }
  .think-md :global(code) { font: .9em var(--mono); }

  .plain { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--fg3); font-size: 12.5px; line-height: 1.6; }
  .tool-out { margin: 0; max-height: 240px; overflow: auto; padding: 8px 10px; border-radius: 10px; background: var(--fill2); color: var(--fg2); font: 12px/1.6 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; scrollbar-width: thin; }

  .thumb { display: block; overflow: hidden; --r: 10px; border: 1px solid var(--line2); max-width: 240px; }
  .thumb img { display: block; max-width: 100%; max-height: 180px; object-fit: contain; }

  @container cx (max-width: 640px) {
    .term .scr { max-height: 120px; }
    .term-foot .cwd { display: none; }
  }
</style>
