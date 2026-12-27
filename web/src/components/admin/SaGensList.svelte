<script>
  // 活跃生成列表（总览/活跃进程共用）。withStop 时带「中止」按钮。
  import { api } from '../../lib/api.js';
  import { sa, liveGens, fmtDur, saToast, saConfirm, loadActive } from '../../lib/serverAdmin.svelte.js';
  import { t, tr } from '../../lib/i18n.js';

  let { gens = [], withStop = false } = $props();
  const live = $derived(liveGens(gens));
  // 'u:<账号 id>' → 登录名（S2-4：新账号 id = 名字-随机串）；用户列表没拉过就显示 id
  const ownerName = (key) => { const id = String(key || '').replace(/^agy:/, '').replace(/^u:/, ''); return sa.users.find((u) => (u.id || u.name) === id)?.name || id; };
  const isAgy = (key) => String(key || '').startsWith('agy:');

  async function stopGen(g) {
    if (!(await saConfirm(t('中止此对话？'), t('本轮将立即停止，未完成的内容不会继续生成；已执行的命令与文件改动不会撤销。'), { yes: t('中止'), danger: true }))) return;
    // 确认期间列表仍在轮询：这一轮已结束就不发，免得中止到同一会话的下一轮（下一轮的用时比确认前短）
    // 有起步时刻的认它：刚起步的一轮这时可能才拿到编号，还是同一轮。旧服务器没有时刻，只能比编号
    const now = liveGens(sa.gens).find((x) => x.key === g.key && (g.startedAt ? x.startedAt === g.startedAt : x.sessionId === g.sessionId && !(x.elapsedMs < g.elapsedMs)));
    if (!now) { saToast(t('对话状态已变化，未执行中止'), true); return; }
    try {
      // 刚起步的一轮还没有编号，只给 key 会把这个人别的对话一起停掉
      const r = await api.post('/api/admin/stop', { key: g.key, sessionId: now.sessionId || undefined, startedAt: g.startedAt || undefined });
      saToast(r.ok ? t('已中止 {key}', { key: g.key }) : (tr(r.error) || t('中止失败')), !r.ok);
    } catch (e) { saToast(t('中止失败：{reason}', { reason: tr(e?.message || e) }), true); }
    setTimeout(loadActive, 350);
  }
</script>

{#if !live.length}
  <div class="sa-empty">{t('暂无运行中的 agent 对话')}</div>
{:else}
  <div class="glist">
    {#each live as g (g.key + '|' + (g.startedAt || g.sessionId || ''))}
      <div class="grow">
        {#if isAgy(g.key)}<span class="sa-badge blue">Antigravity · {ownerName(g.key)}</span>
        {:else if g.key === 'admin'}<span class="sa-badge blue">Claude · admin</span>
        {:else}<span class="sa-badge purple">{ownerName(g.key)}</span>{/if}
        <span class="sa-mono sa-dim sid">{(g.sessionId || '').slice(0, 8) || '—'}</span>
        <!-- hidden：成员没允许管理员看内容（S2-7），提问原文不给 -->
        <span class="sa-trunc req" title={g.userText || ''}>{g.hidden ? t('（内容未授权查看）') : (g.userText || '—')}</span>
        <span class="sa-mono elapsed"><span class="sa-live"></span>{fmtDur(g.elapsedMs)}</span>
        <span class="sa-mono sa-dim subs" title={t('订阅连接数')}>{g.subscribers}</span>
        {#if withStop}
          <button class="sa-btn sm dgr" onclick={() => stopGen(g)}>{t('中止')}</button>
        {/if}
      </div>
    {/each}
  </div>
{/if}

<style>
  .glist { padding: 4px 18px 8px; display: flex; flex-direction: column; }
  .grow { display: flex; align-items: center; gap: 12px; padding: 10px 0; position: relative; font-size: 13.5px; }
  .grow + .grow::before { content: ''; position: absolute; top: 0; left: 0; right: -18px; height: 1px; background: var(--sa-sep); }
  .sid { width: 72px; flex: none; }
  .req { flex: 1; min-width: 0; color: var(--sa-tx); }
  .elapsed { flex: none; display: inline-flex; align-items: center; gap: 7px; }
  .subs { width: 22px; text-align: right; flex: none; }
  /* 手机：谁 + 用时 + 中止一行，提问原文换到第二行 */
  @media (max-width: 699px) {
    .grow { flex-wrap: wrap; row-gap: 5px; }
    .sid, .subs { display: none; }
    .elapsed { margin-left: auto; }
    .req { order: 9; flex-basis: 100%; color: var(--sa-tx2); }
  }
</style>
