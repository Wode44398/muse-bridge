<script>
  // 服务控制：
  //  · admin.ps1 在位（附着主机/源码形态）→ 进程控制（主服务/隧道 启停重启）+ 开机自启；
  //  · 打包桌面服务端（无 admin.ps1）→ 运行时由桌面壳托管：显示壳状态 + 一键重启本机服务；
  //  · 设备（各账号的电脑）→ 独立的「设备」页（SaDevices）。
  // 主机信息（主机名/局域网/隧道地址）恒有；「公网访问」（服务端自带的隧道 / 自己的域名，SaPublicAccess）任何形态都有。
  // 远程管理（手机 / 网页 / 经隧道）进来时不摆会把自己关在门外的按钮（停服务、停隧道、开机自启）——服务端那头也会拒（R2）。
  import { api } from '../../lib/api.js';
  import { sa, loadOverview, saToast, saConfirm } from '../../lib/serverAdmin.svelte.js';
  import SaService from './SaService.svelte';
  import SaPublicAccess from './SaPublicAccess.svelte';
  import SaLines from './SaLines.svelte';
  import { landing } from './landing.js';
  import { t, tc, tr, isEn } from '../../lib/i18n.js';
  import { copyText as copyToClipboard } from '../../lib/clipboard.js';

  // 从「公网访问」「线路管理」进来：它们排在运行状态和日志下面，直接落到那一块
  const toPublic = sa.section === 'public';
  const toLines = sa.section === 'lines';
  sa.section = '';

  const svc = $derived(sa.overview?.service || {});
  const tunnel = $derived(svc.tunnel || {});
  const server = $derived(svc.server || {});
  const auto = $derived(svc.autostart || {});
  const hasScript = $derived(sa.scriptAvailable && !svc.unavailable);
  // admin.ps1 出错（查不到）：徽标写「状态未知」，不摆启动 / 停止 / 全部重启——以前会显示「已停止 + 启动」，而服务其实在跑
  const svcErr = $derived(!!svc.error);
  const remote = $derived(!!sa.remote);

  // —— 桌面壳桥（Electron 窗口内才有）——
  const dsk = typeof window !== 'undefined' ? window.BridgeDesktop : null;
  let rt = $state(null);            // { state, message, logFile }
  $effect(() => {
    if (!dsk?.runtime) return;
    dsk.runtime.state().then((s) => { if (s) rt = s; }).catch(() => {});
    const off = dsk.runtime.onState ? dsk.runtime.onState((s) => { if (s) rt = s; }) : null;
    return () => { try { off && off(); } catch {} };
  });

  // 第三项 = 英文确认钮：中文统一「执行」，英文按规范重复动词（Stop / Remove）
  const DANGER = {
    'stop-server': [t('停止服务器？'), t('手机与网页端将立即断开连接。如需恢复，请在本页点击「启动」。'), t('停止')],
    'stop-tunnel': [t('停止隧道？'), t('将无法从外网访问，同一局域网内的设备仍可连接。如需恢复，请在本页点击「启动」。'), t('停止')],
    'remove': [t('移除开机自启？'), t('移除后，电脑重启时将不再自动启动 Bridge 与隧道。'), t('移除')],
  };
  async function svcAction(action) {
    const d = DANGER[action];
    if (d && !(await saConfirm(d[0], d[1], { yes: isEn() ? d[2] : t('执行'), danger: true }))) return;
    saToast(t('正在执行 {action}…', { action }));
    try {
      const r = await api.post('/api/admin/action', { action });
      saToast(r?.error ? t('失败：{error}', { error: tr(r.error) }) : t('完成：{action}', { action }), !!r?.error);
    } catch (e) { saToast(tr(e?.body?.error || e?.message) || t('执行失败'), true); }
    setTimeout(loadOverview, 1200); setTimeout(loadOverview, 3800);
  }

  async function restartShellRuntime() {
    if (!dsk?.runtime) return;
    if (!(await saConfirm(t('重启本机服务器？'), t('桌面应用将重新启动 Bridge 运行时。进行中的对话将中断，并在数秒内自动恢复。'), { yes: t('重启') }))) return;
    saToast(t('正在重启本机服务器…'));
    try { await dsk.runtime.restart(); } catch (e) { saToast(t('重启失败：{error}', { error: tr(e?.message || e) }), true); }
    setTimeout(loadOverview, 1500); setTimeout(loadOverview, 4500);
  }

  function copy(text, msg = t('已复制')) { copyToClipboard(text).then((ok) => saToast(ok ? msg : t('复制失败'), !ok)); }

  const rtBadge = $derived(rt?.state === 'ready' ? ['green', t('就绪')] : rt?.state === 'error' ? ['red', t('失败')] : rt?.state ? ['amber', rt.state] : ['gray', '—']);
</script>

{#snippet badge(o)}
  {#if svcErr}<span class="sa-badge gray" title={svc.error}>{t('状态未知')}</span>
  {:else if o && o.running}<span class="sa-badge green"><span class="sa-live"></span>{t('运行中')}</span>
  {:else}<span class="sa-badge red">{t('已停止')}</span>{/if}
{/snippet}

<!-- 运行状态 + 最近日志（任何形态都有）；这台机器另有重启手段（admin.ps1 / 桌面壳）时不在这里摆重启按钮 -->
<SaService otherRestart={hasScript || !!dsk?.runtime} />

<div style="margin-top:12px" use:landing={toPublic}><SaPublicAccess /></div>
<div style="margin-top:12px" use:landing={toLines}><SaLines /></div>

<div class="grid2" style="margin-top:12px">
  {#if hasScript}
    <div class="sa-card">
      <div class="sa-card-h">{t('服务器进程')}</div>
      <div class="sa-rows">
        <div class="sa-row">
          <span class="sa-row-tx">{t('服务器')}</span>
          {@render badge(server)}
          {#if svcErr}
          {:else if server.running}
            <button class="sa-btn sm" onclick={() => svcAction('restart-server')}>{t('重启')}</button>
            {#if !remote}<button class="sa-btn sm dgr" onclick={() => svcAction('stop-server')}>{t('停止')}</button>{/if}
          {:else}
            <button class="sa-btn sm pri" onclick={() => svcAction('start-server')}>{t('启动')}</button>
          {/if}
        </div>
        <div class="sa-row">
          <span class="sa-row-tx">{t('Cloudflare 隧道')}</span>
          {@render badge(tunnel)}
          {#if svcErr}
          {:else if tunnel.running}
            <button class="sa-btn sm" onclick={() => svcAction('restart-tunnel')}>{t('重启')}</button>
            {#if !remote}<button class="sa-btn sm dgr" onclick={() => svcAction('stop-tunnel')}>{t('停止')}</button>{/if}
          {:else}
            <button class="sa-btn sm pri" onclick={() => svcAction('start-tunnel')}>{t('启动')}</button>
          {/if}
        </div>
        <div class="sa-row">
          <span class="sa-row-tx">{t('服务器与隧道')}</span>
          {#if !svcErr}<button class="sa-btn sm pri" onclick={() => svcAction('restart-both')}>{t('全部重启')}</button>{/if}
        </div>
      </div>
      <div class="sa-foot" style="padding-bottom:14px">{#if svcErr}<span title={svc.stderr || svc.error}>{t('无法获取进程状态：admin.ps1 执行失败。稍后将自动重试。')}</span> {/if}{t('重启服务器不影响隧道，地址保持不变；重启隧道将更换 trycloudflare 地址，固定域名不受影响。')}{#if remote} {t('远程管理时无法停止服务器或隧道，以免断开后无法重新连接。如需停止，请在服务器本机上操作。')}{/if}</div>
    </div>

    <div class="sa-card">
      <div class="sa-card-h">{t('开机自启')}</div>
      <div class="sa-rows">
        <div class="sa-row">
          <span class="sa-row-tx">{tc('admin', '计划任务')}</span>
          {#if !svcErr}<span class="sa-dim" style="font-size:12.5px">server:{auto.server ? '✓' : '✗'} · tunnel:{auto.tunnel ? '✓' : '✗'}</span>{/if}
          {#if svcErr}<span class="sa-badge gray">{t('状态未知')}</span>{:else if auto.server && auto.tunnel}<span class="sa-badge green">{t('已安装')}</span>{:else}<span class="sa-badge gray">{t('未安装')}</span>{/if}
        </div>
        {#if remote}
          <div class="sa-row">
            <span class="sa-row-tx"><small>{t('远程管理时无法修改「开机自启」，请在服务器本机上操作。')}</small></span>
          </div>
        {:else}
          <div class="sa-row">
            <span class="sa-row-tx"></span>
            <button class="sa-btn sm" onclick={() => svcAction('install')}>{t('安装自启')}</button>
            <button class="sa-btn sm dgr" onclick={() => svcAction('remove')}>{t('移除自启')}</button>
          </div>
        {/if}
      </div>
      <div style="height:10px"></div>
    </div>
  {/if}

  {#if dsk?.runtime}
    <div class="sa-card">
      <div class="sa-card-h">{t('桌面应用运行时')}</div>
      <div class="sa-rows">
        <div class="sa-row">
          <span class="sa-row-tx">{t('本机服务器')}{#if rt?.message}<small>{tr(rt.message)}</small>{/if}</span>
          <span class="sa-badge {rtBadge[0]}">{rtBadge[1]}</span>
          <button class="sa-btn sm" onclick={restartShellRuntime}>{t('重启')}</button>
        </div>
        <div style="height:10px"></div>
      </div>
    </div>
  {/if}


  <div class="sa-card">
    <div class="sa-card-h">{t('主机')}</div>
    <div class="sa-rows">
      <div class="sa-row">
        <span class="sa-row-tx">{t('主机名')}</span>
        <span class="sa-mono sa-mut">{sa.overview?.host?.name || '—'}</span>
      </div>
      <div class="sa-row">
        <span class="sa-row-tx">{t('局域网地址')}</span>
        <span class="sa-mono sa-mut lanlist">
          {#if sa.overview?.host?.lan?.length}
            {#each sa.overview.host.lan as ip (ip)}<span>http://{ip}:{sa.overview?.phonePort || ''}</span>{/each}
          {:else}—{/if}
        </span>
      </div>
      {#if tunnel.url}
        <div class="sa-row">
          <span class="sa-row-tx">{t('隧道地址')}<small class="sa-mono">{tunnel.url}</small></span>
          <button class="sa-btn sm ghost" onclick={() => copy(tunnel.url)}>{t('复制')}</button>
        </div>
      {/if}
    </div>
    <div style="height:10px"></div>
  </div>
</div>

<style>
  /* minmax(0, …)：1fr 的下限是内容最小宽度，长地址会把整列撑出屏幕 */
  .grid2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; align-items: start; }
  .lanlist { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; font-size: 12.5px; }
  @media (max-width: 1080px) { .grid2 { grid-template-columns: minmax(0, 1fr); } }
</style>
