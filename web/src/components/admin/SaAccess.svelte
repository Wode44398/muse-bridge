<script>
  // 「给别人用」（开源路线 S2-3）+ 隔离等级说明（S2-2）+ 待确认的完全信任账号（N12）。挂在「用户」页最上面。
  // 数据面 /api/admin/access（routes/admin-accounts.mjs）：开关写进 config.json 的 features.multiUser，
  // 与安装时选的「给谁用」是同一个设置；重启服务端后生效（启动时冻结，运行中切换会让一半的接口看到旧值）。
  // 部署方接管时（服务端带 managed:{ hint }，如 Muse Bridge 由部署脚本管多人 / 单人）只读：开关换成徽标 + 部署方给的那句话。
  import { api } from '../../lib/api.js';
  import { managedHint } from '../../lib/deployFlags.js';
  import { sa, saToast, saConfirm, loadUsers } from '../../lib/serverAdmin.svelte.js';
  import { t, tr } from '../../lib/i18n.js';

  let st = $state(null);   // { multiUser, next, pendingRestart, saved, deploy, isolation, trustPending, supervisor, managed }
  let busy = $state(false);

  async function load() { try { st = await api.get('/api/admin/access'); } catch { st = null; } }
  $effect(() => { sa.tick; load(); });

  const managed = $derived(managedHint(st));
  const win = $derived(st?.isolation?.platform === 'win32');
  const inContainer = $derived(!!st?.isolation?.container);
  // 待确认名单跟着用户列表走（改名 / 降档 / 删除后 loadUsers 一刷新这里就变）；列表还没拉到时用接口带的
  const pending = $derived(sa.users.length ? sa.users.filter((u) => u.trustPending).map((u) => ({ id: u.id || u.name, name: u.name })) : (st?.trustPending || []));
  // 升级前发的、还没用的完全信任（Pro）码：不过期、发的时候也没确认过「等同管理员」，谁拿到都能注册出有命令行的账号
  const oldCodes = $derived((sa.invites || []).filter((i) => i.legacyFull));
  const LEVEL = { L1: t('逻辑隔离'), L2: t('进程隔离'), L3: t('容器隔离') };

  async function toggle() {
    if (!st || busy || managed) return;
    const on = !st.next;
    if (on && !(await saConfirm(
      t('启用多用户模式？'),
      t('启用后，可发放邀请码供其他用户注册，每位用户拥有独立的目录与对话。此服务器仅支持逻辑隔离：普通档用户（无命令行）之间互不可见；完全信任档用户可读取服务器上所有用户的数据与全部凭据，等同管理员。邀请码默认为普通档。重启服务器后生效。'),
      { yes: t('启用') },
    ))) return;
    if (!on && !(await saConfirm(
      t('停用多用户模式？'),
      t('停用后，除服务账号外，其他用户将无法登录；已有账号与数据将保留，重新启用后即可恢复。重启服务器后生效。'),
      { yes: t('停用'), danger: true },
    ))) return;
    busy = true;
    try {
      const r = await api.post('/api/admin/access', { multiUser: on });
      if (r?.error) throw new Error(r.error);
      st = r;
      saToast(r.pendingRestart ? t('已保存，重启服务器后生效') : t('已保存'));
    } catch (e) { saToast(tr(e?.body?.error || e?.message) || t('保存失败'), true); }
    busy = false;
  }

  async function restartIdle() {
    try {
      const r = await api.post('/api/admin/service/restart', { mode: 'idle' });
      if (r?.error) throw new Error(r.error);
      saToast(r.restart?.pending ? t('将在 {n} 轮对话完成后重启', { n: r.live || '' }) : t('正在重启…'));
    } catch (e) { saToast(tr(e?.body?.error || e?.message) || t('重启失败'), true); }
  }

  async function ackAll() {
    const list = pending;
    if (!list.length) return;
    if (!(await saConfirm(
      t('全部确认保留完全信任？'),
      t('{names} 将继续拥有命令行权限，可读取服务器上所有用户的数据与全部凭据。请仅确认你完全信任的人；如有疑虑，请在下方对应用户的「管理」中降为普通档。', { names: list.map((u) => u.name).join('、') }),
      { yes: t('全部确认') },
    ))) return;
    let bad = 0;
    for (const u of list) { try { const r = await api.post('/api/admin/user/trust-ack', { name: u.id }); if (r?.error) bad++; } catch { bad++; } }
    saToast(bad ? t('{n} 个账号确认失败', { n: bad }) : t('已确认'), !!bad);
    load(); loadUsers();
  }

  async function revokeOldCodes() {
    const list = oldCodes;
    if (!list.length) return;
    if (!(await saConfirm(
      t('作废旧版完全信任邀请码？'),
      t('作废后，这 {n} 个邀请码将无法再用于注册；已用其注册的账号不受影响。如需邀请他人，请重新生成（新邀请码 7 日内有效，默认为普通档）。', { n: list.length }),
      { yes: t('全部作废'), danger: true },
    ))) return;
    let bad = 0;
    for (const i of list) { try { const r = await api.post('/api/admin/invite/revoke', { code: i.code }); if (r?.error) bad++; } catch { bad++; } }
    saToast(bad ? t('{n} 个邀请码作废失败', { n: bad }) : t('已作废'), !!bad);
    loadUsers();
  }
</script>

{#if st}
  <div class="sa-card">
    <div class="sa-card-h">{t('共享')}</div>
    <div class="sa-rows">
      <div class="sa-row">
        <span class="sa-row-tx">
          <span>{t('多用户模式')}</span>
          {#if st.pendingRestart}
            <small>{st.next ? t('已启用，重启服务器后生效') : t('已停用，重启服务器后生效')}</small>
          {/if}
          {#if managed}<small>{tr(managed)}</small>{/if}
        </span>
        {#if managed}
          <span class="sa-badge {st.multiUser ? 'green' : 'gray'}">{st.multiUser ? t('多用户') : t('单人')}</span>
        {:else}
          <button class="sa-sw" class:on={st.next} disabled={busy} onclick={toggle} aria-label={t('多用户模式')}><span class="sa-sw-knob"></span></button>
        {/if}
      </div>
      {#if st.pendingRestart}
        <div class="sa-row">
          <span class="sa-row-tx">
            <span>{t('重启服务器')}</span>
            {#if !st.supervisor}<small>{t('此服务器未由守护进程托管，请在服务器所在电脑的托盘菜单「本机服务端」中重启，或在服务器上手动重启。')}</small>{/if}
          </span>
          {#if st.supervisor}<button class="sa-btn sm" onclick={restartIdle}>{t('空闲时重启')}</button>{/if}
        </div>
      {/if}
      <div class="sa-row iso">
        <span class="sa-row-tx">
          <span>{t('隔离等级：{level}', { level: (st.isolation?.level || 'L1') + ' ' + (LEVEL[st.isolation?.level] || LEVEL.L1) })}</span>
          <small class="warn">{t('完全信任档：可使用命令行、终端与浏览器，与服务器运行于同一系统账户，可读取服务器上所有用户的对话、文件与全部凭据（账号池令牌、各服务商 API Key），等同管理员。仅授予你完全信任的人。')}</small>
          <small>
            {#if win}{t('原生 Windows 仅支持逻辑隔离；进程隔离与容器隔离（Linux）尚未支持，支持后完全信任档将在沙箱中运行。')}
            {:else if inContainer}{t('进程隔离与容器隔离尚未支持：当前 Docker 镜像中所有成员使用同一系统用户，仅与宿主机隔离。')}
            {:else}{t('进程隔离与容器隔离尚未支持：所有成员与服务器运行于同一系统账户，彼此之间仅有逻辑隔离。')}{/if}
          </small>
        </span>
      </div>
    </div>
  </div>

  {#if pending.length || oldCodes.length}
    <div class="sa-card pend">
      <div class="sa-card-h">{pending.length ? t('待确认的完全信任账号') : t('旧版完全信任邀请码')}</div>
      <div class="sa-rows">
        {#if pending.length}
          <div class="sa-row">
            <span class="sa-row-tx">
              <span>{pending.map((u) => u.name).join('、')}</span>
              <small>{t('这些账号创建于档位更名为「完全信任」之前（Pro 档或未设置档位），不会自动降级。请逐个确认保留，或在「管理」中降为普通档。')}</small>
            </span>
            <button class="sa-btn sm" onclick={ackAll}>{t('全部确认')}</button>
          </div>
        {/if}
        {#if oldCodes.length}
          <div class="sa-row">
            <span class="sa-row-tx">
              <span>{t('{n} 个旧版完全信任邀请码尚未使用', { n: oldCodes.length })}</span>
              <small>{t('这些邀请码不会过期，发放时也未经过「等同管理员」的确认：任何持有者都可注册拥有命令行、可读取所有用户数据与凭据的账号。如不再需要，请作废。')}</small>
            </span>
            <button class="sa-btn sm dgr" onclick={revokeOldCodes}>{t('全部作废')}</button>
          </div>
        {/if}
      </div>
    </div>
  {/if}
  <div style="height:12px"></div>
{/if}

<style>
  .sa-sw:disabled { opacity: .4; cursor: default; }
  .iso .sa-row-tx { gap: 4px; }
  .iso small { line-height: 1.5; }
  .iso small.warn { color: var(--sa-warn); }
  .pend { margin-top: 12px; box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--sa-warn) 40%, transparent); }
</style>
