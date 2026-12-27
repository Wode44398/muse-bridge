<script>
  // 桌面设置 › 连接与更新：服务器连接（地址与线路）、本机服务器、服务器管理入口、公网地址、手机扫码连接 / 下载 App、服务器更新、软件更新。
  // 状态在外壳创建的控制器里（./ctx.js 的 useDesk），这里只画；样式是同一套 kit.css。
  import { useDesk } from './ctx.js';
  import { fmtUptime } from '../../lib/settings/common.js';
  import ConnectQr from '../../components/pairing/ConnectQr.svelte';
  import DButton from '../kit/DButton.svelte';
  import DField from '../kit/DField.svelte';
  import DGroup from '../kit/DGroup.svelte';
  import DRow from '../kit/DRow.svelte';
  import DSwitch from '../kit/DSwitch.svelte';
  import { getServerBase } from '../../lib/server.js';
  import { me, ui } from '../../lib/state.svelte.js';
  import { openServerAdmin } from '../../lib/serverAdmin.svelte.js';
  import { stripBrand } from '../../lib/distro.js';
  import { t, tc, tr } from '../../lib/i18n.js';
  import { clSeen } from '../../lib/changelog/seen.svelte.js';
  import { badgeOut } from '../../lib/changelog/badgeOut.js';
  import { chooseShell, host as shellHost } from '../../settings/index.js';

  const D = useDesk();
  const { conn } = D;
  const rows = $derived(conn.rows);
</script>
<DGroup label={t('服务器连接')}>
  <div class="addr-line" class:hl-line={D.fl('addr')}>
    <DField bind:value={conn.addr.addrInput} placeholder={getServerBase() || t('同源（当前页面地址）')} width="100%" />
    <DButton variant="primary" disabled={conn.addr.addrBusy} onclick={conn.addr.connectAddr}>{conn.addr.addrBusy ? t('正在连接…') : t('连接')}</DButton>
  </div>
  {#if conn.addr.addrErr}<p class="err sel-text">{conn.addr.addrErr}</p>{/if}
  <DRow title={t('当前线路')} highlight={D.fl('route')}>
    {#snippet trailing()}<span class="state"><i class="dot ok"></i>{ui.connMode === 'lan' ? t('局域网直连') : conn.lines.multi ? conn.lines.currentHost : t('隧道 / 同源')}</span>{/snippet}
  </DRow>
  <!-- 多条公网线路（服务器配了备用线路）：每条的实测耗时。这里只显示：页面开在哪个地址上就走哪条 -->
  {#if conn.lines.multi}
    {#each conn.lines.list as l (l.origin)}
      <DRow title={l.host}>
        {#snippet trailing()}<span class="state"><i class="dot" class:ok={l.tone === 'ok'} class:bad={l.tone === 'bad'}></i>{l.text}</span>{/snippet}
      </DRow>
    {/each}
  {/if}
  {#if rows.lines}
    <DRow title={t('线路管理')} onclick={() => openServerAdmin('control', 'lines')} highlight={D.fl('lines')} />
  {/if}
  <!-- 登录后才拿得到；放在这一组：公网那组在没有公网地址时不出现 -->
  {#if conn.srvInfo}
    <DRow title={t('运行时长')}>
      {#snippet trailing()}<span class="state">{fmtUptime(conn.srvInfo.server?.uptimeSec)}{conn.srvInfo.server?.node ? ' · Node ' + conn.srvInfo.server.node.replace(/^v/, '') : ''}</span>{/snippet}
    </DRow>
  {/if}
</DGroup>
<!-- 装在这台电脑上的服务器。行的条件都在 rowConditions.js（与设置搜索共用） -->
{#if rows.srvproc}
  <DGroup label={t('本机服务器')}>
    <!-- 不走 bridge：服务器停着也能在这里启动、看日志 -->
    <DRow title={t('运行状态')} onclick={() => D.spCtl.open()} highlight={D.fl('srvproc')}>
      {#snippet trailing()}<span class="state"><i class="dot" class:ok={conn.spState?.health === 'up'} class:warn={conn.spState?.health === 'unresponsive'} class:bad={conn.spState && conn.spState.health !== 'up' && conn.spState.health !== 'unresponsive'}></i>{conn.spLine}</span>{/snippet}
    </DRow>
    {#if rows.quitconfirm}
      <DRow title={t('退出前确认')} highlight={D.fl('quitconfirm')}>
        {#snippet trailing()}<DSwitch checked={conn.spPrefs.confirmQuit} onchange={conn.onConfirmQuit} />{/snippet}
      </DRow>
    {/if}
    {#if rows.keeponline}
      <DRow title={t('插电时保持在线')} sub={conn.keepOnlineSub} highlight={D.fl('keeponline')}>
        {#snippet trailing()}<DSwitch checked={conn.spPrefs.keepOnline} onchange={conn.onKeepOnline} />{/snippet}
      </DRow>
    {/if}
    {#if rows.srvaccess}
      <!-- 令牌只在壳自己的本地页里显示（网页拿不到它），这里只是入口 -->
      <DRow title={t('访问信息')} onclick={() => D.ssCtl.open('access')} highlight={D.fl('srvaccess')} />
      <DRow title={t('重新配置')} onclick={() => D.ssCtl.open('edit')} />
    {/if}
  </DGroup>
{/if}
<!-- 管理台自成一组：它管的是所连的服务器，不一定在本机。只有一行，行名就是组名，不再加组标签 -->
{#if rows.srvadmin}
  <DGroup>
    <DRow title={t('服务器管理')} onclick={() => { ui.serverAdminOpen = true; }} highlight={D.fl('srvadmin')} />
  </DGroup>
{/if}
<!-- 服务器那头：出门在外用的公网地址（登录后才拿得到；没有公网地址就不出这一组） -->
{#if rows.public}
  <DGroup label={t('公网')}>
    <DRow title={t('公网地址')} sub={conn.srvInfo.publicOrigin.replace(/^https?:\/\//, '')} highlight={D.fl('public')}>
      {#snippet trailing()}<DButton size="sm" onclick={conn.copyPublic}>{conn.pubCopied ? t('已复制') : t('复制')}</DButton>{/snippet}
    </DRow>
    {#if conn.srvInfo.address?.kind}
      <DRow title={t('地址类型')}>
        {#snippet trailing()}<span class="state">{conn.srvInfo.address.kind === 'temporary' ? t('临时地址（重启后变更）') : t('固定地址')}</span>{/snippet}
      </DRow>
    {/if}
  </DGroup>
{/if}
<!-- 手机扫码连接（S1-2）：点开才出码（每次出码都是一张 3 分钟的一次性票，别一进页面就挂在屏幕上） -->
{#if rows.pairconnect}
  <DGroup>
    {#if conn.connectOpen}
      <ConnectQr via="settings" />
      <DRow title={t('收起二维码')} chevron={false} onclick={() => { conn.connectOpen = false; }} />
    {:else}
      <DRow title={t('添加设备')} chevron={false} onclick={() => { conn.connectOpen = true; }} highlight={D.fl('pairconnect')} />
    {/if}
  </DGroup>
{/if}
<!-- 手机扫码下载 App：指向这台服务器自己的 /download/android（同一次构建的包，版本和服务器对齐） -->
{#if conn.dlShow}
  <DGroup label={t('手机 App')}>
    <div class="dl-app">
      {#if conn.dlQr}<div class="dl-qr" aria-hidden="true">{@html conn.dlQr}</div>{/if}
      <div class="dl-meta">
        <span class="dl-url sel-text">{conn.dlUrl}</span>
        {#if conn.dlUrls.lan && conn.dlUrls.pub}
          <DButton size="sm" onclick={() => { conn.dlWhich = conn.dlPick === 'pub' ? 'lan' : 'pub'; }}>{conn.dlPick === 'pub' ? t('改用局域网地址') : t('改用公网地址')}</DButton>
        {/if}
      </div>
    </div>
  </DGroup>
{/if}
<!-- 服务器更新（管理员）：查 GitHub 发布仓库上的版本，按部署形态一键更新（安装包里的本机服务端交给那台电脑的客户端去装）。
     服务端随这台电脑的客户端一起装时不摆（下面的「软件更新」就是它） -->
{#if rows['server-update'] && conn.srvUpdView}
  <DGroup label={t('服务器更新')} foot={conn.srvUpdView.how}>
    <DRow title={t('服务器版本')} sub={conn.srvUpdView.sub} highlight={D.fl('server-update')}>
      {#snippet trailing()}
        {#if conn.srvUpd.busy || conn.srvUpd.loading}<span class="spin"></span>
        {:else if conn.srvUpdView.action}<DButton size="sm" variant={conn.srvUpdView.action === 'update' ? 'primary' : 'secondary'} onclick={() => conn.srvUpd.act(conn.srvUpdView.action)}>{conn.srvUpdView.label}</DButton>{/if}
      {/snippet}
    </DRow>
    {#if conn.srvUpd.st?.newer && conn.srvUpd.st?.page}
      <DRow title={t('新版本说明')} sub={conn.srvUpd.st.notes ? tr(conn.srvUpd.st.notes).slice(0, 160) + (conn.srvUpd.st.notes.length > 160 ? '…' : '') : ''} onclick={() => window.open(conn.srvUpd.st.page, '_blank', 'noopener')} />
    {/if}
    {#if conn.srvUpd.err}<p class="err sel-text">{conn.srvUpd.err}</p>{/if}
    {#if conn.srvUpd.note}<p class="note sel-text">{conn.srvUpd.note}</p>{/if}
  </DGroup>
{/if}
<DGroup label={tc('settings', '更新')}>
  <!-- 行本身不可点：动作只在右侧按钮上（行内再放按钮会成按钮套按钮） -->
  <DRow title={t('软件更新')} sub={conn.upState === 'idle' || conn.upState === 'checking' ? stripBrand(D.verLine) : ''} highlight={D.fl('update')}>
    {#snippet trailing()}
      {#if conn.upState === 'downloading'}<span class="num">{Math.round(conn.progress * 100)}%</span><span class="ring" style:--p="{Math.round(conn.progress * 360)}deg"></span>
      {:else if conn.upState === 'checking'}<span class="spin"></span><span>{conn.upMsg}</span>
      {:else if conn.upState === 'installable'}<DButton size="sm" variant="primary" onclick={conn.onUpdate}>{conn.upMsg}</DButton>
      {:else if conn.upState === 'waiting'}<span>{conn.upMsg}</span><DButton size="sm" onclick={conn.onCancelWait}>{tc('update', '取消等待')}</DButton><DButton size="sm" variant="danger" onclick={() => conn.installNow('now')}>{t('立即安装（将中断）')}</DButton>
      {:else if conn.upState === 'error'}<DButton size="sm" variant="danger" onclick={conn.onUpdate}>{conn.upMsg}</DButton>
      {:else if conn.upState === 'latest' || conn.upState === 'done'}<span>{conn.upMsg}</span>
      {:else}<DButton size="sm" onclick={conn.onUpdate}>{t('检查更新')}</DButton>{/if}
    {/snippet}
  </DRow>
  <DRow title={t('更新日志')} highlight={D.fl('changelog')} onclick={() => D.navigate('connect#changelog')}>
    {#snippet trailing()}{#if clSeen.newer}<span class="lognew" out:badgeOut><i aria-hidden="true"></i>{t('新 {n} 版', { n: clSeen.newer })}</span>{/if}{/snippet}
  </DRow>
  {#if rows['auto-update']}
    <DRow title={t('自动检查更新')} highlight={D.fl('auto-update')}>
      {#snippet trailing()}<DSwitch checked={conn.autoUp} onchange={conn.onAutoUp} />{/snippet}
    </DRow>
  {/if}
  {#if conn.upErr}<p class="err sel-text">{conn.upErr}</p>{/if}
  {#if conn.upNote}<p class="note sel-text">{conn.upNote}</p>{/if}
</DGroup>
<!-- 新旧两套设置并存期的入口 -->
{#if me.kind !== 'none'}<DGroup><DRow title={t('使用新版设置')} sub={shellHost.fetching ? t('正在加载…') : ''} onclick={() => chooseShell('new')} /></DGroup>{/if}

<style>
  @import './kit.css';
  /* 「新 N 版」：墨色加粗 + 小点，跟侧栏那颗点同一个意思 */
  .lognew { display: inline-flex; align-items: center; gap: 6px; color: var(--dsk-ink); font-weight: 600; }
  .lognew i { width: 6px; height: 6px; border-radius: 50%; background: var(--dsk-accent); }
</style>
