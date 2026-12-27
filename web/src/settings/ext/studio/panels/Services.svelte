<script>
  // 自己的媒体服务：一行一个，开关就地改，点开是整表保存的编辑器。成员和没有模型中心媒体服务的旧服务器用。
  // shared：管理员共享给他的，只看得到名字和有几个模型
  import { t, tc, tr } from '../../../../lib/i18n.js';
  import { showToast } from '../../../../lib/toast.svelte.js';
  import { closedNote } from '../../../../lib/ownKeys.js';
  import { deleteProvider, enabledModels, hasNewModels, lacksCredential, logoFor, sp, syncFailed } from '../../../../modules/studio/settings.svelte.js';
  import { hub, openHubSheet } from '../../../../lib/modelHub.svelte.js';
  import { panelConfirm } from '../../../state/panel-ask.js';
  import { Act, Empty, Row, Switch } from '../../../ui.js';
  import { blocked, recheck, retry, viewCell, write } from '../../../write.svelte.js';
  import { openServices } from '../open.js';
  let { shared = false } = $props();
  const REF = 'studio.service', list = $derived(shared ? sp.shared : sp.providers);
  const full = $derived(sp.member && sp.maxProviders > 0 && sp.providers.filter((p) => !p.managed).length >= sp.maxProviders), first = (s) => (String(s || '?').trim().match(/[\p{L}\p{N}]/u) || ['?'])[0].toUpperCase();
  /** 要处理的那一件；没有就空着 */
  const said = (p) => (shared ? ['', ''] : p.enabled === false ? [t('已关闭'), ''] : lacksCredential(p) ? [t('缺少 Key'), 'warn'] : syncFailed(p) ? [tc('巡检', '检查失败'), 'err'] : ['', '']);
  const models = (p) => t('{n} 个模型', { n: shared ? (p.models || []).length : enabledModels(p).length });
  // 服务器停用了成员自己的 Key：列着、能删，别的都不给
  const shut = $derived(sp.own?.ok === false);
  // 归模型中心管的，启停、Key、型号都在那边改；那边没放行时说明原因
  const open = (p) => {
    if (!p.managed) openServices({ view: 'edit', id: p.id });
    else if (!openHubSheet({ type: 'service', id: p.hubRef }) && hub.own?.text) showToast(tr(hub.own.text), 'err');
  };
  let going = $state('');
  async function drop(p) {
    if (going || !(await panelConfirm({ title: t('删除「{name}」？', { name: tr(p.name) }), desc: t('已保存的 API Key 将一并删除。此操作无法撤销。'), yes: t('删除'), danger: true }))) return;
    going = p.id;
    try { await deleteProvider(p.id); } catch (e) { showToast(e?.message || t('删除失败'), 'err'); } finally { going = ''; }
  }
</script>

{#if shut && !shared}<p class="lk-hint">{closedNote(sp.own)}</p>{/if}
{#each list as p (p.id)}
  {@const at = { item: p.id }}{@const only = shut && !shared && !p.managed}{@const c = shared || p.managed || shut ? null : viewCell(REF, at)}{@const wait = c?.state === 'saving' || c?.state === 'waiting'}{@const [value, tone] = said(p)}
  <Row id="studio.service:{p.id}" label={tr(p.name)} sub={models(p)} tag={!shared && hasNewModels(p) ? t('新') : ''} {value} {tone} off={p.enabled === false || (shut && !shared)} lead={logo} chev={shared || only ? '' : 'go'} onclick={shared || only ? null : () => open(p)}
    stale={blocked(REF, at) === 'stale'} state={!c || c.state === 'ok' ? '' : c.state === 'failed' ? 'rejected' : c.state} error={c?.error} onretry={() => retry(REF, at)} onrecheck={() => recheck(REF, at)} trail={c ? flip : only ? del : null} />
  {#snippet del()}<Act busy={going === p.id} busyText={t('正在删除…')} aria-label={going === p.id ? undefined : t('删除 {name}', { name: tr(p.name) })} onclick={() => drop(p)}>{t('删除')}</Act>{/snippet}
  {#snippet logo()}<span class="ml-mk">{#if logoFor(p)}{@html logoFor(p)}{:else}{first(p.name)}{/if}</span>{/snippet}
  {#snippet flip()}<Switch on={!!(wait ? c?.next : c?.value)} state={!c || c.state === 'ok' ? '' : c.state} disabled={!!blocked(REF, at)} label={t('启用 {name}', { name: tr(p.name) })} onchange={(v) => write(REF, v, at)} />{/snippet}
{:else}{#if sp.ok}<Empty text={t('暂无媒体服务')} />{:else if !sp.err}<Row loading /><Row loading />{/if}{/each}
{#if !shared && !shut}<Row id="studio.addService" icon="plus" label={t('添加服务')} sub={full ? t('最多 {n} 个服务', { n: sp.maxProviders }) : ''} disabled={full || !sp.ok} onclick={() => openServices({ view: 'presets' })} />{/if}

<style>
  .ml-mk { width: 20px; height: 20px; display: grid; place-items: center; font: 600 13px/20px var(--lk-sans); color: var(--lk-ink2); }
  .ml-mk :global(svg) { width: 20px; height: 20px; display: block; }
</style>
