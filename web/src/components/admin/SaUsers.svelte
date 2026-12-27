<script>
  // 用户管理：账号列表（档位 / 状态 / 可用 agent / 用量 / 花费）+ 按人授权（能用哪些 agent、
  // 是不是服务账号）+ 直接建账号 + 邀请码。
  // 主机形态（多用户关着）没有注册与邀请：这页只管「服务账号」——QQ 机器人这类程序用的账号。
  import { api } from '../../lib/api.js';
  import { sa, loadUsers, setUserMark, saToast, saConfirm, fmtNum, fmtAgo } from '../../lib/serverAdmin.svelte.js';
  import { createSlots, errorKind, errorText, invalidResponse, isUncertain, markOf, runUserChange, usersView } from '../../lib/adminUserChange.js';
  import { t, tc, tr, locale } from '../../lib/i18n.js';
  import SaAdminSessions from './SaAdminSessions.svelte';
  import SaAccess from './SaAccess.svelte';
  import { adoptPolicy } from '../../lib/agentSettings.svelte.js';
  import { copyText as copyToClipboard } from '../../lib/clipboard.js';
  import { pushBackLayer } from '../../lib/nav.js';

  $effect(() => { sa.tick; loadUsers(); });

  // —— 弹窗态 ——（按人的接口 name 字段传账号 id：登录名能改，id 不变；老账号 id = 用户名）
  let inviteModal = $state(null);   // { code, tier, expiresAt }
  let resetModal = $state(null);    // { name, id, pw }
  let delModal = $state(null);      // { name, id, mode: 'archive' | 'purge' }
  let createModal = $state(null);   // { name, pw, tier, service }
  let renameModal = $state(null);   // { name, id, next }
  const anyModal = $derived(!!(inviteModal || resetModal || delModal || createModal || renameModal));
  $effect(() => { if (anyModal) return pushBackLayer(() => { inviteModal = resetModal = delModal = createModal = renameModal = null; }, { name: 'sa-users-modal' }); });
  let open = $state('');            // 展开了「权限」面板的那个用户
  let busy = $state(false);

  // 名单摘要用的显示名（勾选格本身按服务端的 agent 状态逐项渲染，跟着 AGENTS 走）。2026-11-04 Gemini 对话下线、Media Studio 接替。
  const AGENT_LABEL = { claude: 'Claude Code', studio: 'Media Studio', codex: 'Codex', agy: 'Antigravity', dimensio: 'dimensio' };
  // 这个 agent 能不能开给这个人：支持多用户，且标了「只给完全信任档」的要他是完全信任档；开着成员沙箱时，还没接进去的谁都给不了
  const grantable = (a, u) => !!a && a.multiUser && !a.boxClosed && (!a.fullTrust || u.tier !== 'user');
  // 某个 agent 对这个人实际生效没有：他被勾了 + 全局开着 + 支持多用户
  const agentState = (id) => sa.agentStatus.find((a) => a.id === id) || null;
  // 状态表到了以后，表里没有的 id（已下线的 Gemini 这类残留权限）不算；表还没到时照名单显示
  const effective = (u) => (u.agents || []).filter((id) => { const a = agentState(id); return a ? a.enabled && grantable(a, u) : !sa.agentStatus.length; });

  // 完全信任 = 等同管理员（L1 逻辑隔离下命令行没有可靠边界）：发码 / 建号 / 升档前都先说清楚再确认（服务端要 ack）。
  const FULL_WHAT = () => t('完全信任档可使用命令行、终端和浏览器，这些工具与服务器运行于同一系统账户，可读取服务器上所有用户的对话、文件以及全部凭据（包括账号池令牌与 API Key），权限等同管理员。请仅授予你完全信任的人。');
  const confirmFull = (title) => saConfirm(title, FULL_WHAT(), { yes: t('授予完全信任'), danger: true });
  // 失败原因：断网与超时的原始报错是浏览器给的英文，换成自己的话
  const reasonOf = (kind, text) => (kind === 'network' ? t('无法连接服务器') : kind === 'timeout' ? t('请求超时') : kind === 'invalid' ? t('服务器响应无效') : tr(text));
  const reason = (e) => reasonOf(errorKind(e), errorText(e));
  // 发码只要求多用户开着，注册处另看注册开关：注册关着时发出去的码用不了，所以先开放注册再发。
  // 开关可能刚被别处改过，点的时候现查一次。两道确认都过了才动手，免得注册已开放、人却在第二道取消。
  const regClosed = $derived(sa.multiUser && sa.registrationOpen === false);
  // 注册开关的最新值：这里和下面设置页里的「邀请码注册」各存一份，一起更新，免得关掉管理台后那边还显示旧状态
  const adopt = (r) => { if (typeof r?.registrationOpen === 'boolean') sa.registrationOpen = r.registrationOpen; if (r?.policy) adoptPolicy(r); };
  async function genInvite(tier) {
    if (busy) return;
    busy = true;
    let opening = false, opened = false;
    try {
      const pol = await api.get('/api/admin/policy');
      const closed = pol?.multiUser !== false && pol?.registrationOpen === false;
      adopt(pol);
      if (closed && !(await saConfirm(t('开放注册并生成邀请码？'), t('注册当前处于关闭状态。开放后，所有持有未使用邀请码的用户均可注册账号。'), { yes: t('开放注册并生成') }))) return;
      if (tier === 'pro' && !(await confirmFull(t('生成完全信任邀请码？')))) return;
      if (closed) {
        opening = true;
        const r = await api.post('/api/admin/policy', { register: true });
        if (r?.error) throw Object.assign(new Error(r.error), { rejected: true });
        if (typeof r?.registrationOpen !== 'boolean') throw invalidResponse();
        adopt(r);
        opened = r.registrationOpen;
        opening = false;
        if (!opened) throw new Error(t('注册仍处于关闭状态'));
      }
      const r = await api.post('/api/admin/invite', { tier, ...(tier === 'pro' ? { ack: true } : {}) });
      if (!r?.code) throw r?.error ? new Error(r.error) : invalidResponse();
      inviteModal = { code: r.code, tier: r.tier, expiresAt: r.expiresAt || null };
    } catch (e) {
      // 开放那一步没有明确结果：可能已经写进去了，重读后再说
      let unknown = opening && isUncertain(e);
      if (unknown) try { const p = await api.get('/api/admin/policy'); adopt(p); opened = p.registrationOpen === true; unknown = typeof p.registrationOpen !== 'boolean'; } catch {}
      saToast(unknown ? t('邀请码生成失败，且无法确认注册是否已开放，请在「额度与注册」中核对') : opened ? t('注册已开放，但邀请码生成失败：{reason}', { reason: reason(e) }) : tc('admin', '生成失败：{reason}', { reason: reason(e) }), true);
    } finally {
      busy = false;
      loadUsers({ afterWrite: true });
    }
  }
  const revokeInvite = (i) => post('/api/admin/invite/revoke', { code: i.code }, t('已作废'));
  const fmtDate = (ms) => (ms ? new Date(ms).toLocaleDateString() : '');
  function copyText(text, msg = t('已复制')) { copyToClipboard(text).then((ok) => saToast(ok ? msg : t('复制失败'), !ok)); }

  // 没成功也重读：断在半路的请求可能已经写进去了
  async function post(path, body, okMsg) {
    try { const r = await api.post(path, body); if (r?.error) throw new Error(r.error); if (okMsg) saToast(okMsg); return true; }
    catch (e) { saToast(reason(e) || t('失败'), true); return false; }
    finally { loadUsers({ afterWrite: true }); }
  }
  const uid = (u) => u.id || u.name;
  const byId = (id) => sa.users.find((x) => uid(x) === id) || null;

  // —— 改权限（agent、快照、服务账号、停用、档位、删除）——
  // 不做乐观更新：保存期间标「待确认」，屏幕上始终是服务器确认过的值；拿不准就重读，重读也失败标「尚未核实」；
  // 请求迟迟没有回来标「仍在确认」，重读清不掉它，等请求有了结果再说生效没有。
  const mark = (u, item) => sa.userMarks[uid(u)]?.[item] || '';
  const rowMark = (u) => markOf(sa.userMarks, uid(u));
  async function change(id, item, { path, body = {}, apply, holds, okMsg, timeoutMs, onSaved }) {
    const report = (res) => {
      if (res.outcome === 'saved') { if (okMsg) saToast(okMsg); onSaved?.(res.r); }
      else if (res.outcome === 'rejected') saToast(reason(res.error) || t('保存失败'), true);
      else if (res.outcome === 'reverted') saToast(t('更改未生效，已显示服务器上的当前设置'), true);
      else if (res.outcome === 'waiting') saToast(t('服务器尚未响应，正在确认更改是否生效'), true);
      else saToast(t('无法确认更改是否生效，已标记为「尚未核实」'), true);
    };
    report(await runUserChange({
      send: () => api.post(path, { name: id, ...body }),
      reread: () => loadUsers({ afterWrite: true }),
      apply: (r) => { const x = byId(id); if (x) apply(x, r); },
      holds: () => holds(byId(id)),
      mark: (v) => setUserMark(id, item, v),
      onLate: report,
      ...(timeoutMs ? { timeoutMs } : {}),
    }));
  }
  async function reverify() {
    const ok = await loadUsers();
    if (!ok) saToast(t('读取失败，请稍后重试'), true);
    return ok;
  }
  async function setTier(u) {
    const id = uid(u);
    if (u.tier === 'user') {
      if (!(await confirmFull(t('将 {name} 升级为完全信任？', { name: u.name })))) return;
      change(id, 'tier', { path: '/api/admin/user/tier', body: { tier: 'pro', ack: true }, apply: (x) => { x.tier = 'pro'; x.trustPending = false; }, holds: (x) => !!x && x.tier !== 'user', okMsg: t('已将 {name} 升级为完全信任', { name: u.name }) });
    } else {
      // 降档当场生效（runtime/account-lifecycle.mjs setAccountTier）：在跑的轮是带着命令行开的，得中止
      if (!(await saConfirm(t('将 {name} 降级为普通？', { name: u.name }), t('命令行权限将立即收回：该用户运行中的对话将中止，侧栏终端和浏览器将关闭。账号、对话和文件均保留，之后可再次升级。'), { yes: t('降级') }))) return;
      change(id, 'tier', { path: '/api/admin/user/tier', body: { tier: 'user' }, apply: (x) => { x.tier = 'user'; x.trustPending = false; }, holds: (x) => x?.tier === 'user', okMsg: t('已将 {name} 降级为普通', { name: u.name }) });
    }
  }
  async function ackTrust(u) {
    if (!(await confirmFull(t('保留 {name} 的完全信任？', { name: u.name })))) return;
    change(uid(u), 'tier', { path: '/api/admin/user/trust-ack', apply: (x) => { x.trustPending = false; }, holds: (x) => !!x && !x.trustPending, okMsg: t('已确认') });
  }
  async function setDisabled(u) {
    const id = uid(u), want = !u.disabled;
    if (want && !(await saConfirm(t('停用 {name}？', { name: u.name }), t('该用户将立即退出登录，运行中的对话将中止，已登记的电脑将断开连接。数据均保留，重新启用后可恢复登录与电脑连接。'), { yes: t('停用'), danger: true }))) return;
    change(id, 'disabled', { path: '/api/admin/user/disable', body: { disabled: want }, apply: (x) => { x.disabled = want; }, holds: (x) => !!x && !!x.disabled === want, okMsg: want ? t('已停用') : t('已启用') });
  }
  async function doRename() {
    const m = renameModal || {};
    if (!m.next) { saToast(t('新登录名不能为空'), true); return; }
    if (await post('/api/admin/user/rename', { name: m.id, newName: m.next }, t('已将登录名修改为 {name}', { name: m.next }))) renameModal = null;
  }
  // 接口收的是整份名单：同一个人的几项一起存会互相覆盖，所以一次只存一项（从核实旧值起就占住）；
  // 有一项没核实时先核实，别拿旧名单盖回去；有一项的请求还没回来时只重读，它晚到会盖掉后发的名单。
  const agentSlot = createSlots();
  const toggleAgent = (u, id) => agentSlot(uid(u), () => flipAgent(u, id));
  async function flipAgent(u, id) {
    const a = agentState(id);
    if (a && !grantable(a, u)) return;
    const key = uid(u), item = 'agents:' + id;
    const group = markOf(sa.userMarks, key, 'agents:');
    if (group === 'saving') return;
    if (group === 'waiting') { await reverify(); return; }
    if (group === 'unverified') {
      const self = mark(u, item);
      if (!(await reverify()) || self) return;
      u = byId(key);
      if (!u) return;
    }
    const want = !(u.agents || []).includes(id);
    const next = want ? [...(u.agents || []), id] : u.agents.filter((x) => x !== id);
    await change(key, item, { path: '/api/admin/user/agents', body: { agents: next }, apply: (x, r) => { x.agents = Array.isArray(r.agents) ? r.agents : next; }, holds: (x) => !!x && (x.agents || []).includes(id) === want });
  }
  // —— 额度（三端拆分 P4）：个人覆盖。空 = 跟默认；0 = 对他不限；数字 = 他的上限 ——
  let defaults = $state(null);        // 策略里的默认额度（输入框占位符显示用）；null = 没读到，不能写成「默认不限」
  $effect(() => { sa.tick; api.get('/api/admin/policy').then((r) => { defaults = r?.policy?.quota || {}; }).catch(() => {}); });
  let qEdit = $state(null);           // { name, dayTurns, weekTurns, dayCostUsd, weekCostUsd }
  $effect(() => { if (qEdit) return pushBackLayer(() => { qEdit = null; }, { name: 'sa-quota-edit' }); });
  const Q_FIELDS = [
    { k: 'dayTurns', label: t('单日轮次上限') }, { k: 'weekTurns', label: t('近 7 日轮次上限') },
    { k: 'dayCostUsd', label: t('单日费用上限（美元）') }, { k: 'weekCostUsd', label: t('近 7 日费用上限（美元）') },
    { k: 'dayMedia', label: t('单日媒体生成上限') }, { k: 'dayVideo', label: t('单日视频生成上限') },
  ];
  // 成员允许了管理员什么（开源路线 S2-7，后端 runtime/admin-access.mjs）：只读展示，开关在成员自己的设置里
  const ACCESS_LABELS = () => [['view', t('查看对话内容')], ['assist', t('代发消息与回答')], ['device', t('查看其电脑')]];
  const accessLine = (u) => {
    const a = u.adminAccess || {};
    const on = ACCESS_LABELS().filter(([k]) => a[k]).map(([, l]) => l);
    return on.length ? t('已允许：{list}', { list: on.join(' · ') }) : t('仅可查看会话标题、时间与用量');
  };
  function editQuota(u) {
    const q = u.quota || {};
    qEdit = { name: u.name, ...Object.fromEntries(Q_FIELDS.map((f) => [f.k, q[f.k] ?? ''])) };
  }
  async function saveQuota(reset = false) {
    const q = reset ? null : Object.fromEntries(Q_FIELDS.map((f) => [f.k, qEdit[f.k]]));
    if (await post('/api/admin/user/quota', { name: qEdit.name, quota: q }, reset ? t('已恢复默认额度') : t('已保存额度'))) qEdit = null;
  }
  const phDefault = (k) => !defaults ? '' : (defaults[k] ? t('默认 {value}', { value: defaults[k] }) : t('默认不限'));
  // 表格里「今天 3/20 · 7 天 9/100」：有上限才显示分母
  function quotaLine(u) {
    const n = u.quotaNow; if (!n) return '';
    const l = n.limits || {};
    return t('今日 {day} 轮 · 近 7 日 {week} 轮', { day: n.today.turns + (l.dayTurns ? '/' + l.dayTurns : ''), week: n.week.turns + (l.weekTurns ? '/' + l.weekTurns : '') });
  }
  const quotaHot = (u) => { const n = u.quotaNow; const l = n?.limits || {}; return !!n && ((l.dayTurns && n.today.turns >= l.dayTurns) || (l.weekTurns && n.week.turns >= l.weekTurns) || (l.dayCostUsd && n.today.costUsd >= l.dayCostUsd) || (l.weekCostUsd && n.week.costUsd >= l.weekCostUsd)); };
  // 服务账号这类单个开关
  function toggleFlag(u, field, okMsg) {
    const m = mark(u, field);
    if (m === 'saving') return;
    if (m) { reverify(); return; }
    const want = !u[field];
    change(uid(u), field, { path: '/api/admin/user/' + field, body: { [field]: want }, apply: (x) => { x[field] = want; }, holds: (x) => !!x && !!x[field] === want, okMsg });
  }
  async function toggleService(u) {
    // 主机形态下取消服务账号 = 这个账号立刻登不上了，问一句。
    if (!mark(u, 'service') && u.service && !sa.multiUser && !(await saConfirm(t('取消 {name} 的服务账号身份？', { name: u.name }), t('此服务器未启用多用户，取消后该账号将立即退出登录且无法再次登录。'), { yes: t('取消服务账号'), danger: true }))) return;
    toggleFlag(u, 'service', u.service ? t('已取消服务账号') : t('已设为服务账号'));
  }
  async function doReset() {
    const { name, pw } = resetModal || {};
    if (!pw) { saToast(t('密码不能为空'), true); return; }
    if (await post('/api/admin/user/reset', { name, password: pw }, t('已重置密码'))) resetModal = null;
  }
  // 删号联动清理（S2-4）：登录、设备、端口转发、在跑的对话、邀请记录、用量一并收掉；数据归档，或选了才一起删。
  function doDelete() {
    const { name, id, mode } = delModal || {};
    delModal = null;
    change(id, 'delete', {
      path: '/api/admin/user/delete', body: { mode: mode === 'purge' ? 'purge' : 'archive' },
      apply: () => { sa.users = sa.users.filter((x) => uid(x) !== id); }, holds: (x) => !x,
      timeoutMs: 120000,   // 要等他的页面断开、停掉在跑的对话，再动目录
      onSaved: (r) => reportDeleted(name, r),
    });
  }
  function reportDeleted(name, r) {
    if (!r) saToast(t('已删除 {name}，但未收到数据处理结果', { name }), true);
    else if (r.dataError) saToast(t('已删除 {name}，但数据处理未完成：{reason}', { name, reason: tr(r.dataError) }), true);
    // 他还有页面连着（手机切后台之类）：目录等连接断开后自动处理（account-lifecycle finishPendingData）
    else if (r.data === 'pending') saToast(r.want === 'archive' ? t('已删除 {name}。该用户仍有页面处于打开状态，断开连接后数据将自动归档。', { name }) : t('已删除 {name}。该用户仍有页面处于打开状态，断开连接后数据将自动删除。', { name }));
    else saToast(r.data === 'archived' ? t('已删除 {name}，数据已归档', { name }) : t('已删除 {name}', { name }));
  }
  // 删除弹窗里的「停用账号」：多数时候要的只是让他进不来
  function disableInstead() {
    const u = byId(delModal?.id);
    delModal = null;
    if (u && !u.disabled) setDisabled(u);
  }
  async function doCreate() {
    const c = createModal || {};
    if (!c.name || !c.pw) { saToast(t('用户名和密码不能为空'), true); return; }
    if (c.tier === 'pro' && !(await confirmFull(t('新建完全信任账号？')))) return;
    if (await post('/api/admin/user/create', { name: c.name, password: c.pw, tier: c.tier, ...(c.tier === 'pro' ? { ack: true } : {}), service: c.service || !sa.multiUser }, t('已创建账号 {name}', { name: c.name }))) createModal = null;
  }

  // —— 名单读到哪一步 ——
  const list = $derived(usersView({ count: sa.users.length, usersAt: sa.usersAt, usersErr: sa.usersErr }));
  const loadErr = $derived(!sa.usersErr ? '' : reasonOf(sa.usersErr.kind, sa.usersErr.text));
  const loadedAt = $derived(sa.usersAt ? new Date(sa.usersAt).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) : '');
  const markNote = (m) => (m === 'saving' ? t('正在保存，待确认') : m === 'waiting' ? t('服务器尚未响应，仍在确认') : t('尚未核实，点击重新核实'));
  const unsure = (m) => m === 'waiting' || m === 'unverified';
</script>

{#snippet tierBadge(tier)}
  {#if tier === 'user'}<span class="sa-badge">{t('普通')}</span>
  {:else if tier === 'admin'}<span class="sa-badge blue">admin</span>
  {:else}<span class="sa-badge amber">{t('完全信任')}</span>{/if}
{/snippet}

{#snippet check(on, dis, m = '')}
  <span class="ack" class:on class:dis class:saving={m === 'saving'} class:unsure={unsure(m)} aria-hidden="true">
    {#if on}<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>{/if}
  </span>
{/snippet}

{#snippet retry()}
  <button class="sa-btn sm" onclick={reverify} disabled={sa.usersLoading}>{sa.usersLoading ? t('正在读取…') : t('重试')}</button>
{/snippet}

<SaAccess />

<div class="sa-card">
  <div class="sa-card-h uhead">
    <span class="uhead-t">{sa.multiUser ? tc('admin', '账号') : tc('admin', '服务账号')}</span>
    <span class="sa-sp"></span>
    <span class="uhead-acts">
      <button class="sa-btn sm" onclick={() => { createModal = { name: '', pw: '', tier: 'user', service: !sa.multiUser }; }}>{sa.multiUser ? t('＋ 新建账号') : t('＋ 新建服务账号')}</button>
      {#if sa.multiUser}
        <button class="sa-btn sm pri" onclick={() => genInvite('user')} disabled={busy}>{regClosed ? t('开放注册并生成普通邀请码') : t('＋ 普通邀请码')}</button>
        <button class="sa-btn sm" onclick={() => genInvite('pro')} disabled={busy}>{regClosed ? t('开放注册并生成完全信任邀请码') : t('＋ 完全信任邀请码')}</button>
      {/if}
    </span>
  </div>
  {#if list.stale}
    <div class="stale" role="status"><span>{t('列表未更新：{reason}。当前显示 {time} 读取的数据。', { reason: loadErr, time: loadedAt })}</span>{@render retry()}</div>
  {/if}
  {#if list.view === 'loading'}
    <div class="sa-empty" role="status">{t('正在加载…')}</div>
  {:else if list.view === 'failed'}
    <div class="sa-empty failed" role="alert"><span>{t('账号列表读取失败：{reason}', { reason: loadErr })}</span>{@render retry()}</div>
  {:else if list.view === 'empty'}
    <div class="sa-empty">{!sa.multiUser ? t('暂无服务账号') : regClosed ? t('暂无账号。可新建账号，或开放注册后生成邀请码。') : t('暂无账号。可生成邀请码供对方注册，或新建账号。')}</div>
  {:else}
    <div class="sa-thead ucols"><span>{t('用户名')}</span><span>{tc('admin', '档位')}</span><span>{t('状态')}</span><span>{t('可用 agent')}</span><span>{t('用量')}</span><span></span></div>
    {#each sa.users as u (u.id || u.name)}
      {@const offBySwitch = !sa.multiUser && !u.service}
      {@const rm = rowMark(u)}
      <div class="sa-tr ucols">
        <b class="sa-trunc" title={u.id && u.id !== u.name ? t('账号 ID：{id}', { id: u.id }) : ''}>{u.name}{#if u.service}<span class="svc">{t('服务')}</span>{/if}</b>
        <span>{@render tierBadge(u.tier)}{#if u.trustPending}<span class="pend">{t('待确认')}</span>{/if}</span>
        <span>
          {#if u.disabled}<span class="sa-badge red">{t('已停用')}</span>
          {:else if offBySwitch}<span class="sa-badge gray">{t('无法登录')}</span>
          {:else}<span class="sa-badge green">{tc('admin', '正常')}</span>{/if}
          {#if rm}<span class="pend" class:dim={rm === 'saving'}>{rm === 'waiting' ? t('仍在确认') : rm === 'unverified' ? t('尚未核实') : mark(u, 'delete') ? t('正在删除…') : t('正在保存…')}</span>{/if}
        </span>
        <span class="agents sa-trunc">{effective(u).map((id) => AGENT_LABEL[id] || id).join(' · ') || '—'}</span>
        <span class="usecell" title={t('累计 {tokens} tokens · ${cost}', { tokens: fmtNum(u.usage?.tokens), cost: (u.usage?.costUsd || 0).toFixed(2) })}>
          <span class:hot={quotaHot(u)}>{quotaLine(u)}</span>
          <small class="sa-mono sa-dim">{t('累计 ${cost}', { cost: (u.usage?.costUsd || 0).toFixed(2) })}</small>
        </span>
        <span class="acts">
          <button class="sa-btn sm" class:pri={open === u.name} onclick={() => { open = open === u.name ? '' : u.name; }}>{open === u.name ? t('收起') : t('管理')}</button>
        </span>
      </div>
      {#if open === u.name}
        {@const agentsBusy = ['saving', 'waiting'].includes(markOf(sa.userMarks, uid(u), 'agents:'))}
        {@const svcM = mark(u, 'service')}
        <div class="perm">
          {#if unsure(rm)}
            <div class="stale in" role="status"><span>{t('部分更改尚未核实，当前显示上次确认的设置。')}</span><button class="sa-btn sm" onclick={reverify} disabled={sa.usersLoading}>{sa.usersLoading ? t('正在读取…') : t('重新核实')}</button></div>
          {/if}
          <div class="perm-acts">
            {#if u.trustPending}<button class="sa-btn sm pri" disabled={!!mark(u, 'tier')} onclick={() => ackTrust(u)}>{t('保留完全信任')}</button>{/if}
            <button class="sa-btn sm" disabled={!!mark(u, 'tier')} onclick={() => setTier(u)}>{u.tier === 'user' ? t('升级为完全信任（开放命令行）') : t('降级为普通（收回命令行）')}</button>
            <button class="sa-btn sm" onclick={() => { resetModal = { name: u.name, pw: '' }; }}>{t('重置密码')}</button>
            <button class="sa-btn sm" onclick={() => { renameModal = { name: u.name, id: uid(u), next: u.name }; }}>{t('修改登录名')}</button>
            <button class="sa-btn sm" disabled={!!mark(u, 'disabled')} onclick={() => setDisabled(u)}>{u.disabled ? t('启用账号') : t('停用账号')}</button>
            <button class="sa-btn sm dgr" disabled={!!mark(u, 'delete')} onclick={() => { delModal = { name: u.name, id: uid(u), mode: 'archive' }; }}>{t('删除')}</button>
          </div>
          {#if u.tier !== 'user'}<div class="trust-note">{FULL_WHAT()}</div>{/if}
          <div class="perm-h">{t('可用 agent')}</div>
          <div class="perm-grid">
            {#each sa.agentStatus as a (a.id)}
              {@const can = grantable(a, u)}
              {@const dis = !can || !a.enabled}
              {@const on = (u.agents || []).includes(a.id) && can}
              {@const m = mark(u, 'agents:' + a.id)}
              <button class="perm-it" class:dis disabled={!can} aria-disabled={agentsBusy} aria-busy={m === 'saving'} onclick={() => toggleAgent(u, a.id)}>
                {@render check(on, dis, m)}
                <span class="perm-tx">
                  <span>{a.label}</span>
                  <small class:unsure={unsure(m)}>{m ? markNote(m) : !a.multiUser ? t('仅管理员（尚不支持多用户）') : a.boxClosed ? t('尚未在成员沙箱中开放') : !can ? t('仅限完全信任档') : !a.enabled ? t('已全局关闭，勾选后暂不生效') : on ? t('可用') : t('未授权')}</small>
                </span>
              </button>
            {/each}
          </div>
          <div class="perm-h">{t('其他')}</div>
          <div class="perm-grid">
            <button class="perm-it" aria-disabled={svcM === 'saving'} aria-busy={svcM === 'saving'} onclick={() => toggleService(u)}>
              {@render check(u.service, false, svcM)}
              <span class="perm-tx"><span>{t('服务账号')}</span>{#if svcM}<small class:unsure={unsure(svcM)}>{markNote(svcM)}</small>{/if}</span>
            </button>
          </div>
          <div class="perm-h">{t('管理员可见性')}</div>
          <div class="perm-acts"><span class="qnow">{accessLine(u)}</span></div>
          <div class="qhint">{t('由成员在「设置 › 账户 › 管理员可见性」中设置。你每次查看内容、代发消息、代为回答或查看其电脑，都会记入该成员的访问记录。服务账号默认全部允许。')}</div>
          <div class="perm-h">{tc('admin', '额度')}{#if u.quota}<span class="own">{t('已自定义')}</span>{/if}</div>
          {#if qEdit?.name === u.name}
            <div class="qgrid">
              {#each Q_FIELDS as f (f.k)}
                <label class="qf"><span>{f.label}</span><input class="sa-in" type="number" min="0" placeholder={phDefault(f.k)} bind:value={qEdit[f.k]} /></label>
              {/each}
            </div>
            <div class="perm-acts">
              <button class="sa-btn sm pri" onclick={() => saveQuota(false)}>{t('保存')}</button>
              {#if u.quota}<button class="sa-btn sm" onclick={() => saveQuota(true)}>{t('恢复默认')}</button>{/if}
              <button class="sa-btn sm ghost" onclick={() => { qEdit = null; }}>{t('取消')}</button>
            </div>
            <div class="qhint">{t('留空表示使用「额度与注册」中的默认值，填写 0 表示对该用户不限。')}</div>
          {:else}
            <div class="perm-acts">
              <span class="qnow">{quotaLine(u)}{u.quotaNow?.today?.costUsd ? ' · ' + t('今日 ${cost}', { cost: u.quotaNow.today.costUsd.toFixed(2) }) : ''}</span>
              <button class="sa-btn sm" onclick={() => editQuota(u)}>{t('调整额度')}</button>
            </div>
          {/if}
        </div>
      {/if}
    {/each}
    <div style="height:8px"></div>
  {/if}
</div>

{#if sa.multiUser}
  <div class="sa-card" style="margin-top:12px">
    <div class="sa-card-h">{tc('admin', '邀请码')}{#if regClosed}<span class="pend">{t('注册已关闭')}</span>{/if}</div>
    {#if !sa.usersAt}
      <div class="sa-empty">{sa.usersErr ? t('读取失败') : t('正在加载…')}</div>
    {:else if !sa.invites.length}
      <div class="sa-empty">{t('无')}</div>
    {:else}
      <div class="sa-thead icols"><span>{t('邀请码')}</span><span>{tc('admin', '档位')}</span><span>{t('状态')}</span><span>{tc('名词', '创建')}</span></div>
      {#each sa.invites as i (i.code)}
        <div class="sa-tr icols">
          <span class="sa-hrow"><span class="sa-mono">{i.code}</span>{#if !i.used && !i.expired}<button class="sa-btn sm ghost" onclick={() => copyText(i.code)}>{t('复制')}</button>{/if}{#if !i.used}<button class="sa-btn sm ghost" onclick={() => revokeInvite(i)}>{t('作废')}</button>{/if}</span>
          <span>{#if !i.setupFor}{@render tierBadge(i.tier)}{/if}</span>
          <span class="istat">{#if i.used}<span class="sa-badge gray">{t('已用')}{i.usedBy ? ' · ' + i.usedBy : ''}</span>{:else if i.expired}<span class="sa-badge gray">{t('已过期')}</span>{:else}{@const shut = regClosed && !i.setupFor}<span class="sa-badge" class:green={!shut} class:gray={shut} title={shut ? t('注册已关闭，邀请码暂不可用') : i.expiresAt ? t('{date} 到期', { date: fmtDate(i.expiresAt) }) : t('旧版邀请码，永不过期')}>{t('未使用')}</span>{#if i.legacyFull}<span class="pend" title={t('升级前生成的完全信任邀请码，永不过期；用其注册的账号将立即获得命令行权限，等同管理员。如不再需要，请作废。')}>{t('旧版 · 永久有效 · 等同管理员')}</span>{/if}{/if}{#if i.setupFor && !i.used}<span class="pend">{t('仅供 {name} 设置密码', { name: sa.users.find((u) => u.id === i.setupFor)?.name || i.setupFor })}</span>{/if}</span>
          <span class="sa-dim">{fmtAgo(i.created)}</span>
        </div>
      {/each}
      <div style="height:8px"></div>
    {/if}
  </div>
{:else}
  <div class="sa-foot">{t('此服务器未启用多用户：注册与邀请码不可用，仅管理员（访问令牌或扫码）与服务账号可以登录。')}</div>
{/if}

<SaAdminSessions />

<!-- 新建账号 -->
{#if createModal}
  <button class="sa-mask" aria-label={t('关闭')} onclick={() => (createModal = null)}></button>
  <div class="sa-modal">
    <h3>{sa.multiUser ? t('新建账号') : t('新建服务账号')}</h3>
    <input class="sa-in" type="text" placeholder={t('用户名（字母 / 数字 / _ -）')} bind:value={createModal.name} />
    <input class="sa-in" type="text" placeholder={t('密码（至少 8 位）')} bind:value={createModal.pw} onkeydown={(e) => { if (e.key === 'Enter') doCreate(); }} />
    <div class="sa-hrow">
      <button class="sa-chip-btn" class:on={createModal.tier === 'user'} onclick={() => { createModal.tier = 'user'; }}>{t('普通（无命令行）')}</button>
      <button class="sa-chip-btn" class:on={createModal.tier === 'pro'} onclick={() => { createModal.tier = 'pro'; }}>{t('完全信任（有命令行）')}</button>
    </div>
    {#if sa.multiUser}
      <label class="purge"><input type="checkbox" bind:checked={createModal.service} />{t('服务账号（供程序使用，例如 QQ 机器人）')}</label>
    {/if}
    <div class="acts">
      <button class="sa-btn" onclick={() => (createModal = null)}>{t('取消')}</button>
      <button class="sa-btn pri" onclick={doCreate}>{t('创建账号')}</button>
    </div>
  </div>
{/if}

<!-- 邀请码结果 -->
{#if inviteModal}
  <button class="sa-mask" aria-label={t('关闭')} onclick={() => (inviteModal = null)}></button>
  <div class="sa-modal">
    <h3>{t('邀请码已生成')}</h3>
    <p>{inviteModal.tier === 'pro' ? t('完全信任（有命令行）单次邀请码，注册时填入：') : t('普通（无命令行）单次邀请码，注册时填入：')}{#if inviteModal.expiresAt}<br /><small class="sa-dim">{t('{date} 前有效', { date: fmtDate(inviteModal.expiresAt) })}</small>{/if}</p>
    <div class="sa-hrow">
      <code class="sa-mono invite-code">{inviteModal.code}</code>
      <button class="sa-btn pri" onclick={() => copyText(inviteModal.code)}>{t('复制')}</button>
    </div>
    <div class="acts"><button class="sa-btn" onclick={() => (inviteModal = null)}>{t('关闭')}</button></div>
  </div>
{/if}

<!-- 改密 -->
{#if resetModal}
  <button class="sa-mask" aria-label={t('关闭')} onclick={() => (resetModal = null)}></button>
  <div class="sa-modal">
    <h3>{t('为 {name} 设置新密码', { name: resetModal.name })}</h3>
    <input class="sa-in" type="text" placeholder={t('新密码')} bind:value={resetModal.pw}
      onkeydown={(e) => { if (e.key === 'Enter') doReset(); }} />
    <div class="acts">
      <button class="sa-btn" onclick={() => (resetModal = null)}>{t('取消')}</button>
      <button class="sa-btn pri" onclick={doReset}>{tc('admin', '重置')}</button>
    </div>
  </div>
{/if}

<!-- 删除：登录、设备、端口转发、在跑的对话、邀请记录、用量一并收掉；数据默认归档，永久清除要主动选 -->
{#if delModal}
  <button class="sa-mask" aria-label={t('关闭')} onclick={() => (delModal = null)}></button>
  <div class="sa-modal">
    <h3>{t('删除账号「{name}」？', { name: delModal.name })}</h3>
    <p>{t('该用户将立即退出登录，运行中的对话将中止；其登记的电脑、端口转发、已用邀请记录与用量将一并删除。该账号 ID 不再复用，同名用户重新注册无法获取其任何数据。')}</p>
    <label class="purge keep">
      <input type="radio" name="del-mode" value="archive" bind:group={delModal.mode} />
      {t('归档数据：将该用户的整个目录移至 _archive 文件夹，仅管理员可访问')}
    </label>
    <label class="purge">
      <input type="radio" name="del-mode" value="purge" bind:group={delModal.mode} />
      {t('同时删除对话、文件与媒体（不可恢复）')}
    </label>
    {#if !byId(delModal.id)?.disabled}
      <div class="instead">
        <span>{t('如仅需暂停访问，可停用账号，数据保留且可随时重新启用。')}</span>
        <button class="sa-btn sm" onclick={disableInstead} disabled={!!sa.userMarks[delModal.id]?.disabled}>{t('停用账号')}</button>
      </div>
    {/if}
    <div class="acts">
      <button class="sa-btn" onclick={() => (delModal = null)}>{t('取消')}</button>
      <button class="sa-btn dgr" onclick={doDelete}>{delModal.mode === 'purge' ? t('永久删除') : t('删除并归档')}</button>
    </div>
  </div>
{/if}

<!-- 改登录名：账号 id、目录、对话、设备都不动 -->
{#if renameModal}
  <button class="sa-mask" aria-label={t('关闭')} onclick={() => (renameModal = null)}></button>
  <div class="sa-modal">
    <h3>{t('修改 {name} 的登录名', { name: renameModal.name })}</h3>
    <p>{t('仅修改登录名，该用户的对话、文件、设备与用量不受影响。下次登录时需使用新登录名。')}</p>
    <input class="sa-in" type="text" placeholder={t('新登录名（字母 / 数字 / _ -）')} bind:value={renameModal.next}
      onkeydown={(e) => { if (e.key === 'Enter') doRename(); }} />
    <div class="acts">
      <button class="sa-btn" onclick={() => (renameModal = null)}>{t('取消')}</button>
      <button class="sa-btn pri" onclick={doRename}>{t('重命名')}</button>
    </div>
  </div>
{/if}

<style>
  /* 档位列：「完全信任」徽章 + 「待确认」小签，放不下就折行 */
  :global(.sa-root) .ucols { grid-template-columns: minmax(90px, 1fr) 96px 76px minmax(120px, 1.2fr) minmax(110px, .9fr) 84px; }
  /* 英文「状态」徽章（Can’t sign in / Disabled，等宽字）比 76px 宽：只在英文界面放宽这一列，中文不变 */
  :global(.sa-root) .ucols:lang(en) { grid-template-columns: minmax(90px, 1fr) 104px 112px minmax(120px, 1.2fr) minmax(110px, .9fr) 84px; }
  :global(.sa-root) .icols { grid-template-columns: minmax(180px, 1.4fr) 96px minmax(100px, 1fr) 90px; }
  :global(.sa-root) .ucols > :nth-child(2) { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; min-width: 0; }
  :global(.sa-root) .ucols > :nth-child(3) { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; min-width: 0; }
  :global(.sa-root) .ucols > :nth-child(2) .pend, :global(.sa-root) .ucols > :nth-child(3) .pend { margin-left: 0; }
  /* 弹窗里的两颗档位芯片英文更长：英文界面窄屏允许折行（只在 :lang(en) 下，中文外观不变） */
  .sa-modal .sa-hrow:lang(en) { flex-wrap: wrap; }
  /* 末列定宽：每行是独立网格，auto 列在表头（空）和数据行（按钮）里宽度不同，整表就错位 */
  .acts { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
  /* 标题栏：标题不许被按钮挤成竖排；按钮组窄屏时整组换到下一行 */
  .uhead { flex-wrap: wrap; row-gap: 8px; padding-bottom: 6px; }
  .uhead-t { white-space: nowrap; }
  .uhead-acts { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
  .perm-acts { display: flex; gap: 6px; flex-wrap: wrap; padding: 2px 0 8px; }
  .agents { font-size: 12.5px; color: var(--sa-tx2); }
  .svc { margin-left: 6px; font-size: 10.5px; font-weight: 600; padding: 1px 7px; border-radius: 20px; background: var(--sa-fill); color: var(--sa-tx2); vertical-align: 1px; }
  .invite-code { flex: 1; font-size: 17px; background: var(--sa-field); padding: 11px 14px; border-radius: 12px; letter-spacing: .5px; }
  .purge { display: flex; align-items: flex-start; gap: 9px; font-size: 14px; line-height: 1.45; color: var(--sa-tx); cursor: pointer; }
  .purge input { width: 17px; height: 17px; margin-top: 1px; flex: none; accent-color: var(--sa-red); }
  .purge.keep input { accent-color: var(--sa-accent); }
  .pend { margin-left: 6px; font-size: 10.5px; font-weight: 600; padding: 1px 7px; border-radius: 20px; background: color-mix(in srgb, var(--sa-warn) 15%, transparent); color: var(--sa-warn); vertical-align: 1px; white-space: nowrap; }
  .pend.dim { background: var(--sa-fill); color: var(--sa-tx2); }
  /* 名单没读到 / 有更改没核实：一句话加一个重试 */
  .stale, .instead { display: flex; align-items: center; gap: 10px; font-size: 12.5px; line-height: 1.5; }
  .stale { color: var(--sa-warn); padding: 8px 18px 4px; }
  .stale.in { padding: 0 2px 8px; }
  .stale span, .instead span { flex: 1; min-width: 0; }
  .stale .sa-btn, .instead .sa-btn { flex: none; }
  .instead { color: var(--sa-tx2); padding-top: 12px; border-top: 1px solid var(--sa-sep); }
  .failed { display: flex; flex-direction: column; align-items: center; gap: 10px; }
  .trust-note { font-size: 12px; line-height: 1.55; color: var(--sa-warn); margin: -2px 2px 8px; }
  /* 邀请码状态列：「未使用」+「老码·不过期·等同管理员」放不下就折行 */
  .istat { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; min-width: 0; }
  .istat .pend { margin-left: 0; white-space: normal; }
  /* 按人授权面板：挂在该用户那一行下面 */
  .perm { margin: 2px 18px 12px; padding: 10px 12px 12px; border-radius: 16px; background: var(--sa-soft); box-shadow: inset 0 0 0 .5px var(--sa-hair); }
  .perm-h { font-size: 12px; font-weight: 600; color: var(--sa-tx3); padding: 6px 2px 6px; }
  .perm-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 6px; margin-bottom: 6px; }
  .perm-it { display: flex; align-items: center; gap: 10px; padding: 9px 10px; border-radius: 12px; border: 0; background: var(--sa-card);
    box-shadow: inset 0 0 0 .5px var(--sa-hair); color: var(--sa-tx); font: inherit; text-align: left; cursor: pointer; }
  .perm-it:hover:not(:disabled) { background: color-mix(in srgb, var(--sa-card) 92%, var(--sa-tx)); }
  .perm-it:disabled { cursor: default; }
  .perm-it.dis .perm-tx { opacity: .45; }
  .perm-tx { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; font-size: 14px; }
  .perm-tx small { font-size: 12px; line-height: 1.4; color: var(--sa-tx2); }
  .ack { width: 22px; height: 22px; border-radius: 50%; flex: none; display: flex; align-items: center; justify-content: center;
    box-shadow: inset 0 0 0 1.5px var(--sa-track); color: var(--sa-on-accent); }
  .ack.on { background: var(--sa-accent); box-shadow: none; }
  .ack.on.dis { opacity: .45; }
  .ack.saving { opacity: .45; }
  .ack.unsure { box-shadow: 0 0 0 1.5px var(--sa-card), 0 0 0 3px var(--sa-warn); }
  .perm-tx small.unsure { color: var(--sa-warn); }
  .perm-it[aria-disabled="true"] { cursor: default; }
  .ack :global(svg) { width: 12px; height: 12px; }
  @media (max-width: 1080px) {
    :global(.sa-root) .ucols { grid-template-columns: minmax(80px, 1fr) 84px 70px 84px; }
    :global(.sa-root) .ucols:lang(en) { grid-template-columns: minmax(80px, 1fr) 92px 108px 84px; }
    :global(.sa-root) .ucols > :nth-child(4), :global(.sa-root) .ucols > :nth-child(5) { display: none; }
  }
  .usecell { display: flex; flex-direction: column; gap: 1px; min-width: 0; font-size: 12px; color: var(--sa-tx2); }
  .usecell .hot { color: var(--sa-red); }
  .usecell small { font-size: 11px; }
  .own { margin-left: 8px; font-size: 11px; font-weight: 600; padding: 1px 7px; border-radius: 20px; color: var(--sa-tx2); background: var(--sa-fill); }
  .qgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 8px; margin-bottom: 8px; }
  .qf { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--sa-tx2); }
  .qf .sa-in { height: 38px; }
  .qhint { font-size: 11.5px; color: var(--sa-tx3); margin: -2px 0 8px; }
  .qnow { flex: 1; min-width: 0; font-size: 13px; color: var(--sa-tx2); }

  /* 手机：表格改成两行列表——名字一行，档位 + 状态一行，「管理」靠右跨两行；表头不显示 */
  @media (max-width: 699px) {
    .uhead-acts { flex-basis: 100%; justify-content: flex-start; }
    :global(.sa-root) .sa-thead.ucols, :global(.sa-root) .sa-thead.icols { display: none; }
    :global(.sa-root) .sa-tr.ucols { grid-template-columns: auto auto minmax(0, 1fr) auto; grid-template-areas: "n n n a" "t s . a"; row-gap: 6px; padding-top: 12px; padding-bottom: 12px; }
    :global(.sa-root) .sa-tr.ucols > :nth-child(1) { grid-area: n; font-size: 15px; }
    :global(.sa-root) .sa-tr.ucols > :nth-child(2) { grid-area: t; }
    :global(.sa-root) .sa-tr.ucols > :nth-child(3) { grid-area: s; }
    :global(.sa-root) .sa-tr.ucols > :nth-child(6) { grid-area: a; }
    :global(.sa-root) .sa-tr.icols { grid-template-columns: auto minmax(0, 1fr); grid-template-areas: "c c" "t s"; row-gap: 6px; }
    :global(.sa-root) .sa-tr.icols > :nth-child(1) { grid-area: c; }
    :global(.sa-root) .sa-tr.icols > :nth-child(2) { grid-area: t; }
    :global(.sa-root) .sa-tr.icols > :nth-child(3) { grid-area: s; }
    :global(.sa-root) .sa-tr.icols > :nth-child(4) { display: none; }
    .perm { margin-left: 12px; margin-right: 12px; }
  }
</style>
