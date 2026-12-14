<script>
  // 设置 › Agent 接入、手机操控、设备（单台设备、新的端口转发）（iOS 外壳）。状态在外壳创建的控制器里（./ctx.js），这里只画页面。
  import { useSettings, hasCjk } from './ctx.js';
  import Sym from '../../ios27/Sym.svelte';
  import Toggle from '../../ios27/Toggle.svelte';
  import Segmented from '../../ios27/Segmented.svelte';
  import AuditList from '../../connector/AuditList.svelte';
  import { agentKeys, dismissFresh } from '../../../lib/agentKeys.svelte.js';
  import { connector, audit, grantTitle, grantMeta, clientMeta, dismissFreshClient, windowLabel, confirmChoices, windowChoices, deviceChoices } from '../../../lib/connector.svelte.js';
  import { deviceStatusLine, devices, forwardShareUrl, forwards, setThisComputerMode, stopThisComputer, thisComputer } from '../../../lib/devices.svelte.js';
  import { me, pluginOn } from '../../../lib/state.svelte.js';
  import { t, tr } from '../../../lib/i18n.js';

  let { pid } = $props();
  const S = useSettings();
  const { ak, cn, dev, phone } = S;
  const cs = $derived(connector.settings);
</script>
{#snippet chev()}<Sym name="chevron.right" weight={600} size={13} class="chev" />{/snippet}
{#snippet check()}<Sym name="checkmark" weight={600} size={15} class="ck" />{/snippet}
{#snippet gfoot(text)}<p class="gfoot">{text}</p>{/snippet}
{#snippet ghead(text)}<h2 class="ghead">{text}</h2>{/snippet}

{#snippet pAgentApi()}
  {#if pluginOn('agent-api')}{@render pKeys()}{/if}
  {#if pluginOn('connector') && !connector.missing}{@render pConnector()}{/if}
{/snippet}

{#snippet pKeys()}
  {#if agentKeys.err}<p class="gfoot dv-err">{agentKeys.err}</p>{:else if ak.akNote}<p class="gfoot">{ak.akNote}</p>{/if}

  {#if agentKeys.fresh}
    {@render ghead(t('新密钥：{name}', { name: agentKeys.fresh.label }))}
    <div class="ig ak-fresh">
      <div class="r"><span class="r-main"><code class="ak-key">{agentKeys.fresh.key}</code></span></div>
      <button class="r" type="button" onclick={() => ak.akCopy(agentKeys.fresh.prompt || agentKeys.fresh.key, t('已复制给 agent 的说明'))}><span class="r-main center"><span class="r-tx accent">{t('复制给 agent 的说明')}</span></span></button>
      <button class="r" type="button" onclick={() => ak.akCopy(agentKeys.fresh.key, t('密钥已复制'))}><span class="r-main center"><span class="r-tx accent">{t('复制密钥')}</span></span></button>
      <button class="r" type="button" onclick={dismissFresh}><span class="r-main center"><span class="r-tx">{t('我已保存好')}</span></span></button>
    </div>
    <p class="gfoot ak-warn">{t('只显示这一次。')}</p>
  {/if}

  {@render ghead(t('地址'))}
  <div class="ig">
    <div class="r">
      <span class="r-main">
        <span class="r-tx">{t('Agent 入口')}<span class="r-sub dv-url">{agentKeys.agentUrl || (agentKeys.loaded ? '—' : t('正在读取…'))}</span></span>
        {#if agentKeys.agentUrl}<span class="dv-minis"><button type="button" onclick={() => ak.akCopy(agentKeys.agentUrl)}>{t('复制')}</button></span>{/if}
      </span>
    </div>
    <div class="r">
      <span class="r-main">
        <span class="r-tx">{t('项目手册')}<span class="r-sub dv-url">{agentKeys.manualUrl || '—'}</span></span>
        {#if agentKeys.manualUrl}
          <span class="dv-minis">
            <button type="button" onclick={() => window.open(agentKeys.manualUrl, '_blank', 'noopener')}>{t('打开')}</button>
            <button type="button" onclick={() => ak.akCopy(agentKeys.manualUrl)}>{t('复制')}</button>
          </span>
        {/if}
      </span>
    </div>
  </div>

  {@render ghead(t('密钥'))}
  <div class="ig">
    {#if !agentKeys.loaded}
      <div class="r"><span class="r-main"><span class="r-tx">{t('正在读取…')}</span></span></div>
    {/if}
    {#each agentKeys.keys as k (k.id)}
      <div class="r">
        <span class="r-main">
          <span class="r-tx">{k.label || k.id}<span class="r-sub">{ak.akMeta(k)}</span></span>
          <span class="dv-minis">
            {#if ak.akAsk === k.id}
              <button type="button" onclick={() => (ak.akAsk = '')}>{t('取消')}</button>
              <button type="button" class="red" disabled={agentKeys.busy === 'revoke:' + k.id} onclick={() => ak.akRevoke(k.id)}>{t('确认吊销')}</button>
            {:else}
              <button type="button" class="red" onclick={() => (ak.akAsk = k.id)}>{t('吊销')}</button>
            {/if}
          </span>
        </span>
      </div>
    {/each}
    <div class="r">
      <span class="r-main">
        <input class="dv-in" bind:value={ak.akLabel} placeholder={t('新密钥名称')} onkeydown={(e) => { if (e.key === 'Enter') ak.akCreate(); }} />
        <span class="dv-minis"><button type="button" disabled={!ak.akLabel.trim() || agentKeys.busy === 'create'} onclick={ak.akCreate}>{t('生成')}</button></span>
      </span>
    </div>
  </div>
  {@render gfoot(t('密钥等同你的登录。'))}
{/snippet}

<!-- bridge 连接器：claude.ai、Claude App 等以远程 MCP 连接器接进来。数据面 lib/connector.svelte.js（桌面 ConnectorSection 同源） -->
{#snippet pConnector()}
  {#if connector.err}<p class="gfoot dv-err">{connector.err}</p>{:else if cn.cnNote}<p class="gfoot">{cn.cnNote}</p>{/if}

  {@render ghead(t('bridge 连接器'))}
  <div class="ig">
    <div class="r" data-k="mc-url">
      <span class="r-main">
        <span class="r-tx">{t('连接地址')}<span class="r-sub dv-url sel-text">{connector.url || (connector.loaded ? '—' : t('正在读取…'))}</span></span>
        {#if connector.url}<span class="dv-minis"><button type="button" onclick={() => cn.cnCopy(connector.url)}>{t('复制')}</button></span>{/if}
      </span>
    </div>
    {#if connector.loaded}
      <div class="r">
        <span class="r-main">
          <span class="r-tx">{t('启用')}</span>
          {#if connector.canManage}
            <Toggle checked={!!cs.enabled} onchange={() => cn.cnSet({ enabled: !cs.enabled })} label={t('启用')} />
          {:else}
            <span class="r-d"><i class="cn-dot" class:on={!!cs.enabled}></i>{cs.enabled ? t('已启用') : t('已停用')}</span>
          {/if}
        </span>
      </div>
      {#if connector.canManage}
        <div class="r">
          <span class="r-main"><span class="r-tx">{t('允许完全访问')}</span><Toggle checked={!!cs.allowFull} onchange={() => cn.cnSet({ allowFull: !cs.allowFull })} label={t('允许完全访问')} /></span>
        </div>
      {/if}
    {/if}
  </div>
  {#if connector.loaded && !connector.grants.length}{@render gfoot(t('在 Claude 的「添加自定义连接器」里填这个地址。'))}{/if}

  {#if connector.loaded}{@render pClients()}{/if}

  {#if connector.loaded && connector.canManage}
    {@render ghead(t('确认方式'))}
    <div class="ig">
      {#each confirmChoices() as o, i (o.value)}
        <button class="r" type="button" data-k={i === 0 ? 'mc-confirm' : undefined} onclick={() => { if (cs.confirm !== o.value) cn.cnSet({ confirm: o.value }); }}>
          <span class="r-main"><span class="r-tx">{o.label}</span>{#if cs.confirm === o.value}{@render check()}{/if}</span>
        </button>
      {/each}
    </div>
    {#if cs.confirm === 'none'}<p class="gfoot cn-warn">{t('工具调用直接执行，发短信、打电话也不再确认。')}</p>{/if}

    {#if cs.confirm !== 'none'}
      {@render ghead(t('同类免批时长'))}
      <div class="seg-wrap cn-seg"><Segmented size="small" options={windowChoices()} value={cs.windowMin} onchange={(v) => cn.cnSet({ windowMin: v })} label={t('同类免批时长')} /></div>
    {/if}

    {@render ghead(t('默认设备'))}
    <div class="ig">
      {#each deviceChoices() as o (o.value)}
        <button class="r" type="button" onclick={() => { if ((cs.defaultDevice || '') !== o.value) cn.cnSet({ defaultDevice: o.value }); }}>
          <span class="r-main">
            <span class="r-tx">{o.name ?? o.label}</span>
            {#if o.online !== undefined}<span class="r-d"><i class="cn-dot" class:on={o.online}></i>{o.online ? t('在线') : t('离线')}</span>{/if}
            {#if (cs.defaultDevice || '') === o.value}{@render check()}{/if}
          </span>
        </button>
      {/each}
    </div>
  {/if}

  {@render ghead(t('已授权的客户端'))}
  <div class="ig">
    {#if !connector.grants.length}
      <div class="r" data-k="mc-grants"><span class="r-main"><span class="r-tx">{connector.loaded ? t('还没有授权的客户端') : t('正在读取…')}</span></span></div>
    {/if}
    {#each connector.grants as g, i (g.id)}
      <div class="r" data-k={i === 0 ? 'mc-grants' : undefined}>
        <span class="r-main">
          <span class="r-tx">{grantTitle(g)}<span class="r-sub">{grantMeta(g)}</span>
            {#if g.windows?.length}<span class="cn-wins">{#each g.windows as w (w.key)}<span class="pill cn-win">{windowLabel(w)}</span>{/each}</span>{/if}
          </span>
          <span class="dv-minis">
            {#if cn.cnAsk === g.id}
              <button type="button" onclick={() => (cn.cnAsk = '')}>{t('取消')}</button>
              <button type="button" class="red" disabled={connector.busy === 'revoke:' + g.id} onclick={() => cn.cnRevoke(g.id)}>{t('确认吊销')}</button>
            {:else}
              <button type="button" onclick={() => cn.showAudit(g.id)}>{t('记录')}</button>
              <button type="button" class="red" onclick={() => (cn.cnAsk = g.id)}>{t('吊销')}</button>
            {/if}
          </span>
        </span>
      </div>
    {/each}
    {#if !audit.open}
      <button class="r" type="button" data-k="mc-audit" onclick={() => cn.showAudit('')}><span class="r-main"><span class="r-tx accent">{t('调用记录')}</span>{@render chev()}</span></button>
    {/if}
  </div>

  {#if audit.open}
    {@render ghead(t('调用记录'))}
    <div class="ig">
      <div class="r" data-k="mc-audit">
        <span class="r-main">
          <span class="r-tx">{cn.cnFilterName ? t('只看 {name}', { name: cn.cnFilterName }) : t('全部客户端')}<span class="r-sub">{audit.loading && !audit.loaded ? t('正在读取…') : t('{n} 次调用', { n: audit.calls.length })}</span></span>
          <span class="dv-minis">
            {#if cn.cnFilterName}<button type="button" onclick={() => cn.showAudit('')}>{t('看全部')}</button>{/if}
            <button type="button" disabled={audit.loading} onclick={() => cn.showAudit(audit.grant)}>{t('刷新')}</button>
            <button type="button" onclick={cn.closeAudit}>{t('收起')}</button>
          </span>
        </span>
      </div>
      {#if audit.err}
        <div class="r"><span class="r-main"><span class="r-tx"><span class="r-sub err">{audit.err}</span></span></span></div>
      {:else if audit.loaded && !audit.calls.length}
        <div class="r"><span class="r-main"><span class="r-tx">{t('还没有调用记录')}</span></span></div>
      {:else if audit.calls.length}
        <div class="cn-audit"><AuditList calls={audit.calls} variant="ios" /></div>
      {/if}
    </div>
  {/if}
{/snippet}

<!-- 手动登记的客户端：给要求手填「客户端编号」的客户端（如 Muse） -->
{#snippet pClients()}
  {#if connector.fresh}
    {@render ghead(t('新客户端：{name}', { name: connector.fresh.name }))}
    <div class="ig ak-fresh">
      <div class="r">
        <span class="r-main">
          <span class="r-tx">{t('客户端编号')}<code class="r-sub ak-key cn-code">{connector.fresh.id}</code></span>
          <span class="dv-minis"><button type="button" onclick={() => cn.cnCopy(connector.fresh.id)}>{t('复制')}</button></span>
        </span>
      </div>
      {#if connector.fresh.secret}
        <div class="r">
          <span class="r-main">
            <span class="r-tx">{t('客户端密钥')}<code class="r-sub ak-key cn-code">{connector.fresh.secret}</code></span>
            <span class="dv-minis"><button type="button" onclick={() => cn.cnCopy(connector.fresh.secret)}>{t('复制')}</button></span>
          </span>
        </div>
      {/if}
      <button class="r" type="button" onclick={dismissFreshClient}><span class="r-main center"><span class="r-tx">{connector.fresh.secret ? t('我已保存好') : t('完成')}</span></span></button>
    </div>
    {@render gfoot(connector.fresh.secret ? t('把编号和密钥填进对方的连接器设置。密钥只显示这一次。') : t('把编号填进对方的「客户端编号」。'))}
  {/if}

  {@render ghead(t('手动登记的客户端'))}
  <div class="ig">
    {#each connector.clients as c, i (c.id)}
      <div class="r" data-k={i === 0 ? 'mc-clients' : undefined}>
        <span class="r-main">
          <span class="r-tx">{c.name || c.id}<span class="r-sub">{clientMeta(c)}</span></span>
          <span class="dv-minis">
            {#if cn.cliAsk === c.id}
              <button type="button" onclick={() => (cn.cliAsk = '')}>{t('取消')}</button>
              <button type="button" class="red" disabled={connector.busy === 'client-del:' + c.id} onclick={() => cn.cliDelete(c.id)}>{t('确认删除')}</button>
            {:else}
              <button type="button" onclick={() => cn.cnCopy(c.id)}>{t('复制编号')}</button>
              <button type="button" class="red" onclick={() => (cn.cliAsk = c.id)}>{t('删除')}</button>
            {/if}
          </span>
        </span>
      </div>
    {/each}
    <div class="r" data-k={connector.clients.length ? undefined : 'mc-clients'}>
      <span class="r-main"><input class="dv-in" bind:value={cn.cliName} maxlength="60" placeholder={t('客户端名称，如 Muse')} onkeydown={(e) => { if (e.key === 'Enter') cn.cliCreate(); }} /></span>
    </div>
    <div class="r">
      <span class="r-main"><input class="dv-in" bind:value={cn.cliUri} placeholder={t('跳回地址（可选）')} autocapitalize="off" spellcheck="false" inputmode="url" /></span>
    </div>
    <div class="r">
      <span class="r-main"><span class="r-tx">{t('同时生成客户端密钥')}</span><Toggle checked={cn.cliSecret} onchange={() => (cn.cliSecret = !cn.cliSecret)} label={t('同时生成客户端密钥')} /></span>
    </div>
    <button class="r" type="button" disabled={!cn.cliName.trim() || connector.busy === 'client'} onclick={cn.cliCreate}>
      <span class="r-main center"><span class="r-tx accent">{t('登记客户端')}</span></span>
    </button>
  </div>
  {@render gfoot(t('给要求填「客户端编号」的客户端用（如 Muse）。跳回地址留空时，第一次授权允许后固定。'))}
{/snippet}

{#snippet statusTail(ok)}
  {#if ok}<Sym name="checkmark.circle.fill" weight={400} size={20} class="okmark" />{:else}{@render chev()}{/if}
{/snippet}

{#snippet pPhone()}
  <div class="ig">
    <div class="r">
      <span class="r-main"><span class="r-tx">{t('允许 Claude 操控这台手机')}</span><Toggle checked={phone.phoneCtrlOn} onchange={phone.togglePhoneCtrl} label={t('手机操控')} /></span>
    </div>
  </div>
  {#if phone.phoneCtrlOn}
    {@render ghead(t('权限'))}
    <div class="ig">
      <button class="r" type="button" onclick={phone.grantAccessibility} aria-label={t('授予无障碍权限')}>
        <span class="r-main"><span class="r-tx">{t('无障碍权限')}</span>{#if !phone.accOn}<span class="r-d warn">{t('未开启')}</span>{/if}{@render statusTail(phone.accOn)}</span>
      </button>
      <button class="r" type="button" onclick={phone.grantBattery} aria-label={t('保持后台运行')}>
        <span class="r-main"><span class="r-tx">{t('保持后台运行')}</span>{#if !phone.batteryOk}<span class="r-d warn">{t('未开启')}</span>{/if}{@render statusTail(phone.batteryOk)}</span>
      </button>
      <button class="r" type="button" onclick={phone.openAppDetails} aria-label={t('自启动与后台')}>
        <span class="r-main"><span class="r-tx">{t('自启动 / 后台活动')}</span>{@render chev()}</span>
      </button>
      <button class="r" type="button" onclick={phone.onImeRow} aria-label={t('Bridge 输入法')}>
        <span class="r-main"><span class="r-tx">{t('Bridge 输入法')}</span>{#if !phone.imeEnabled}<span class="r-d warn">{t('未开启')}</span>{/if}{@render statusTail(phone.imeEnabled)}</span>
      </button>
    </div>
    {#if phone.policy}{@render pPhonePolicy(phone.policy)}{/if}
  {/if}
  {#if phone.hasFloatShell}
    {@render ghead(t('悬浮外壳'))}
    <div class="ig">
      <div class="r">
        <span class="r-main"><span class="r-tx">{t('悬浮外壳')}</span><Toggle checked={phone.floatShellOn} onchange={phone.toggleFloatShell} label={t('悬浮外壳')} /></span>
      </div>
      <div class="r">
        <span class="r-main"><span class="r-tx">{t('挖孔定位诊断')}</span><Toggle checked={phone.cutoutDbgOn} onchange={phone.toggleCutoutDbg} label={t('挖孔定位诊断')} /></span>
      </div>
      <button class="r" type="button" onclick={phone.startCutoutCal}>
        <span class="r-main"><span class="r-tx">{t('校准挖孔位置')}</span>{@render chev()}</span>
      </button>
    </div>
  {/if}
{/snippet}

{#snippet pPhonePolicy(pol)}
  {@render ghead(t('叫停'))}
  <div class="ig">
    <div class="r">
      <span class="r-main"><span class="r-tx">{t('音量下键叫停')}</span><Toggle checked={pol.estopKey} onchange={() => phone.setEstopKey(!pol.estopKey)} label={t('音量下键叫停')} /></span>
    </div>
    {#if pol.estopKey && !pol.keyFilter}
      <button class="r" type="button" onclick={phone.grantAccessibility}>
        <span class="r-main"><span class="r-tx">{t('打开无障碍设置')}</span>{@render chev()}</span>
      </button>
    {/if}
  </div>
  {#if pol.estopKey && !pol.keyFilter}{@render gfoot(t('需要在系统「无障碍」里把 Bridge 关闭再开启一次才生效。'))}{/if}

  {@render ghead(t('可操作的 app'))}
  <div class="ig">
    {#each [{ value: 'all', label: t('不限制') }, { value: 'ask', label: t('按应用授权') }] as o (o.value)}
      <button class="r" type="button" onclick={() => phone.setAppScope(o.value)}>
        <span class="r-main"><span class="r-tx">{o.label}</span>{#if pol.appScope === o.value}{@render check()}{/if}</span>
      </button>
    {/each}
  </div>

  {#if pol.appScope === 'ask' && pol.allowed.length}
    {@render ghead(t('始终允许'))}
    <div class="ig">
      {#each pol.allowed as a (a.pkg)}
        <div class="r">
          <span class="r-main">
            <span class="r-tx">{a.label || a.pkg}{#if a.label && a.label !== a.pkg}<span class="r-sub">{a.pkg}</span>{/if}</span>
            <span class="dv-minis"><button type="button" onclick={() => phone.removeAllowedApp(a.pkg)}>{t('移除')}</button></span>
          </span>
        </div>
      {/each}
    </div>
  {/if}
{/snippet}

{#snippet dvMsg()}
  {#if dev.dvErr}<p class="gfoot dv-err">{dev.dvErr}</p>{:else if dev.dvNote}<p class="gfoot">{dev.dvNote}</p>{/if}
{/snippet}

{#snippet pDevices()}
  {@render dvMsg()}
  {#if thisComputer.supported}
    {@render ghead(t('这台电脑'))}
    <div class="ig">
      {#each dev.DV_TIERS as o (o.value)}
        <button class="r" type="button" onclick={() => setThisComputerMode(o.value)}>
          <span class="r-main"><span class="r-tx">{o.label}</span>{#if thisComputer.mode === o.value}{@render check()}{/if}</span>
        </button>
      {/each}
    </div>
    {#if dev.dvThisFoot}{@render gfoot(dev.dvThisFoot)}{/if}
    {#if thisComputer.active}
      <div class="ig">
        <button class="r" type="button" onclick={stopThisComputer}>
          <span class="r-main center"><span class="r-tx red">{t('立即停止本轮操作')}<span class="r-sub">{tr(thisComputer.source) || 'agent'} · {tr(thisComputer.lastAction || '')}</span></span></span>
        </button>
      </div>
    {/if}
  {/if}

  {@render ghead(t('我的设备'))}
  <div class="ig">
    {#if !devices.list.length}
      <div class="r"><span class="r-main"><span class="r-tx">{devices.loaded ? t('还没有设备') : t('正在读取…')}</span></span></div>
    {/if}
    {#each devices.list as d (d.id)}
      <button class="r" type="button" onclick={() => dev.openDevice(d)}>
        <span class="r-main">
          <span class="r-tx"><span class="r-lbl">{d.name}{#if d.id === dev.myDeviceId}<span class="pill">{t('这台')}</span>{/if}</span><span class="r-sub">{deviceStatusLine(d, t)}</span></span>
          {@render chev()}
        </span>
      </button>
    {/each}
  </div>
  {#if devices.loaded && !devices.list.length}{@render gfoot(t('在电脑上装 bridge 桌面客户端并用同一个账号登录，它就会出现在这里。'))}{/if}

  {@render ghead(t('端口转发'))}
  <div class="ig">
    {#if forwards.err}
      <div class="r"><span class="r-main"><span class="r-tx">{t('端口转发')}<span class="r-sub err">{forwards.err}</span></span></span></div>
    {/if}
    {#each forwards.list as f (f.token)}
      <div class="r">
        <span class="r-main">
          <span class="r-tx">{(f.label ? f.label + ' · ' : '') + t('端口 {port}', { port: f.port })}<span class="r-sub dv-url">{(f.deviceName ? f.deviceName + ' · ' : '') + forwardShareUrl(f)}</span></span>
          <span class="dv-minis">
            <button type="button" onclick={() => window.open(forwardShareUrl(f), '_blank', 'noopener')}>{t('打开')}</button>
            <button type="button" onclick={() => dev.copyDv(forwardShareUrl(f))}>{t('复制')}</button>
            <button type="button" class="red" disabled={dev.dvBusy === 'fwd:' + f.token} onclick={() => dev.dropFwdDv(f)}>{t('删除')}</button>
          </span>
        </span>
      </div>
    {/each}
    {#if dev.dvFwdChoices.length}
      <button class="r" type="button" onclick={dev.openFwdNew}><span class="r-main"><span class="r-tx accent">{t('新的转发…')}</span></span></button>
    {:else}
      <div class="r"><span class="r-main"><span class="r-tx">{t('没有能转发端口的电脑')}<span class="r-sub">{t('需要新版桌面客户端在线')}</span></span></span></div>
    {/if}
  </div>
  {@render gfoot(t('把电脑上的本机端口（dev server、本机模型接口）接到服务器：手机上也能打开，Claude 也能用。持有地址的人都能访问，不用了就删掉。'))}

{/snippet}

{#snippet pDevice(id)}
  {@const d = devices.list.find((x) => x.id === id)}
  {#if d}
    <div class="hero">
      <div class="hero-name" class:cjk={hasCjk(d.name)}>{d.name}</div>
      <div class="hero-sub">{deviceStatusLine(d, t)}</div>
    </div>
    {@render dvMsg()}
    {@render ghead(t('名字'))}
    <div class="ig">
      <div class="r">
        <span class="r-main">
          <input class="dv-in" bind:value={dev.dvName} />
          <span class="dv-minis"><button type="button" disabled={dev.dvBusy === 'name' || !dev.dvName.trim() || dev.dvName.trim() === d.name} onclick={() => dev.renameDv(d)}>{t('保存')}</button></span>
        </span>
      </div>
    </div>
    <div class="ig">
      {#if d.client?.os || d.platform}<div class="r"><span class="r-main"><span class="r-tx">{t('系统')}</span><span class="r-d">{d.client?.os || d.platform}</span></span></div>{/if}
      {#if d.hostname}<div class="r"><span class="r-main"><span class="r-tx">{t('主机名')}</span><span class="r-d">{d.hostname}</span></span></div>{/if}
      {#if d.client?.version}<div class="r"><span class="r-main"><span class="r-tx">{t('客户端版本')}</span><span class="r-d num">{d.client.version}</span></span></div>{/if}
      <div class="r"><span class="r-main"><span class="r-tx">{t('类型')}</span><span class="r-d">{d.kind === 'legacy' ? t('老客户端') : t('桌面客户端')}</span></span></div>
      {#if d.sameMachine}<div class="r"><span class="r-main"><span class="r-tx">{t('与服务器是同一台')}</span></span></div>{/if}
    </div>
    <div class="ig">
      {#if d.online}
        <button class="r" type="button" disabled={dev.dvBusy === 'stop'} onclick={() => dev.stopDv(d)}><span class="r-main center"><span class="r-tx">{t('断开')}</span></span></button>
      {/if}
      {#if !d.revoked}
        <button class="r" type="button" disabled={dev.dvBusy === 'revoke'} onclick={() => dev.revokeDv(d)}><span class="r-main center"><span class="r-tx red">{t('吊销')}</span></span></button>
      {:else}
        <button class="r" type="button" disabled={dev.dvBusy === 'delete'} onclick={() => dev.deleteDv(d)}><span class="r-main center"><span class="r-tx red">{t('删除')}</span></span></button>
      {/if}
    </div>
  {:else}
    {@render gfoot(t('这台设备已不在'))}
  {/if}
{/snippet}

{#snippet pFwdNew()}
  {@render dvMsg()}
  {@render ghead(t('哪台电脑'))}
  <div class="ig">
    {#each dev.dvFwdChoices as o (o.value)}
      <button class="r" type="button" onclick={() => (dev.dvFwdDevice = o.value)}><span class="r-main"><span class="r-tx">{o.label}</span>{#if dev.dvFwdDevice === o.value}{@render check()}{/if}</span></button>
    {/each}
  </div>
  {@render ghead(t('本机端口'))}
  <div class="ig">
    <div class="r"><span class="r-main"><input class="dv-in" bind:value={dev.dvFwdPort} inputmode="numeric" placeholder="5173" /></span></div>
    <div class="r"><span class="r-main"><input class="dv-in" bind:value={dev.dvFwdLabel} placeholder={t('备注（可选）')} /></span></div>
  </div>
  <div class="ig">
    <button class="r" type="button" disabled={dev.dvBusy === 'fwd' || !dev.dvFwdPort} onclick={dev.addFwdDv}><span class="r-main center"><span class="r-tx accent">{t('接通')}</span></span></button>
  </div>
{/snippet}
{#if pid === 'agentapi'}{@render pAgentApi()}
{:else if pid === 'phone'}{@render pPhone()}
{:else if pid === 'devices'}{@render pDevices()}
{:else if pid === 'fwd-new'}{@render pFwdNew()}
{:else if pid.startsWith('device:')}{@render pDevice(pid.slice(7))}
{/if}

<style>
  @import './kit.css';
  .cn-wins { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
  .cn-win { font-family: var(--i-mono); font-weight: 500; letter-spacing: 0; }
  .cn-dot { width: 7px; height: 7px; border-radius: 50%; box-shadow: inset 0 0 0 1.3px var(--i-label3); }
  .cn-dot.on { background: var(--i-ok); box-shadow: none; }
  .r-d .cn-dot { display: inline-block; margin-right: 6px; vertical-align: 1px; }
  .cn-warn { color: var(--i-warn); }
  .cn-code { display: block; padding: 2px 0 0; font-size: 13px; color: var(--i-label); }
  .seg-wrap.cn-seg { margin-bottom: 26px; }
  .cn-audit { position: relative; }
  .cn-audit::before { content: ''; position: absolute; top: 0; left: 16px; right: 0; height: 1px; background: var(--i-sep); }
</style>
