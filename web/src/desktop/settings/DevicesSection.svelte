<script>
  // 设置 · 设备（桌面壳）：这台电脑的档位 · 我的设备 · 端口转发。
  // 「设备」= 登记到这个账号的电脑：Claude 跑在服务器上，经设备通道看它的屏幕、操作它、开它的终端、
  // 转发它的本机端口。数据面 lib/devices.svelte.js（手机设置、单页设置共用），后端 routes/devices.mjs。
  import DGroup from '../kit/DGroup.svelte';
  import DRow from '../kit/DRow.svelte';
  import DSegmented from '../kit/DSegmented.svelte';
  import DSelect from '../kit/DSelect.svelte';
  import DSwitch from '../kit/DSwitch.svelte';
  import DButton from '../kit/DButton.svelte';
  import DField from '../kit/DField.svelte';
  import { t, tc, tr } from '../../lib/i18n.js';
  import {
    devices, loadDevices, thisDeviceId, renameDevice, revokeDevice, deleteDevice, stopDevice,
    deviceStatusLine, forwards, loadForwards, addForward, dropForward, forwardShareUrl,
    thisComputer, setThisComputerMode, stopThisComputer, installBrowserExtension,
    setThisComputerOptions, forgetThisComputerApp,
  } from '../../lib/devices.svelte.js';
  import { copyText as copyToClipboard } from '../../lib/clipboard.js';

  let { fl = () => false } = $props();   // 设置搜索跳转后的高亮

  loadDevices(true);
  loadForwards();

  const me = thisDeviceId();
  let openId = $state('');
  let nameDraft = $state('');
  let busy = $state('');
  let err = $state('');
  let note = $state('');
  let fwdDevice = $state('');
  let fwdPort = $state('');
  let fwdLabel = $state('');

  const TIERS = [{ value: 'off', label: tc('开关', '关闭') }, { value: 'observe', label: t('仅查看') }, { value: 'control', label: t('操作') }];
  const thisSub = $derived.by(() => {
    const d = thisComputer.device;
    if (thisComputer.active) return t('进行中 · {action}', { action: tr(thisComputer.lastAction || thisComputer.source || '') });
    if (thisComputer.mode === 'off') return t('已关闭 · 此电脑在服务器上显示为离线');
    if (d && d.connected) return thisComputer.mode === 'control' ? t('已连接服务器 · Claude 可操作此电脑') : t('已连接服务器 · Claude 仅可查看，操作前需经你确认');
    if (d && d.error) return t('连接失败：{err}', { err: d.error });
    return t('正在连接服务器…');
  });
  const thisFoot = $derived(thisComputer.shortcut
    ? t('被操作时，屏幕顶部将显示提示条，可随时急停或按 {shortcut} 停止。权限档位由此电脑设定，服务器无法更改。', { shortcut: thisComputer.shortcut })
    : t('被操作时，屏幕顶部将显示提示条，可随时急停。权限档位由此电脑设定，服务器无法更改。'));

  // 「操作」档下的可选项。默认都是不收紧的那一档
  const SCOPES = [{ value: 'all', label: t('不限制') }, { value: 'apps', label: t('按应用授权') }];
  const POINTERS = [{ value: 'foreground', label: t('真实鼠标') }, { value: 'background', label: t('后台') }];
  const escSub = $derived(thisComputer.escStop && thisComputer.hooks === false ? t('无法在此电脑上启用，可能已被安全软件拦截') : '');

  const fwdChoices = $derived(devices.list.filter((d) => !d.revoked && (d.client?.caps || []).includes('http')).map((d) => ({ value: d.id, label: d.name })));
  $effect(() => { if (!fwdDevice && fwdChoices.length) fwdDevice = (fwdChoices.find((o) => o.value === me) || fwdChoices[0]).value; });

  const meta = (d) => [deviceStatusLine(d, t), d.client?.version ? 'v' + d.client.version : '', d.sameMachine ? t('与服务器为同一设备') : '']
    .filter(Boolean).join(' · ');

  async function run(key, fn, okNote = '') {
    busy = key; err = ''; note = '';
    try { await fn(); if (okNote) note = okNote; } catch (e) { err = String(e?.message || e); }
    finally { busy = ''; }
  }
  function toggle(d) {
    openId = openId === d.id ? '' : d.id;
    nameDraft = d.name;
  }
  const saveName = (d) => run('name:' + d.id, () => renameDevice(d.id, nameDraft.trim()), t('已重命名'));
  const stop = (d) => run('stop:' + d.id, () => stopDevice(d.id), t('已断开，客户端将自动重新连接'));
  const revoke = (d) => run('revoke:' + d.id, () => revokeDevice(d.id), t('已吊销，该电脑需重新登录才能连接'));
  const remove = (d) => run('delete:' + d.id, async () => { await deleteDevice(d.id); openId = ''; }, t('已删除'));

  const addFwd = () => run('fwd', async () => {
    const port = Number(fwdPort);
    if (!fwdDevice) throw new Error(t('请先选择电脑'));
    if (!(port >= 1 && port <= 65535)) throw new Error(t('端口需在 1–65535 之间'));
    await addForward(fwdDevice, port, fwdLabel.trim());
    fwdPort = ''; fwdLabel = '';
  }, t('已创建转发'));
  const delFwd = (f) => run('fwd:' + f.token, () => dropForward(f.token), t('已删除，该地址已失效'));
  async function copy(text) {
    if (await copyToClipboard(text)) { note = t('已复制'); err = ''; } else err = t('复制失败');
  }

</script>

{#if err}<p class="dv-msg err sel-text">{err}</p>{:else if note}<p class="dv-msg">{note}</p>{/if}

{#if thisComputer.supported}
  <DGroup label={t('此电脑')} foot={thisFoot}>
    <DRow title={t('Claude 访问此电脑')} sub={thisSub} highlight={fl('dv-tier')}>
      {#snippet trailing()}<DSegmented options={TIERS} value={thisComputer.mode} onchange={setThisComputerMode} />{/snippet}
    </DRow>
    {#if thisComputer.active}
      <DRow title={t('立即停止本轮操作')} danger chevron={false} onclick={stopThisComputer} />
    {/if}
    {#if thisComputer.canOptions && thisComputer.mode === 'control'}
      <DRow title={t('可操作的程序')} highlight={fl('dv-scope')}>
        {#snippet trailing()}<DSegmented options={SCOPES} value={thisComputer.scope} onchange={(v) => setThisComputerOptions({ scope: v })} />{/snippet}
      </DRow>
      {#if thisComputer.scope === 'apps'}
        {#each thisComputer.apps as a (a.key)}
          <DRow title={a.name} sub={a.path ? t('始终允许 · {path}', { path: a.path }) : t('始终允许')} subSelectable>
            {#snippet trailing()}<DButton size="sm" variant="ghost" onclick={() => forgetThisComputerApp(a.key)}>{t('移除')}</DButton>{/snippet}
          </DRow>
        {/each}
      {/if}
    {/if}
    {#if thisComputer.canOptions && thisComputer.mode !== 'off'}
      <DRow title={t('默认鼠标操作方式')} highlight={fl('dv-pointer')}>
        {#snippet trailing()}<DSegmented options={POINTERS} value={thisComputer.pointer} onchange={(v) => setThisComputerOptions({ pointer: v })} />{/snippet}
      </DRow>
      <DRow title={t('按 Esc 停止')} sub={escSub} highlight={fl('dv-esc')}>
        {#snippet trailing()}<DSwitch checked={thisComputer.escStop} onchange={(v) => setThisComputerOptions({ escStop: v })} />{/snippet}
      </DRow>
    {/if}
    {#if thisComputer.canInstallExtension}
      <DRow title={t('浏览器扩展 Web Bridge')} highlight={fl('dv-web-bridge')}
        sub={thisComputer.browsers.length
          ? t('已连接：{names}', { names: thisComputer.browsers.join('、') })
          : ''}>
        {#snippet trailing()}<DButton size="sm" onclick={installBrowserExtension}>{thisComputer.browsers.length ? t('安装到其他浏览器…') : t('安装到浏览器…')}</DButton>{/snippet}
      </DRow>
    {/if}
  </DGroup>
{/if}

<DGroup label={t('我的设备')}>
  {#if !devices.loaded}
    <DRow title={t('正在读取…')} />
  {:else if !devices.list.length}
    <DRow title={t('暂无设备')} />
  {:else}
    {#each devices.list as d (d.id)}
      <DRow title={d.name + (d.id === me ? ' · ' + t('此设备') : '')} sub={meta(d)} highlight={fl('dv-' + d.id)} onclick={() => toggle(d)} />
      {#if openId === d.id}
        <DRow title={t('名称')}>
          {#snippet trailing()}
            <span class="dv-inline">
              <DField bind:value={nameDraft} width="180px" />
              <DButton size="sm" disabled={busy === 'name:' + d.id || !nameDraft.trim() || nameDraft.trim() === d.name} onclick={() => saveName(d)}>{t('保存')}</DButton>
            </span>
          {/snippet}
        </DRow>
        <DRow title={d.hostname ? t('主机名 {host}', { host: d.hostname }) : t('设备')} sub={[d.client?.os, d.platform, d.id].filter(Boolean).join(' · ')} subSelectable>
          {#snippet trailing()}
            <span class="dv-inline">
              {#if d.online}<DButton size="sm" disabled={busy === 'stop:' + d.id} onclick={() => stop(d)}>{t('断开')}</DButton>{/if}
              {#if !d.revoked}
                <DButton size="sm" variant="danger" disabled={busy === 'revoke:' + d.id} onclick={() => revoke(d)}>{t('吊销')}</DButton>
              {:else}
                <DButton size="sm" variant="danger" disabled={busy === 'delete:' + d.id} onclick={() => remove(d)}>{t('删除')}</DButton>
              {/if}
            </span>
          {/snippet}
        </DRow>
      {/if}
    {/each}
  {/if}
</DGroup>

<DGroup label={t('端口转发')} foot={forwards.previewDomain
  ? ''
  : t('将电脑上的本机端口转发到服务器，供手机访问和 Claude 使用。任何持有地址的人均可访问，不再使用时请删除。网页应用需配置预览域名（pvPublicDomain）才能完整显示。')}>
  {#each forwards.list as f (f.token)}
    <DRow title={(f.label ? f.label + ' · ' : '') + t('端口 {port}', { port: f.port })} sub={(f.deviceName ? f.deviceName + ' · ' : '') + forwardShareUrl(f)} subSelectable>
      {#snippet trailing()}
        <span class="dv-inline">
          <DButton size="sm" variant="ghost" onclick={() => copy(forwardShareUrl(f))}>{t('复制地址')}</DButton>
          <DButton size="sm" variant="ghost" onclick={() => window.open(forwardShareUrl(f), '_blank', 'noopener')}>{t('打开')}</DButton>
          <DButton size="sm" variant="danger" disabled={busy === 'fwd:' + f.token} onclick={() => delFwd(f)}>{t('删除')}</DButton>
        </span>
      {/snippet}
    </DRow>
  {/each}
  {#if fwdChoices.length}
    <DRow title={t('新建转发')} highlight={fl('dv-forward')}>
      {#snippet trailing()}
        <span class="dv-inline">
          <DSelect options={fwdChoices} bind:value={fwdDevice} width="150px" />
          <DField bind:value={fwdPort} placeholder={t('端口')} width="76px" />
          <DField bind:value={fwdLabel} placeholder={t('备注（可选）')} width="120px" />
          <DButton size="sm" variant="primary" disabled={busy === 'fwd' || !fwdPort} onclick={addFwd}>{t('创建转发')}</DButton>
        </span>
      {/snippet}
    </DRow>
  {:else}
    <DRow title={t('暂无可转发端口的电脑')} sub={t('需要新版桌面客户端在线')} />
  {/if}
</DGroup>

<style>
  .dv-inline { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
  .dv-msg { margin: 0 0 10px; font-size: 12.5px; color: var(--dsk-text-2, var(--muted)); }
  .dv-msg.err { color: var(--dsk-red, #d4553a); }
</style>
