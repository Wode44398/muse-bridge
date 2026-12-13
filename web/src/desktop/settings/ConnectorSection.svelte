<script>
  // 设置 · Agent 接入 · bridge 连接器（桌面壳）：让 claude.ai、Claude App 等以远程 MCP 连接器接进来——
  // 连接地址、启用、批准方式（主机）、已授权的客户端、调用记录。数据面 lib/connector.svelte.js（手机 DevicePages 共用），
  // 后端 /api/connector*。服务器没有这个接口（404）时整块不出现。
  import { untrack } from 'svelte';
  import DGroup from '../kit/DGroup.svelte';
  import DRow from '../kit/DRow.svelte';
  import DButton from '../kit/DButton.svelte';
  import DSwitch from '../kit/DSwitch.svelte';
  import DSegmented from '../kit/DSegmented.svelte';
  import DSelect from '../kit/DSelect.svelte';
  import DField from '../kit/DField.svelte';
  import AuditList from '../../components/connector/AuditList.svelte';
  import { t } from '../../lib/i18n.js';
  import { copyText } from '../../lib/agentKeys.svelte.js';
  import {
    connector, audit, watchConnector, setConnectorSettings, revokeConnectorGrant, loadAudit, closeAudit,
    grantTitle, grantMeta, windowLabel, confirmChoices, windowChoices, deviceChoices,
    clientMeta, createConnectorClient, deleteConnectorClient, dismissFreshClient,
  } from '../../lib/connector.svelte.js';

  let { fl = () => false } = $props();   // 设置搜索跳转后的高亮

  $effect(() => untrack(() => watchConnector()));

  let askId = $state('');      // 正在确认吊销的那一条
  let note = $state('');
  let noteTimer = 0;
  function flash(text) { note = text; clearTimeout(noteTimer); noteTimer = setTimeout(() => { note = ''; }, 1800); }
  async function copy(text) { flash((await copyText(text)) ? t('已复制') : t('复制失败')); }
  async function revoke(id) {
    askId = '';
    if (await revokeConnectorGrant(id)) flash(t('已吊销，那个客户端立刻失去访问'));
  }
  const set = (patch) => setConnectorSettings(patch);
  const s = $derived(connector.settings);
  const CONFIRM = confirmChoices();
  const confirmOpts = CONFIRM.map((o) => ({ value: o.value, label: o.label }));
  const filterName = $derived.by(() => {
    const g = audit.grant && connector.grants.find((x) => x.id === audit.grant);
    return g ? grantTitle(g) : '';
  });
  function showAudit(grant) { loadAudit(grant); }

  // 手动登记客户端（给要求手填「客户端编号」的，如 Muse）
  let cliName = $state(''), cliUri = $state(''), cliSecret = $state(false), cliAsk = $state('');
  async function cliCreate() {
    if (!cliName.trim() || connector.busy === 'client') return;
    if (await createConnectorClient({ name: cliName, redirectUri: cliUri, secret: cliSecret })) { cliName = ''; cliUri = ''; cliSecret = false; }
  }
  async function cliDelete(id) { cliAsk = ''; if (await deleteConnectorClient(id)) flash(t('已删除，它名下的授权一并失效')); }
</script>

{#if !connector.missing}
  {#if connector.err}<p class="cn-msg err sel-text">{connector.err}</p>{:else if note}<p class="cn-msg">{note}</p>{/if}

  <DGroup label={t('bridge 连接器')} foot={connector.loaded && !connector.grants.length ? t('在 Claude 的「添加自定义连接器」里填这个地址。') : ''}>
    <DRow title={t('连接地址')} sub={connector.url || (connector.loaded ? '—' : t('正在读取…'))} subSelectable highlight={fl('mc-url')}>
      {#snippet trailing()}
        {#if connector.url}<DButton size="sm" variant="ghost" onclick={() => copy(connector.url)}>{t('复制')}</DButton>{/if}
      {/snippet}
    </DRow>
    {#if connector.loaded}
      <DRow title={t('启用')}>
        {#snippet trailing()}
          {#if connector.canManage}
            <DSwitch checked={!!s.enabled} onchange={(v) => set({ enabled: v })} />
          {:else}
            <span class="cn-state"><i class="cn-dot" class:on={!!s.enabled}></i>{s.enabled ? t('已启用') : t('已停用')}</span>
          {/if}
        {/snippet}
      </DRow>
      {#if connector.canManage}
        <DRow title={t('允许完全访问')}>
          {#snippet trailing()}
            <DSwitch checked={!!s.allowFull} onchange={(v) => set({ allowFull: v })} />
          {/snippet}
        </DRow>
      {/if}
    {/if}
  </DGroup>

  {#if connector.fresh}
    <section class="cn-fresh">
      <div class="cn-fresh-h">{t('新客户端：{name}', { name: connector.fresh.name })}</div>
      <div class="cn-kv"><span>{t('客户端编号')}</span><code class="cn-key sel-text">{connector.fresh.id}</code><DButton size="sm" onclick={() => copy(connector.fresh.id)}>{t('复制')}</DButton></div>
      {#if connector.fresh.secret}
        <div class="cn-kv"><span>{t('客户端密钥')}</span><code class="cn-key sel-text">{connector.fresh.secret}</code><DButton size="sm" onclick={() => copy(connector.fresh.secret)}>{t('复制')}</DButton></div>
      {/if}
      <div class="cn-fresh-f">
        <p>{connector.fresh.secret ? t('把编号和密钥填进对方的连接器设置。密钥只显示这一次。') : t('把编号填进对方的「客户端编号」。')}</p>
        <DButton size="sm" variant="ghost" onclick={dismissFreshClient}>{connector.fresh.secret ? t('我已保存好') : t('完成')}</DButton>
      </div>
    </section>
  {/if}

  {#if connector.loaded}
    <DGroup label={t('手动登记的客户端')} foot={t('给要求填「客户端编号」的客户端用（如 Muse）。跳回地址留空时，第一次授权允许后固定。')}>
      {#each connector.clients as c (c.id)}
        <DRow title={c.name || c.id} sub={clientMeta(c)} highlight={fl('mc-clients')}>
          {#snippet trailing()}
            <span class="cn-acts">
              {#if cliAsk === c.id}
                <DButton size="sm" variant="ghost" onclick={() => (cliAsk = '')}>{t('取消')}</DButton>
                <DButton size="sm" variant="danger" disabled={connector.busy === 'client-del:' + c.id} onclick={() => cliDelete(c.id)}>{t('确认删除')}</DButton>
              {:else}
                <DButton size="sm" variant="ghost" onclick={() => copy(c.id)}>{t('复制编号')}</DButton>
                <DButton size="sm" variant="danger" onclick={() => (cliAsk = c.id)}>{t('删除')}</DButton>
              {/if}
            </span>
          {/snippet}
        </DRow>
      {/each}
      <DRow title={t('名称')} highlight={!connector.clients.length && fl('mc-clients')}>
        {#snippet trailing()}<DField bind:value={cliName} placeholder={t('客户端名称，如 Muse')} width="260px" />{/snippet}
      </DRow>
      <DRow title={t('跳回地址')} sub={t('可选')}>
        {#snippet trailing()}<DField bind:value={cliUri} placeholder="https://…" width="260px" />{/snippet}
      </DRow>
      <DRow title={t('同时生成客户端密钥')}>
        {#snippet trailing()}<DSwitch checked={cliSecret} onchange={(v) => (cliSecret = v)} />{/snippet}
      </DRow>
      <DRow title="">
        {#snippet trailing()}
          <DButton size="sm" variant="primary" disabled={!cliName.trim() || connector.busy === 'client'} onclick={cliCreate}>{t('登记客户端')}</DButton>
        {/snippet}
      </DRow>
    </DGroup>
  {/if}

  {#if connector.loaded && connector.canManage}
    <DGroup label={t('批准')} foot={s.confirm === 'none' ? t('工具调用直接执行，发短信、打电话也不再确认。') : ''}>
      <DRow title={t('确认方式')} highlight={fl('mc-confirm')}>
        {#snippet trailing()}
          <DSegmented options={confirmOpts} value={s.confirm} onchange={(v) => set({ confirm: v })} />
        {/snippet}
      </DRow>
      {#if s.confirm !== 'none'}
        <DRow title={t('同类免批时长')}>
          {#snippet trailing()}
            <DSelect options={windowChoices()} value={s.windowMin} width="120px" onchange={(v) => set({ windowMin: v })} />
          {/snippet}
        </DRow>
      {/if}
      <DRow title={t('默认设备')}>
        {#snippet trailing()}
          <DSelect options={deviceChoices()} value={s.defaultDevice || ''} width="220px" onchange={(v) => set({ defaultDevice: v })} />
        {/snippet}
      </DRow>
    </DGroup>
  {/if}

  <DGroup label={t('已授权的客户端')}>
    {#if !connector.loaded}
      <DRow title={t('正在读取…')} />
    {:else if !connector.grants.length}
      <DRow title={t('还没有授权的客户端')} highlight={fl('mc-grants')} />
    {:else}
      {#each connector.grants as g (g.id)}
        <div class="drow cn-grant" class:hl={fl('mc-grants')}>
          <div class="cn-gtx">
            <span class="cn-gt">{grantTitle(g)}</span>
            <span class="cn-gs">{grantMeta(g)}</span>
            {#if g.windows?.length}
              <span class="cn-wins">{#each g.windows as w (w.key)}<span class="cn-win">{windowLabel(w)}</span>{/each}</span>
            {/if}
          </div>
          <span class="cn-acts">
            {#if askId === g.id}
              <DButton size="sm" variant="ghost" onclick={() => (askId = '')}>{t('取消')}</DButton>
              <DButton size="sm" variant="danger" disabled={connector.busy === 'revoke:' + g.id} onclick={() => revoke(g.id)}>{t('确认吊销')}</DButton>
            {:else}
              <DButton size="sm" variant="ghost" onclick={() => showAudit(g.id)}>{t('记录')}</DButton>
              <DButton size="sm" variant="danger" onclick={() => (askId = g.id)}>{t('吊销')}</DButton>
            {/if}
          </span>
        </div>
      {/each}
    {/if}
  </DGroup>

  <DGroup label={t('调用记录')}>
    {#if !audit.open}
      <DRow title={t('查看调用记录')} chevron={false} onclick={() => showAudit('')} highlight={fl('mc-audit')} />
    {:else}
      <DRow title={filterName ? t('只看 {name}', { name: filterName }) : t('全部客户端')} sub={audit.err ? '' : audit.loading && !audit.loaded ? t('正在读取…') : t('{n} 次调用', { n: audit.calls.length })} highlight={fl('mc-audit')}>
        {#snippet trailing()}
          <span class="cn-acts">
            {#if filterName}<DButton size="sm" variant="ghost" onclick={() => showAudit('')}>{t('看全部')}</DButton>{/if}
            <DButton size="sm" variant="ghost" disabled={audit.loading} onclick={() => loadAudit()}>{t('刷新')}</DButton>
            <DButton size="sm" variant="ghost" onclick={closeAudit}>{t('收起')}</DButton>
          </span>
        {/snippet}
      </DRow>
      {#if audit.err}
        <DRow title={audit.err} danger />
      {:else if audit.loaded && !audit.calls.length}
        <DRow title={t('还没有调用记录')} />
      {:else if audit.calls.length}
        <div class="drow cn-audit"><AuditList calls={audit.calls} variant="desk" /></div>
      {/if}
    {/if}
  </DGroup>
{/if}

<style>
  .cn-msg { margin: 0 0 10px; font-size: 12.5px; color: var(--dsk-ink-2); }
  .cn-msg.err { color: var(--dsk-crit); }
  .cn-state { display: inline-flex; align-items: center; gap: 6px; font-size: var(--dsk-fs-sm); color: var(--dsk-ink-2); }
  .cn-dot { width: 7px; height: 7px; border-radius: 50%; box-shadow: inset 0 0 0 1.3px var(--dsk-ink-3); }
  .cn-dot.on { background: var(--dsk-ok); box-shadow: none; }
  .cn-acts { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }

  /* 授权行：样子照 DRow（DGroup 按 .drow 画行间发丝线），多一行「免批至」小标签 */
  .cn-grant {
    display: flex; align-items: center; gap: var(--dsk-s3); width: 100%; box-sizing: border-box;
    min-height: var(--dsk-row-h); padding: var(--dsk-s2) var(--dsk-s3);
    font-family: var(--dsk-font); color: var(--dsk-ink);
  }
  .cn-grant.hl { animation: cn-flash 1.5s var(--dsk-ease) 1; }
  @keyframes cn-flash { 0%, 70% { background: var(--dsk-sel); } 100% { background: transparent; } }
  .cn-gtx { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .cn-gt { font-size: var(--dsk-fs-ui); line-height: 1.35; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .cn-gs { font-size: var(--dsk-fs-sm); line-height: 1.35; color: var(--dsk-ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .cn-wins { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
  .cn-win {
    padding: 1px 7px; border-radius: var(--dsk-r-xs); font-size: 11px; line-height: 16px;
    font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
    color: var(--dsk-ink-2); box-shadow: inset 0 0 0 1px var(--dsk-line);
  }
  .cn-audit { display: block; padding: 0; }

  /* 刚登记的客户端：编号（与密钥）只在这里给一次，样子照 Agent 密钥的新密钥卡 */
  .cn-fresh { margin: 0 0 22px; padding: 14px 16px; border-radius: 12px; background: var(--dsk-panel); box-shadow: inset 0 0 0 1px var(--dsk-accent); }
  .cn-fresh-h { font-size: var(--dsk-fs-body); font-weight: 600; margin-bottom: 8px; }
  .cn-kv { display: grid; grid-template-columns: 88px 1fr auto; align-items: center; gap: 10px; margin-top: 6px; font-size: var(--dsk-fs-sm); color: var(--dsk-ink-2); }
  .cn-key {
    display: block; padding: 7px 10px; border-radius: 8px; background: var(--dsk-bg); color: var(--dsk-ink);
    font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: 12.5px; line-height: 18px;
    word-break: break-all; user-select: text;
  }
  .cn-fresh-f { display: flex; align-items: center; gap: 10px; margin-top: 10px; }
  .cn-fresh-f p { flex: 1; margin: 0; font-size: 12px; line-height: 17px; color: var(--dsk-ink-2); }
</style>
