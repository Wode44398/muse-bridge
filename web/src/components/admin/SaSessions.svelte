<script>
  // 会话 / 续聊：左=用户，中=该用户会话，右=消息预览 + 代发续聊（SSE 直播）。
  // admin 自己走 /api/sessions + /api/chat；其他用户走 /api/admin/user/*（身份注入见后端）。
  import { api } from '../../lib/api.js';
  import { authHeaders } from '../../lib/api.js';
  import { apiUrl } from '../../lib/server.js';
  import { untrack } from 'svelte';
  import { sa, fmtAgo, genRunning, loadActive, saConfirm, saToast, pumpSSE } from '../../lib/serverAdmin.svelte.js';
  import { t, tc, tr } from '../../lib/i18n.js';
  import { createDrafts, memberKey } from './proxyDrafts.js';

  const drafts = createDrafts();
  let uid = $state('admin');       // 当前对象的不变键（memberKey），登录名改了也不会指到别人
  let sessions = $state([]);
  let cur = $state(null);          // 当前会话 id
  let msgs = $state([]);           // [{role:'user'|'asst', text}]
  let loadingList = $state(true);
  let loadingThread = $state(false);
  let input = $state('');
  let busy = $state(false);
  let question = $state(null);     // AskUserQuestion: { qid, questions, picks:[] }；「新会话还是在这里做」的卡：{ qid, offer:true, title }
  let threadEl = $state(null);
  let run = null;                  // 正在接收的流 { ctrl }；切换对象或会话后置空，旧流的回调据此作废
  let listSeq = 0, threadSeq = 0;  // 只认最后一次读取，迟到的响应丢弃

  const userList = $derived([{ name: 'admin' }, ...sa.users]);
  // 这个成员允许了管理员什么（S2-7）：没允许看内容就不读正文，没允许协助就不让代发（服务端也拦，这里只是不白点）
  const target = $derived(userList.find((u) => memberKey(u) === uid) || null);
  const user = $derived(target?.name || '');
  // 发给接口的一律是账号 id：名单没刷新时登录名可能已经换了人，接口两种都认
  const ref = $derived(target?.id || user);
  const access = $derived(user === 'admin' ? { view: true, assist: true } : (target?.adminAccess || {}));
  let denied = $state('');            // 读正文被拒的原因（服务端 403 code:'consent'）

  $effect(() => { sa.tick; uid; loadSessions(); });

  async function loadSessions() {
    const seq = ++listSeq;
    if (!user) { sessions = []; loadingList = false; return; }
    loadingList = true;
    let list = [];
    try {
      const d = user === 'admin'
        ? await api.get('/api/sessions')
        : await api.get('/api/admin/user/sessions?name=' + encodeURIComponent(ref));
      list = d?.sessions || [];
    } catch {}
    if (seq !== listSeq) return;
    sessions = list; loadingList = false;
  }
  // 断开当前的流：只是不再接收，服务端的这一轮照常完成，结果留在原会话里
  function detach() {
    const r = run; run = null; busy = false;
    try { r?.ctrl.abort(); } catch {}
  }
  function leave() { drafts.put(uid, cur, input); detach(); }
  function enter(sid) {
    cur = sid; msgs = []; question = null; denied = '';
    input = drafts.take(uid, sid);
    threadSeq++; loadingThread = false;
    if (sid) { loadThread(sid); loadActive(); }
  }
  // 断开接收后服务端那一轮照常跑，切回来只读得到历史：标出它还在跑，跑完再读一次。成员键与活跃列表的 key 是同一个写法
  const running = $derived(!busy && genRunning(sa.gens, uid, cur));
  let watched = null;
  $effect(() => {
    const on = running, sid = cur;
    untrack(() => {
      const was = watched;
      watched = on ? sid : null;
      if (!on && was && was === sid && !busy) loadThread(sid);
    });
  });
  function pickUser(key) {
    if (key === uid) return;
    leave();
    uid = key;
    enter(drafts.resume(key));
  }
  function openSession(id) {
    if (id === cur && busy) return;
    leave(); enter(id);
  }
  async function loadThread(id) {
    const seq = threadSeq;
    loadingThread = true;
    let list = [], err = null;
    try {
      const d = user === 'admin'
        ? await api.get('/api/session?id=' + encodeURIComponent(id))
        : await api.get('/api/admin/user/session?name=' + encodeURIComponent(ref) + '&id=' + encodeURIComponent(id));
      list = (d?.messages || []).map((m) => ({ role: m.role === 'user' ? 'user' : 'asst', text: m.text || '' }));
    } catch (e) { err = e; }
    if (seq !== threadSeq) return;
    msgs = list; loadingThread = false;
    if (err?.body?.code === 'consent') denied = tr(err.body.error);
    else if (err) saToast(t('读取会话失败：{reason}', { reason: tr(err?.message || err) }), true);
    scrollBottom();
  }
  // /api/admin/user/sessions 给没标题的会话填了占位「无标题」（旧服务端是「(无标题)」）：认出占位再按界面语言显示（用户自己的标题原样）
  const titleOf = (s) => (!s.title || ['无标题', '(无标题)'].includes(s.title) ? t('无标题') : s.title); // i18n-ignore 与服务端占位比对，新旧都认
  function scrollBottom() { requestAnimationFrame(() => { if (threadEl) threadEl.scrollTop = threadEl.scrollHeight; }); }

  let checking = $state(false);
  // 历史未读完时不发：读完会整体替换消息列表，刚发出的内容会从界面上消失
  const canSend = $derived(!!input.trim() && !busy && !checking && !loadingThread && !!access.assist);
  async function send() {
    if (!canSend) return;
    // 同一会话再发一条会顶掉正在跑的那一轮，先查最新状态再问
    if (cur) {
      const at = uid, sid = cur;
      checking = true;
      try {
        await loadActive();
        if (genRunning(sa.gens, at, sid) && !(await saConfirm(t('中止运行中的对话并发送？'), t('该会话有一轮正在运行。发送后该轮将中止，未完成的内容不会继续生成。'), { yes: t('中止并发送'), danger: true }))) return;
      } finally { checking = false; }
      if (uid !== at || cur !== sid || !canSend) return;
    }
    const text = input.trim();
    input = '';
    msgs.push({ role: 'user', text });
    msgs.push({ role: 'asst', text: '' });
    const asst = msgs[msgs.length - 1];   // Svelte5 深代理：改 push 后的代理元素 UI 才更新
    scrollBottom();
    busy = true;
    const body = { message: text, sessionId: cur || undefined };
    let url = '/api/chat';
    if (user !== 'admin') { url = '/api/admin/user/chat'; body.name = ref; }
    const mine = { ctrl: new AbortController() };
    const sentTo = uid;
    run = mine;
    fetch(apiUrl(url), {
      method: 'POST', credentials: 'same-origin', signal: mine.ctrl.signal,
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    })
      // 成员没允许代聊（S2-7）等服务端拒绝：把 JSON 里的原因读出来，别只显示「HTTP 403」
      .then(async (r) => { if (!r.ok) { let m = 'HTTP ' + r.status; try { m = (await r.json()).error || m; } catch {} throw Object.assign(new Error(m), { refused: true }); } return r; })
      .then((r) => pumpSSE(r, (ev) => {
        if (run !== mine) return;   // 中止前已读到的一段仍会送达
        if (ev.type === 'session' && ev.sessionId) cur = ev.sessionId;
        else if (ev.type === 'text') { asst.text += ev.text || ''; scrollBottom(); }
        else if (ev.type === 'question') { question = { qid: ev.qid, questions: ev.questions || [], picks: (ev.questions || []).map(() => null) }; }
        // sessions MCP 的 offer 卡（调用阻塞等答，不答要等 30 分钟超时）：同一个弹窗里给两个按钮，走 /api/answer 的 choice
        else if (ev.type === 'offer' && ev.qid) { question = { qid: ev.qid, offer: true, title: ev.title || '', questions: [] }; }
        else if (ev.type === 'error') { asst.text += '\n' + t('[错误] {message}', { message: tr(ev.message || '') }); scrollBottom(); }
        else if (ev.type === 'done') { if (!asst.text && ev.result) { asst.text = ev.result; scrollBottom(); } }
      }))
      .catch((e) => {
        if (run !== mine) return;
        // 服务端拒绝（没允许代聊 / 接着聊他的会话要「查看」……）不是断线：按错误显示原因
        asst.text += '\n' + (e?.refused ? t('[错误] {message}', { message: tr(e.message) }) : t('[连接中断] {reason}', { reason: tr(e?.message || e) }));
      })
      .finally(() => {
        if (run === mine) {
          // 这一轮刚收完，活跃列表还是几秒前的：先摘掉，免得误标成仍在跑
          sa.gens = sa.gens.filter((g) => !(g.key === sentTo && g.sessionId === cur));
          run = null; busy = false;
          loadActive();
        }
        if (uid === sentTo) loadSessions();
      });
  }
  function stop() { detach(); loadActive(); }
  // 不接着哪段会话，下一条消息开新会话（成员没允许「查看」时，代聊只能接着管理员自己代发开的会话）
  function newChat() { leave(); enter(null); }

  async function answer(cancelled, choice) {
    const q = question; if (!q) return;
    const answers = cancelled ? [] : q.questions.map((_, i) => ({ selected: q.picks[i] != null ? [q.picks[i]] : [] }));
    question = null;
    const url = user === 'admin' ? '/api/answer' : '/api/admin/user/answer';
    const body = { qid: q.qid, cancelled, answers, ...(choice ? { choice } : {}) };
    if (user !== 'admin') body.name = ref;
    try { await api.post(url, body); } catch (e) { saToast(t('提交回答失败：{reason}', { reason: tr(e?.message || e) }), true); }
  }
</script>

<div class="wrap">
  <!-- 用户列 -->
  <div class="sa-card col ucol">
    <div class="colh">{tc('admin', '用户')}</div>
    <div class="list">
      {#each userList as u (memberKey(u))}
        <button class="li" class:on={memberKey(u) === uid} onclick={() => pickUser(memberKey(u))}>
          <span class="sa-trunc">{u.name === 'admin' ? t('admin（我）') : u.name}</span>
          {#if u.name === 'admin'}<span class="sa-badge blue">admin</span>{/if}
        </button>
      {/each}
    </div>
  </div>

  <!-- 会话列 -->
  <div class="sa-card col scol">
    <div class="colh">{tc('admin', '会话')} <span class="sa-dim">{loadingList ? '…' : sessions.length}</span></div>
    <div class="list">
      {#if loadingList}
        <div class="sa-empty">{t('加载中…')}</div>
      {:else if !sessions.length}
        <div class="sa-empty">{t('暂无会话')}</div>
      {:else}
        {#each sessions as s (s.id)}
          <button class="li" class:on={s.id === cur} onclick={() => openSession(s.id)}>
            <span class="lt sa-trunc">{titleOf(s)}</span>
            <span class="lm sa-mono">{(s.id || '').slice(0, 8)} · {fmtAgo(s.mtime)}</span>
          </button>
        {/each}
      {/if}
    </div>
  </div>

  <!-- 消息 + 续聊 -->
  <div class="sa-card col tcol">
    {#if cur}
      <div class="colh">
        {user === 'admin' ? 'admin' : user} · <span class="sa-mono sa-dim">{cur.slice(0, 8)}</span>
        <button class="sa-btn sm newc" onclick={newChat} disabled={busy}>{t('新会话')}</button>
      </div>
    {/if}
    <div class="thread" bind:this={threadEl}>
      {#if loadingThread}
        <div class="sa-empty">{t('加载中…')}</div>
      {:else if denied}
        <div class="sa-empty">{denied}</div>
      {:else if !msgs.length}
        <div class="sa-empty">{user !== 'admin' && !access.view ? t('该成员未允许查看对话内容，仅显示标题与时间。') : t('从左侧选择会话，或发送消息新建会话')}</div>
      {:else}
        {#each msgs as m, i (i)}
          <div class="msg" class:mine={m.role === 'user'}>
            <div class="who">{m.role === 'user' ? t('用户') : 'Claude'}</div>
            <div class="bubble sel-text">{m.text}{#if busy && i === msgs.length - 1 && m.role === 'asst' && !m.text}<span class="typing">{t('思考中…')}</span>{/if}</div>
          </div>
        {/each}
      {/if}
    </div>
    {#if running}<div class="live" role="status"><span class="sa-live"></span>{t('该会话正在运行，完成后将显示新内容')}</div>{/if}
    <div class="to" id="sa-send-to">
      {#if !target}
        <span>{t('未找到该成员')}</span>
      {:else}
        <span>{t('发送对象')}</span>
        <b>{user}</b>
        <span class="sa-badge">{user === 'admin' ? t('管理员本人') : t('其他成员 · 管理员代发')}</span>
      {/if}
    </div>
    <div class="foot">
      <textarea rows="1" disabled={!access.assist} aria-describedby="sa-send-to"
        placeholder={!target ? '' : user === 'admin' ? t('输入消息…（Enter 发送）') : !access.assist ? t('该成员未允许代发消息，需由其本人在设置中开启')
          : cur && !access.view ? t('该成员未允许查看对话内容，仅可继续由你代发创建的会话，或点击「新会话」新建')
          : t('代 {user} 发送消息…（Enter 发送，消息将标注「管理员代发」）', { user })} bind:value={input}
        onkeydown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}></textarea>
      {#if busy}
        <button class="sa-btn dgr" onclick={stop}>{t('停止')}</button>
      {:else}
        <button class="sa-btn pri" onclick={send} disabled={!canSend}>{user === 'admin' ? t('发送') : t('代发')}</button>
      {/if}
    </div>
  </div>
</div>

<!-- AskUserQuestion：代答弹窗 -->
{#if question}
  <button class="sa-mask" aria-label={t('跳过')} onclick={() => answer(true)}></button>
  <div class="sa-modal">
    {#if question.offer}
      <h3>{t('新建会话处理此任务？')}</h3>
      <p class="qtitle">{question.title}</p>
      <div class="acts">
        <button class="sa-btn" onclick={() => answer(false, 'here')}>{t('在此处理')}</button>
        <button class="sa-btn pri" onclick={() => answer(false, 'new_session')}>{t('新会话')}</button>
      </div>
    {:else}
    <h3>{t('Claude 的提问')}</h3>
    {#each question.questions as q, qi (qi)}
      {#if qi > 0}<div class="qsep"></div>{/if}
      <p class="qtitle">{tr(q.question) || ''}</p>
      {#each q.options || [] as o (o.label)}
        <label class="qopt">
          <input type="radio" name="saq{qi}" value={o.label}
            checked={question.picks[qi] === o.label}
            onchange={() => { question.picks[qi] = o.label; }} />
          <span>{tr(o.label)}{#if o.description}<small> — {tr(o.description)}</small>{/if}</span>
        </label>
      {/each}
    {/each}
    <div class="acts">
      <button class="sa-btn" onclick={() => answer(true)}>{t('跳过')}</button>
      <button class="sa-btn pri" onclick={() => answer(false)}>{t('提交')}</button>
    </div>
    {/if}
  </div>
{/if}

<style>
  .wrap { display: grid; grid-template-columns: 190px 260px 1fr; gap: 12px; height: 100%; min-height: 420px; }
  .col { display: flex; flex-direction: column; overflow: hidden; }
  .colh { flex: none; font-size: 13px; font-weight: 600; color: var(--sa-tx2); padding: 13px 16px 10px; border-bottom: 1px solid var(--sa-sep); }
  .newc { float: right; margin: -4px 0 -4px 8px; }
  .list { flex: 1; overflow-y: auto; padding: 6px; }
  .li { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; width: 100%; padding: 9px 11px; border-radius: 12px;
    border: 0; background: none; color: var(--sa-tx); font: inherit; font-size: 14px; cursor: pointer; text-align: left; transition: background-color .13s ease; }
  .li:hover { background: var(--sa-press); }
  .li.on { background: var(--sa-sel); font-weight: 600; }
  .li.on .lm { font-weight: 400; }
  .ucol .li { flex-direction: row; align-items: center; gap: 8px; }
  .lt { width: 100%; }
  .lm { font-size: 10.5px; color: var(--sa-tx3); }

  .thread { flex: 1; overflow-y: auto; padding: 14px 16px; display: flex; flex-direction: column; gap: 14px; }
  .msg { max-width: 92%; }
  .msg.mine { align-self: flex-end; }
  .who { font-size: 10.5px; font-weight: 650; letter-spacing: .4px; color: var(--sa-tx3); margin-bottom: 4px; }
  .msg.mine .who { text-align: right; }
  .bubble { white-space: pre-wrap; word-break: break-word; font-size: 14px; line-height: 1.6; color: var(--sa-tx); }
  .msg.mine .bubble { background: var(--sa-fill); border-radius: 16px; padding: 9px 13px; }
  .typing { color: var(--sa-tx3); animation: blink 1.2s ease-in-out infinite; }
  @keyframes blink { 0%, 100% { opacity: .4; } 50% { opacity: 1; } }

  .live { flex: none; display: flex; align-items: center; gap: 8px; padding: 0 16px 10px; font-size: 12.5px; color: var(--sa-tx2); }
  .to { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; padding: 10px 16px 0; border-top: 1px solid var(--sa-sep); font-size: 12.5px; color: var(--sa-tx2); }
  .to b { min-width: 0; overflow-wrap: anywhere; font-size: 14px; font-weight: 600; color: var(--sa-tx); }
  .foot { flex: none; display: flex; align-items: flex-end; gap: 8px; padding: 10px; }
  .foot textarea { flex: 1; min-width: 0; resize: none; background: var(--sa-field);
    border: 0; outline: none; border-radius: 17px; padding: 8px 14px; min-height: 34px; color: var(--sa-tx); font: inherit; font-size: 14px; line-height: 18px; max-height: 120px; }
  .foot textarea::placeholder { color: var(--sa-tx3); }
  .foot textarea:focus { box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--sa-accent) 45%, transparent); }

  .qtitle { color: var(--sa-tx); font-weight: 600; }
  .qsep { height: 1px; background: var(--sa-sep); margin: 6px 0; }
  .qopt { display: flex; align-items: flex-start; gap: 9px; padding: 6px 2px; font-size: 14px; color: var(--sa-tx); cursor: pointer; }
  .qopt input { margin-top: 3px; accent-color: var(--sa-accent); }
  .qopt small { color: var(--sa-tx2); }

  @media (max-width: 1080px) {
    .wrap { grid-template-columns: 1fr; grid-template-rows: auto auto 1fr; min-height: 0; height: auto; }
    .ucol .list { display: flex; flex-wrap: wrap; gap: 4px; }
    .ucol .li { width: auto; }
    .scol { max-height: 200px; }
    .tcol { min-height: 320px; }
  }
</style>
