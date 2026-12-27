<script>
  // 发布到社区：插件详情推入的一层（返回回到那个插件的详情）。从上到下就是作者要走的四步：
  //   GitHub 账号（这台电脑的 gh / 设备码登录 / 粘贴令牌）→ 填这一版的说明 → 检查（与市场 CI 同一份规则）→ 发布成拉取请求，然后看投稿状态。
  // 令牌只在服务端用，这里从头到尾拿不到；能不能登录、走哪种方式都听 /api/plugins/community/account 的。
  import { onDestroy } from 'svelte';
  import { api } from '../../../lib/api.js';
  import { pushBackLayer } from '../../../lib/nav.js';
  import { t, tc, tr } from '../../../lib/i18n.js';
  import { renderMarkdown } from '../../../lib/md.js';
  import { ic } from '../icons.js';
  import { kindText, capsText, SUB_TEXT, subDone } from './community.js';
  import { copyText as copyToClipboard } from '../../../lib/clipboard.js';

  let { plugin, name = '', toast = () => {}, confirm = async () => true, onBack = () => {}, look = false } = $props();   // look：新设置外壳里是单独一页，名字与返回归页头

  const errMsg = (e) => tr((e?.body && typeof e.body === 'object' ? e.body.error : typeof e?.body === 'string' ? e.body : '') || e?.message || String(e));
  $effect(() => (look ? undefined : pushBackLayer(() => onBack())));
  let alive = true;
  onDestroy(() => { alive = false; stopDevice(); clearTimeout(subTimer); });

  // ═══ 账号 ═══
  let acct = $state(null);        // { ok, login, via, deviceLogin, canLogout, error? } | null = 拉取中
  let acctErr = $state('');
  let acctBusy = $state(false);
  async function loadAcct() {
    try { acct = await api.get('/api/plugins/community/account'); acctErr = ''; }
    catch (e) { acctErr = errMsg(e); }
  }
  loadAcct();
  const VIA = { gh: t('使用此电脑上 gh 已登录的账号'), device: t('经 GitHub 登录'), token: t('使用粘贴的令牌') };

  // 设备码登录：拿到登录码后按服务端给的间隔轮询，GitHub 叫慢一点时服务端会把间隔加上去
  let device = $state(null);      // { userCode, verificationUri, expiresIn, interval }
  let deviceMsg = $state('');
  let devTimer = null;
  function stopDevice() { clearTimeout(devTimer); devTimer = null; }
  async function startDevice() {
    if (acctBusy) return;
    acctBusy = true; deviceMsg = ''; tokenOpen = false;
    try {
      device = await api.post('/api/plugins/community/login/start', {});
      schedulePoll(device.interval);
    } catch (e) { deviceMsg = errMsg(e); }
    finally { acctBusy = false; }
  }
  function schedulePoll(sec) {
    stopDevice();
    devTimer = setTimeout(pollDevice, Math.max(5, Number(sec) || 5) * 1000);
  }
  async function pollDevice() {
    if (!alive || !device) return;
    let r;
    try { r = await api.post('/api/plugins/community/login/poll', {}); }
    catch (e) { if (alive && device) { deviceMsg = errMsg(e); schedulePoll(device.interval); } return; }
    if (!alive || !device) return;
    if (r.status === 'pending') { schedulePoll(r.interval || device.interval); return; }
    if (r.status === 'ok') { device = null; toast(t('已登录 GitHub：@{login}', { login: r.login || '' })); await loadAcct(); return; }
    device = null;
    deviceMsg = r.status === 'expired' ? t('登录码已过期，请重新登录')
      : r.status === 'denied' ? t('GitHub 授权已被拒绝')
      : r.status === 'none' ? t('登录流程已中断，请重新登录')
      : t('登录失败：{reason}', { reason: tr(r.error || '') || t('未知原因') });
  }
  function cancelDevice() { stopDevice(); device = null; deviceMsg = ''; }
  async function copyCode() { toast((await copyToClipboard(device.userCode)) ? t('已复制') : device.userCode); }

  let tokenOpen = $state(false);
  let token = $state('');
  let tokenErr = $state('');
  async function saveToken() {
    if (!token.trim() || acctBusy) return;
    acctBusy = true; tokenErr = '';
    try {
      const r = await api.post('/api/plugins/community/token', { token: token.trim() });
      token = ''; tokenOpen = false;
      toast(t('已登录 GitHub：@{login}', { login: r.login || '' }));
      await loadAcct();
    } catch (e) { tokenErr = errMsg(e); }
    finally { acctBusy = false; }
  }
  async function logout() {
    if (acctBusy) return;
    if (!(await confirm({ title: t('退出 GitHub 账号 @{login}？', { login: acct.login }), desc: t('将移除此服务器上保存的 GitHub 登录信息，之后发布需重新登录。已提交的拉取请求不受影响。'), yes: t('退出登录') }))) return;
    acctBusy = true;
    try { await api.post('/api/plugins/community/logout', {}); await loadAcct(); }
    catch (e) { toast(errMsg(e), true); }
    finally { acctBusy = false; }
  }
  const login = $derived(acct?.ok ? acct.login : '');

  // ═══ 这一版的说明 ═══
  let notes = $state('');
  let nameEn = $state('');
  let descriptionEn = $state('');
  const form = () => ({ id: plugin.id, notes: notes.trim(), nameEn: nameEn.trim(), descriptionEn: descriptionEn.trim() });
  // 检查结果只对检查那一刻填的内容算数：改了说明就得重查（说明写进 market.json，也在检查范围里）
  const formKey = $derived(JSON.stringify([notes.trim(), nameEn.trim(), descriptionEn.trim()]));

  // ═══ 检查 ═══
  let check = $state(null);       // { report, login, upstream, files, key }
  let checking = $state(false);
  let checkErr = $state('');
  async function runCheck() {
    if (checking) return;
    checking = true; checkErr = '';
    const key = formKey;
    try { const r = await api.post('/api/plugins/community/check', form()); check = { ...r, key }; }
    catch (e) { checkErr = errMsg(e); check = null; }
    finally { checking = false; }
  }
  const rep = $derived(check?.report || null);
  const stale = $derived(!!check && check.key !== formKey);
  const canPublish = $derived(!!rep?.ok && !stale && !!login && !!notes.trim());
  const publishHint = $derived(!login ? t('发布前需登录 GitHub。')
    : !notes.trim() ? t('请填写更新说明。')
    : !rep ? t('发布前需通过检查。')
    : stale ? t('说明已修改，请重新检查。')
    : !rep.ok ? t('检查未通过，请按上方提示修改后重新检查。') : '');

  // ═══ 发布 ═══
  let publishing = $state(false);
  let pubErr = $state('');
  async function publish() {
    if (!canPublish || publishing) return;
    const ok = await confirm({
      title: t('发布「{name}」v{v} 到社区？', { name, v: rep.version }),
      desc: t('将以 @{login} 的身份在 GitHub 公开提交拉取请求。自动检查通过后即上架，所有 Bridge 用户均可查看和安装。', { login }),
      yes: t('发布'),
    });
    if (!ok) return;
    publishing = true; pubErr = '';
    try {
      const r = await api.post('/api/plugins/community/publish', form());
      sub = { status: 'checking', pr: r.pr, number: r.number, version: r.version };
      toast(t('已提交拉取请求 #{n}', { n: r.number }));
      scheduleSub();
    } catch (e) {
      pubErr = errMsg(e);
      const r2 = e?.body && typeof e.body === 'object' ? e.body.report : null;
      if (r2) check = { ...(check || {}), report: r2, key: formKey };
    } finally { publishing = false; }
  }

  // ═══ 投稿状态 ═══（面板开着时 15 秒一刷，到上架 / 没通过 / 关闭为止）
  let sub = $state(null);
  let subBusy = $state(false);
  let subTimer = null;
  async function loadSub() {
    if (subBusy) return;
    subBusy = true;
    try { const r = await api.get('/api/plugins/community/submission?id=' + encodeURIComponent(plugin.id)); if (alive) sub = r; }
    catch {}
    finally { subBusy = false; }
    if (alive) scheduleSub();
  }
  function scheduleSub() {
    clearTimeout(subTimer);
    if (sub && sub.status !== 'none' && !subDone(sub.status)) subTimer = setTimeout(loadSub, 15000);
  }
  loadSub();
  const subOn = $derived(!!sub && sub.status && sub.status !== 'none');
  const SUB_NOTE = {
    checking: t('市场仓库正在进行自动检查，通过后将自动合并并上架。'),
    failed: t('自动检查未通过。请按下方报告修改后重新「检查」并「发布」，以更新同一拉取请求。'),
    merged: t('已合并，等待社区索引重新发布。Bridge 获取新索引后即完成上架。'),
    closed: t('拉取请求已关闭。如需重新投稿，请再次发布。'),
  };
</script>

<div class="pp-detail">
  {#if !look}<div class="cz-crumb"><button class="cz-back" onclick={onBack}>{@html ic('back', 2)}<span>{name}</span></button></div>
  <div class="cz-dh">
    <div class="cz-dh-tx">
      <h2>{t('发布到社区')}</h2>
      <p>{name}{plugin.version ? ' · v' + plugin.version : ''} · {plugin.id}</p>
    </div>
  </div>{/if}

  <!-- 一、账号 -->
  <div class="cz-sec">{t('GitHub 账号')}</div>
  <div class="cz-list">
    {#if acctErr}
      <div class="cz-li"><span class="cz-li-tx"><small class="ps-wrap">{acctErr}</small></span><button class="cz-btn sm" onclick={loadAcct}>{t('重试')}</button></div>
    {:else if !acct}
      <div class="cz-li"><span class="cz-li-tx"><small>{t('正在加载…')}</small></span></div>
    {:else if acct.ok}
      <div class="cz-li">
        <span class="cz-li-tx"><span>@{acct.login}</span><small>{VIA[acct.via] || ''}</small></span>
        {#if acct.canLogout}<button class="cz-btn sm" disabled={acctBusy} onclick={logout}>{t('退出登录')}</button>{/if}
      </div>
    {:else if device}
      <div class="ps-code">
        <span class="ps-code-lab">{t('在 GitHub 上输入此登录码')}</span>
        <b class="ps-code-v">{device.userCode}</b>
        <div class="ps-code-acts">
          <a class="cz-btn pri" href={device.verificationUri} target="_blank" rel="noopener noreferrer">{t('打开 GitHub')}</a>
          <button class="cz-btn" onclick={copyCode}>{t('复制')}</button>
          <button class="cz-btn" onclick={cancelDevice}>{t('取消')}</button>
        </div>
        <small>{t('正在等待你在 GitHub 上确认，确认后将自动登录。')}</small>
      </div>
    {:else}
      <div class="cz-li">
        <span class="cz-li-tx"><span>{t('未登录')}</span>{#if acct.error}<small class="ps-wrap">{tr(acct.error)}</small>{/if}</span>
      </div>
      <div class="cz-li ps-acts">
        {#if acct.deviceLogin}<button class="cz-btn pri" disabled={acctBusy} onclick={startDevice}>{t('使用 GitHub 登录')}</button>{/if}
        <button class="cz-btn" disabled={acctBusy} onclick={() => { tokenOpen = !tokenOpen; tokenErr = ''; }}>{t('粘贴令牌')}</button>
      </div>
      {#if tokenOpen}
        <div class="ps-form">
          <label class="cz-lab" for="ps-token">{t('GitHub 令牌')}</label>
          <div class="cz-inrow">
            <input id="ps-token" class="cz-in" type="password" autocomplete="off" spellcheck="false" bind:value={token} placeholder="ghp_…" onkeydown={(e) => { if (e.key === 'Enter') saveToken(); }} />
            <button class="cz-btn pri" disabled={!token.trim() || acctBusy} onclick={saveToken}>{t('保存')}</button>
          </div>
          <small>{t('需具备 public_repo 权限：经典令牌勾选 public_repo，细粒度令牌需授予 Contents 与 Pull requests 写权限。令牌仅保存在服务器上，不会回传至浏览器。')}</small>
          {#if tokenErr}<div class="cz-err">{tokenErr}</div>{/if}
        </div>
      {/if}
    {/if}
  </div>
  {#if deviceMsg}<div class="cz-err">{deviceMsg}</div>{/if}
  {#if acct && !acct.ok}<p class="cz-note">{t('如果此电脑已通过 gh 登录 GitHub，将自动使用该账号。')}</p>{/if}

  <!-- 二、这一版 -->
  <div class="cz-sec">{t('此版本')}</div>
  <label class="cz-lab" for="ps-notes">{t('更新说明（必填）')}</label>
  <textarea id="ps-notes" class="cz-in ta" rows="3" bind:value={notes} maxlength="2000" placeholder={t('此版本的改动，将显示在安装确认框与版本历史中')}></textarea>
  <label class="cz-lab" for="ps-name-en">{t('英文名（选填）')}</label>
  <input id="ps-name-en" class="cz-in" bind:value={nameEn} maxlength="60" placeholder={t('英文界面显示的名称')} />
  <label class="cz-lab" for="ps-desc-en">{t('英文说明（选填）')}</label>
  <textarea id="ps-desc-en" class="cz-in ta" rows="2" bind:value={descriptionEn} maxlength="500" placeholder={t('英文界面显示的说明')}></textarea>

  <div class="pp-actbar">
    <button class="cz-btn" disabled={checking} onclick={runCheck}>{checking ? t('正在检查…') : rep ? t('重新检查') : t('检查')}</button>
    <button class="cz-btn pri" disabled={!canPublish || publishing} onclick={publish}>{publishing ? t('正在发布…') : t('发布')}</button>
  </div>
  {#if publishHint && !publishing}<p class="cz-note ps-tight">{publishHint}</p>{/if}
  {#if checkErr}<div class="cz-err">{checkErr}</div>{/if}
  {#if pubErr}<div class="cz-err">{pubErr}</div>{/if}

  <!-- 三、检查结果 -->
  {#if rep}
    <div class="cz-sec">{t('检查结果')}{#if stale}<span class="ps-stale">{t('（说明已修改，结果已过时）')}</span>{/if}</div>
    <div class="cz-list" class:ps-dim={stale}>
      <div class="cz-kv"><span>{t('结论')}</span><b>{rep.ok ? t('已通过，可发布') : t('未通过：{n} 项需修改', { n: rep.errors.length })}</b></div>
      {#if rep.version}<div class="cz-kv"><span>{tc('插件', '版本')}</span><b>v{rep.version}</b></div>{/if}
      {#if rep.kind}<div class="cz-kv"><span>{t('种类')}</span><b>{kindText(rep.kind)}</b></div>{/if}
      {#if rep.kind === 'server'}<div class="cz-kv"><span>{t('检测到的能力')}</span><b>{capsText(rep.caps) || t('未检测到特殊能力')}</b></div>{/if}
      {#if rep.permissions?.length}<div class="cz-kv"><span>{t('声明的权限')}</span><b class="pp-mono">{rep.permissions.join(' · ')}</b></div>{/if}
      {#if check.files}<div class="cz-kv"><span>{t('文件数')}</span><b>{check.files}</b></div>{/if}
    </div>

    {#if rep.errors?.length}
      <div class="cz-sec">{t('必须修改')} <span class="cz-n">{rep.errors.length}</span></div>
      <div class="cz-list">
        {#each rep.errors as er, i (i)}
          <div class="cz-li"><span class="cz-li-tx"><span class="ps-msg">{tr(er.message)}</span>{#if er.file}<small class="pp-mono">{er.file}{er.line ? ':' + er.line : ''}</small>{/if}</span></div>
        {/each}
      </div>
    {/if}
    {#if rep.warnings?.length}
      <div class="cz-sec">{t('建议')} <span class="cz-n">{rep.warnings.length}</span></div>
      <div class="cz-list">
        {#each rep.warnings as w, i (i)}
          <div class="cz-li"><span class="cz-li-tx"><span class="ps-msg ps-soft">{tr(w.message)}</span></span></div>
        {/each}
      </div>
    {/if}
  {/if}

  <!-- 四、投稿状态 -->
  {#if subOn}
    <div class="cz-sec">{t('投稿状态')}</div>
    <div class="cz-list">
      <div class="cz-kv"><span>{t('状态')}</span><b>{t('v{v} · {status}', { v: sub.version || '?', status: SUB_TEXT[sub.status] || sub.status })}</b></div>
      {#if sub.pr}<a class="cz-kv link" href={sub.pr} target="_blank" rel="noopener noreferrer"><span>{t('拉取请求')}</span><b>#{sub.number}</b>{@html ic('link')}</a>{/if}
    </div>
    {#if SUB_NOTE[sub.status]}<p class="cz-note ps-tight">{SUB_NOTE[sub.status]}</p>{/if}
    {#if sub.error}<div class="cz-diag">{tr(sub.error)}</div>{/if}
    {#if sub.report}
      <div class="cz-sec">{t('自动检查报告')}</div>
      <div class="cz-prev"><div class="cz-md">{@html renderMarkdown(sub.report)}</div></div>
    {/if}
    <div class="pp-actbar"><button class="cz-btn sm" disabled={subBusy} onclick={loadSub}>{subBusy ? t('正在刷新…') : t('刷新状态')}</button></div>
  {/if}
</div>

<style>
  .pp-actbar { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
  .pp-mono { font-family: ui-monospace, "SF Mono", Consolas, monospace; font-size: 13px; }
  .ps-tight { margin-top: 8px; }
  .ps-wrap { white-space: normal !important; overflow-wrap: anywhere; line-height: 1.45; }
  .ps-acts { flex-wrap: wrap; gap: 8px; }
  .ps-form { padding: 2px 16px 14px; }
  .ps-form small { display: block; margin-top: 8px; font-size: 12.5px; line-height: 1.5; color: var(--cz-ink3); }
  /* 登录码：要对着另一个屏幕抄，字号放大、等宽、字距拉开 */
  .ps-code { display: flex; flex-direction: column; align-items: flex-start; gap: 10px; padding: 16px; }
  .ps-code-lab { font-size: 13px; color: var(--cz-ink3); }
  .ps-code-v { font-family: ui-monospace, "SF Mono", Consolas, monospace; font-size: 30px; font-weight: 600; letter-spacing: .14em; line-height: 1.1; user-select: all; }
  .ps-code-acts { display: flex; flex-wrap: wrap; gap: 8px; }
  .ps-code-acts a { text-decoration: none; display: inline-flex; align-items: center; }
  .ps-code small { font-size: 12.5px; color: var(--cz-ink3); }
  .ps-msg { font-size: 14px; font-weight: 400; line-height: 1.5; overflow-wrap: anywhere; }
  .ps-soft { color: var(--cz-ink2); }
  .ps-stale { margin-left: 6px; font-weight: 400; }
  .ps-dim { opacity: .55; }
</style>
