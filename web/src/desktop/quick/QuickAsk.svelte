<script>
  // Quick Ask —— 全局热键呼出的置顶输入条（桌面壳独有）。
  //
  // 语义定死三条：
  // ① 呼出=一次随手提问，回答【就地浮出】，需要完整上下文再「在主窗打开」升级；
  // ② Esc / 点到别处收起【不等于停止】——sse.js 的 abort 只断本地连接，服务端那一轮
  //    继续跑（缓冲还在），下次呼出或去主窗都能接上；
  // ③ 连着问=续聊同一个会话，「新话题」才另起一轮。
  //
  // 这条输入条同时是命令面板的系统级入口（lib/palette，和主窗口 Ctrl+K 同一个模型）：边打边在下面列出
  // 会话、命令、设置、文件，回车就做；原地做得完的（批准、停止、改设置、执行操作）在这里做完，
  // 要去分页 / 设置 / 工作空间的交给主窗口（palette.relay → quick.escalate → 主窗口的 lib/palette/relay.js）。
  // 没有匹配、或选中的是「发给 Claude」那一行时，回车还是原来的就地回答。
  import { onMount, tick, untrack } from 'svelte';
  import { palette } from '../../lib/palette.svelte.js';
  import { SCOPES } from '../../lib/palette/view.js';
  import { actionsOf } from '../../lib/palette/actions.js';
  import Row from '../../components/palette/Row.svelte';
  import Pi from '../../components/palette/Pi.svelte';
  import { api } from '../../lib/api.js';
  import { ui, applyMe } from '../../lib/state.svelte.js';
  import { busStart, busStop } from '../../lib/bus.js';
  import { initCollab } from '../../lib/collab/hub.svelte.js';
  import '../../components/ios27/ink.css';
  import '../../components/collab/tokens.css';
  import { startChat } from '../../lib/sse.js';
  import { renderMarkdown, streamBlocks } from '../../lib/md.js';
  import { t, tc, tr } from '../../lib/i18n.js';

  const desktop = typeof window !== 'undefined' ? window.BridgeDesktop : null;
  // 窗口标题（任务栏 / Alt+Tab 里看得到）：quick.html 里写死的是中文，英文界面在这里改写
  if (typeof document !== 'undefined') document.title = t('快速提问');

  let input = $state('');
  let sessionId = $state('');
  let status = $state('idle');        // idle | running | done | error
  let note = $state('');              // 「思考中」「正在用 Bash」这类一行状态
  let answer = $state({ md: '' });    // streamBlocks 的 memo 挂在这个对象上；换轮=换对象
  let errorText = $state('');
  let waitingAnswer = $state(false);  // 这一轮卡在 AskUserQuestion 上（浮窗答不了，得去主窗）
  let handle = null;

  let box;   // 根元素，量高度用
  let ta;    // 输入框

  const hasBody = $derived(Boolean(answer.md || note || errorText || status === 'running'));

  // —— 面板 ——
  const m = palette;
  const dark = $derived(ui.theme !== 'light');
  // 在找东西（打了字、进了某个范围、在分步填参数）时下面是结果；空着时只在有「待处理 / 运行中」时列出来，并且让位给上一轮的回答
  const typing = $derived(m.open && Boolean(m.flow || m.scope !== 'all' || m.text.trim()));
  const listing = $derived(m.open && (typing || (!hasBody && m.flat.length > 0)));
  const scopeCh = $derived(SCOPES.find((s) => s.id === m.scope)?.ch || '');
  const rows = $derived.by(() => { let i = 0; return m.view.groups.map((g) => ({ id: g.id, label: g.label, rows: g.items.map((it) => ({ it, i: i++ })) })); });
  const acts = $derived(listing && m.cur ? actionsOf(m, m.cur) : []);
  const second = $derived(acts.find((a) => a.keys === 'Ctrl ↵') || null);
  // 这一行回车是「就地回答」：发给 agent 的那一行、解析不出操作的一句话
  const answers = (it) => !it || it.kind === 'ask' || (it.kind === 'nl' && m.nl?.phase !== 'plan');
  const placeholder = $derived(m.flow ? (m.param?.hint || m.param?.label || '') : t('问点什么，或搜索会话、命令、设置'));
  const mutate = (fn) => fn();
  let resEl = $state(null);

  // 输入框的内容以模型为准（开头的范围前缀会被它收走）
  $effect(() => { const v = m.text; untrack(() => { if (input !== v) { input = v; tick().then(autoGrow); } }); });
  $effect(() => { m.hi; tick().then(() => resEl?.querySelector('[data-on]')?.scrollIntoView({ block: 'nearest' })); });
  function onInput() { m.setText(ta.value); if (ta.value !== m.text) ta.value = m.text; autoGrow(); }
  function pick(it, i) {
    m.hi = i;
    if (answers(it) && !m.flow) { submit(); return; }
    m.run(it);
    ta?.focus();
  }

  function reset(keepSession = true) {
    if (handle) { try { handle.stop(); } catch {} handle = null; }
    answer = { md: '' };
    note = '';
    errorText = '';
    waitingAnswer = false;
    status = 'idle';
    if (!keepSession) sessionId = '';
  }

  function onEvent(ev) {
    if (!ev) return;
    if (ev.sessionId) sessionId = ev.sessionId;
    switch (ev.type) {
      // 重连后 /api/attach 会从头重放整个缓冲，不清就渲染两遍（同 chat.svelte.js 的规矩）。
      case 'attach': answer = { md: '' }; note = ''; break;
      case 'session': break;
      case 'text': answer.md += ev.text || ''; note = ''; break;
      case 'thinking': if (!answer.md) note = t('思考中…'); break;
      case 'tool': note = ev.name ? t('正在用 {tool}', { tool: ev.name }) : t('正在用 工具'); break;
      case 'question':
      case 'offer':   // 「新会话还是在这里做」的卡（sessions MCP，调用阻塞等答）同理
        // 选择题在这条窄浮窗里答不好（选项可能很长）——交给主窗，这里只把路指出来。
        waitingAnswer = true;
        note = t('它问了你一个问题，去主窗回答');
        break;
      // 逐次工具审批 / 计划审批（lib/permissions.svelte.js）：同样去主窗处理；别处批完了就收起提示
      case 'perm_request': case 'plan_request': waitingAnswer = true; note = t('有待批准的操作，请到主窗口处理'); break;
      case 'perm_answer': case 'plan_answer': waitingAnswer = false; note = ''; break;
      case 'error': status = 'error'; errorText = ev.message || ev.title || t('出错了'); note = ''; break;
      case 'done':
        if (!answer.md && ev.result) answer.md += ev.result;
        status = 'done';
        note = '';
        break;
    }
  }

  function submit() {
    const text = input.trim();
    if (!text || status === 'running') return;
    m.clearInput();
    m.receipt = null;
    input = '';
    reset(true);
    status = 'running';
    const params = { message: text, agent: 'claude', client: 'web' };
    if (sessionId) params.sessionId = sessionId;
    handle = startChat(params, {
      onEvent,
      onError: (e) => {
        status = 'error';
        errorText = e?.status === 401 ? t('需要登录') : (e?.message || t('连接中断，请重试'));
      },
      onClose: () => { if (status === 'running') status = 'done'; },
      onReconnecting: () => { note = t('重连中…'); },
    });
  }

  function stopTurn() {
    if (handle) { try { handle.stop(); } catch {} handle = null; }
    status = 'done';
    note = '';
  }

  // 「在主窗打开」：先断本地直播（服务端那一轮不受影响），再让主窗接手同一个会话，
  // 免得两个窗口同时挂在一条流上。
  function escalate() {
    if (handle) { try { handle.stop(); } catch {} handle = null; }
    desktop?.quick?.escalate?.(sessionId || '');
  }

  function onKeydown(e) {
    // Esc：先退出正在找的东西，空了才收起窗口
    if (e.key === 'Escape') { e.preventDefault(); if (typing) m.key(e); else desktop?.quick?.close?.(); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      const it = listing ? m.cur : null;
      if (m.flow) { if (it) m.enter(false); return; }
      if (answers(it)) submit(); else m.enter(e.ctrlKey || e.metaKey);
      return;
    }
    if (!listing && !m.receipt) return;
    // 上下选、空着退格退范围、Ctrl+Z 撤销；Tab 留给焦点（这里没有第二列）
    if (e.key === 'Tab' || e.key === 'ArrowRight' || e.key === 'ArrowLeft') return;
    if (m.key(e)) e.preventDefault();
  }

  // 输入框自增高（最多五行），高度变化由下面的 ResizeObserver 一并报给主进程。
  function autoGrow() {
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(120, ta.scrollHeight) + 'px';
  }

  // 窗口高度跟着内容走：主进程按 clamp 收窄到 [输入条, 620]。上报的是「卡片 + 四周那圈
  // 透明留白」——留白是投影的画布，少算一像素投影就会被窗口边缘切出硬边（见下面的 CSS 注释）。
  // 留白值只写在 CSS 里，这里现读现算，免得两边各写一个数悄悄对不上。
  function reportHeight() {
    if (!box) return;
    const pad = parseFloat(getComputedStyle(box.parentElement).paddingTop) || 0;
    desktop?.quick?.resize?.(Math.ceil(box.getBoundingClientRect().height + pad * 2));
  }

  onMount(() => {
    autoGrow();
    const ro = new ResizeObserver(reportHeight);
    ro.observe(box);
    // 面板要知道是谁（哪几家开着）、要总线推来的会话状态；这两样主窗口由 App 起，这里自己起。
    // 没登录就什么都不列，输入条照旧。总线只在窗口露着的时候连。
    m.relay = (msg) => { desktop?.quick?.escalate?.(JSON.stringify(msg), 'palette'); };
    const wake = () => { try { busStart(); } catch {} if (!m.open) { m.show({ sys: true }); m.narrow = true; } else m.reloadSessions(); };
    (async () => {
      try { applyMe(await api.auth()); } catch (e) { if (e?.status === 401 && e?.body && typeof e.body === 'object') applyMe(e.body); }
      try { initCollab(); } catch {}
      wake();
    })();
    const offHide = desktop?.quick?.onHide?.(() => { try { busStop(); } catch {} });
    // 每次呼出：聚焦并全选（接着上一句改词，或直接覆盖着打新的）。
    const offShow = desktop?.quick?.onShow?.(async () => {
      await tick();
      // 收起时主进程把窗口压回了输入条那么高，而卡片高度没变过 → ResizeObserver 不会再响，
      // 带着上一轮回答再呼出就会被切掉半截。所以每次呼出都补报一次当前高度。
      reportHeight();
      wake();
      ta?.focus();
      ta?.select();
    });
    return () => { ro.disconnect(); offShow?.(); offHide?.(); };
  });
</script>

<svelte:window onkeydown={onKeydown} />

<div class="qa i27ink collab-ink" class:dark bind:this={box}>
  <div class="bar">
    {#if m.flow}<span class="lead"><Pi name={m.flow.cmd.icon || 'cmd'} size={18} /></span>
    {:else if scopeCh}<b class="lead ch">{scopeCh}</b>
    {:else}<span class="dot" class:run={status === 'running'} class:err={status === 'error'}></span>{/if}
    {#if m.flow}
      <span class="chips">
        <span class="chip head">{m.flow.cmd.label}</span>
        {#each m.flow.cmd.params.slice(0, m.flow.step) as p (p.id)}<span class="chip">{m.flow.shown[p.id]?.label}</span>{/each}
      </span>
    {/if}
    <textarea
      bind:this={ta}
      bind:value={input}
      oninput={onInput}
      rows="1"
      {placeholder}
      spellcheck="false"
    ></textarea>
    {#if status === 'running'}
      <button class="act" onclick={stopTurn} title={t('停止这一轮')}>{t('停止')}</button>
    {:else}
      <button class="act" onclick={submit} disabled={!input.trim()} title={t('发送（Enter）')}>{t('发送')}</button>
    {/if}
  </div>

  {#if listing}
    <div class="res" role="listbox" aria-label={t('结果')} bind:this={resEl}>
      {#each rows as g (g.id)}
        <div class="gh">{g.label}</div>
        {#each g.rows as { it, i } (it.key)}
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <div class="row" class:more={it.kind === 'more'} data-on={i === m.hi ? '' : undefined} role="option" tabindex="-1" aria-selected={i === m.hi}
            onpointermove={() => { if (m.hi !== i) m.hi = i; }} onclick={() => pick(it, i)}>
            <Row {it} {m} {dark} sel={i === m.hi} {mutate} />
          </div>
        {/each}
      {/each}
      {#if m.view.hint}<div class="none">{m.view.hint}</div>{/if}
    </div>
  {/if}
  {#if listing || m.receipt}
    <div class="foot">
      {#if m.receipt}
        <span class="rc" class:bad={m.receipt.err}><Pi name={m.receipt.err ? 'warn' : 'check'} size={14} sw={1.8} /><span class="rct">{m.receipt.text}</span></span>
        {#if m.receipt.undo}<button class="link" onclick={() => m.undo()}>{t('撤销')}</button>{/if}
        {#if m.receipt.open}<button class="link" onclick={() => m.openReceipt()}>{t('打开')}</button>{/if}
      {/if}
      <span class="spacer"></span>
      {#if listing && m.cur}
        {#if second}<span class="hint"><kbd>Ctrl ↵</kbd>{second.label}</span>{/if}
        <span class="hint"><kbd>↵</kbd>{answers(m.cur) && !m.flow ? t('就地回答') : acts[0]?.label || ''}</span>
      {/if}
    </div>
  {:else if hasBody}
    <div class="body">
      {#if note}<div class="note">{note}</div>{/if}
      {#if answer.md}
        <div class="answer sel-text">
          {#each streamBlocks(answer, answer.md) as blk}{@html renderMarkdown(blk)}{/each}
        </div>
      {/if}
      {#if errorText}<div class="err">{tr(errorText)}</div>{/if}
    </div>
    <div class="foot">
      <button class="link" class:hot={waitingAnswer} onclick={escalate}>
        {waitingAnswer ? t('去主窗回答 →') : t('在主窗打开 →')}
      </button>
      {#if sessionId}
        <button class="link" onclick={() => reset(false)}>{tc('claude', '新话题')}</button>
      {/if}
      <span class="spacer"></span>
      <span class="hint">{t('Esc 收起，这一轮继续在后台跑')}</span>
    </div>
  {/if}
</div>

<style>
  /* 透明窗口：body 的不透明底色（app.css 里的 var(--bg)）必须让位给圆角卡片本身，
     否则整块矩形会连同阴影区一起画成实心。 */
  :global(html), :global(body) { background: transparent !important; overflow: hidden; }
  /* app.css 给 #app 定的 height:100% + flex 是整页应用的骨架，搬到这个浮窗上是有害的：
     .qa 成了 flex item，窗口比内容矮时会被 shrink 压扁 → ResizeObserver 量到的是
     "压扁后"的高度 → 上报的目标高度永远等于当前高度 → 窗口再也长不起来（实测有回答
     时窗口仍停在 92px）。浮窗要的是内容撑开高度，所以退回 block。 */
  /* 卡片四周这圈透明留白【就是投影唯一的画布】：窗口只有「卡片 + 这圈留白」那么大，
     投影铺得比留白远，多出来的部分就被窗口矩形一刀切齐——浅色桌面上那是一块边缘锐利的
     灰方块（原来 12px 留白配 48px 模糊的投影，四边都被切在 alpha 19~36 上）。
     改这个数不用改 JS（上报高度现读 padding），但 main.cjs 的 QUICK_MIN_HEIGHT 要跟着走。 */
  :global(#app) { padding: 24px; display: block; height: auto; }

  .qa {
    border-radius: 18px;
    background: color-mix(in srgb, var(--card) 92%, transparent);
    -webkit-backdrop-filter: blur(30px) saturate(1.1);
    backdrop-filter: blur(30px) saturate(1.1);
    /* 投影的扩散范围必须 ≤ 上面那圈 24px：左右 = blur 18，上 = blur - y = 12，
       下 = blur + y = 24。这样最外圈才能自然衰减到全透明，不留硬边。 */
    box-shadow:
      0 6px 18px rgba(0, 0, 0, .34),
      0 2px 6px rgba(0, 0, 0, .18),
      0 0 0 .5px var(--divider);
    overflow: hidden;
  }

  .bar { display: flex; align-items: flex-start; gap: 10px; padding: 14px 14px 14px 16px; }
  /* 范围前缀 / 正在填的命令：占的是状态点的位置 */
  .lead { flex: none; width: 18px; height: 22px; display: grid; place-items: center; color: var(--muted); }
  .lead.ch { font-family: var(--cv-mono, ui-monospace, Consolas, monospace); font-size: 16px; line-height: 22px; font-weight: 600; color: var(--text); text-align: center; }
  .chips { flex: 0 1 auto; display: flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; }
  .chip { flex: 0 1 auto; min-width: 0; height: 24px; padding: 0 10px; border-radius: 12px; background: var(--hover); font-size: 13px; line-height: 24px; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 180px; }
  .chip.head { flex: none; background: var(--text); color: var(--bg); font-weight: 600; }

  /* 结果：行的内容是面板那一份（components/palette/Row.svelte），这里只有壳 */
  .res { max-height: 404px; overflow-y: auto; padding: 0 8px 6px; border-top: 1px solid var(--divider); scrollbar-width: thin; }
  .gh { padding: 10px 10px 4px; font-size: 12px; line-height: 16px; font-weight: 600; letter-spacing: .02em; color: var(--muted); }
  .row { display: flex; align-items: center; gap: 12px; min-height: 44px; padding: 7px 10px; border-radius: 12px; cursor: pointer; outline: 0; }
  .row.more { min-height: 34px; padding-top: 4px; padding-bottom: 4px; }
  .row[data-on] { background: var(--hover); }
  .none { padding: 14px 10px; font-size: 13px; color: var(--muted); }
  .rc { display: inline-flex; align-items: center; gap: 6px; min-width: 0; font-size: 12.5px; color: var(--text); }
  .rc.bad { color: var(--crit); }
  .rct { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; max-width: 360px; }
  .hint kbd { font-family: var(--cv-mono, ui-monospace, Consolas, monospace); font-size: 11px; margin-right: 5px; }
  .dot {
    width: 8px; height: 8px; margin-top: 7px; border-radius: 50%; flex: none;
    background: var(--muted); opacity: .5; transition: background-color .2s ease, opacity .2s ease;
  }
  .dot.run { background: var(--coral); opacity: 1; animation: pulse 1.3s ease-in-out infinite; }
  .dot.err { background: var(--crit); opacity: 1; }
  @keyframes pulse { 50% { opacity: .35; } }

  textarea {
    flex: 1; min-width: 0; resize: none; border: none; outline: none; background: none;
    color: var(--text); font: inherit; font-size: 15px; line-height: 1.5;
    max-height: 120px; overflow-y: auto;
  }
  textarea::placeholder { color: var(--muted); }

  .act {
    flex: none; padding: 5px 12px; border-radius: 999px; font-size: 13px;
    background: var(--hover); color: var(--text); transition: background-color .15s ease, opacity .15s ease;
  }
  .act:hover:not(:disabled) { background: var(--hover-strong); }
  .act:disabled { opacity: .4; cursor: default; }

  .body { max-height: 420px; overflow-y: auto; padding: 0 16px 12px; }
  .note { color: var(--muted); font-size: 13px; padding: 2px 0 8px; }
  .err { color: var(--crit); font-size: 13px; padding: 4px 0; }

  .answer { color: var(--text); font-size: 14.5px; line-height: 1.68; }
  /* markdown 由 md.js 渲染成 HTML 塞进来，选择器必须 :global 才不会被编译器剪掉 */
  .answer :global(p) { margin: 0 0 .7em; }
  .answer :global(p:last-child) { margin-bottom: 0; }
  .answer :global(ul), .answer :global(ol) { margin: 0 0 .7em; padding-left: 1.4em; }
  .answer :global(li) { margin: .2em 0; }
  .answer :global(h1), .answer :global(h2), .answer :global(h3) { font-size: 1.05em; margin: .9em 0 .4em; }
  .answer :global(code) {
    font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: .88em;
    background: var(--hover); padding: .12em .35em; border-radius: 5px;
  }
  .answer :global(pre) {
    background: var(--hover); padding: 10px 12px; border-radius: 10px;
    overflow-x: auto; margin: 0 0 .7em;
  }
  .answer :global(pre code) { background: none; padding: 0; }
  .answer :global(blockquote) {
    border-left: 2px solid var(--divider); padding-left: .8em; color: var(--serif); margin: 0 0 .7em;
  }
  .answer :global(a) { color: var(--coral); }
  .answer :global(table) { border-collapse: collapse; margin: 0 0 .7em; font-size: .92em; }
  .answer :global(th), .answer :global(td) { border: 1px solid var(--divider); padding: .3em .6em; }

  .foot {
    display: flex; align-items: center; gap: 14px;
    padding: 9px 16px; border-top: 1px solid var(--divider);
  }
  .link { font-size: 12.5px; color: var(--muted); transition: color .15s ease; }
  .link:hover { color: var(--text); }
  .link.hot { color: var(--coral); }
  .spacer { flex: 1; }
  .hint { font-size: 11.5px; color: var(--muted); opacity: .7; }
</style>
