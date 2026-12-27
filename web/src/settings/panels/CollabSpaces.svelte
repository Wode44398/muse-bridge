<script>
  // 协作空间名单：名字、路径、开着的几项，右边是参与的几家。设为协作空间在侧栏的文件夹菜单里，没有时写明去哪里
  import { t } from '../../lib/i18n.js';
  import { agentName } from '../../lib/collab/agents.js';
  import { collabAgents, collabRows, collabSet as C } from '../../components/settings/collab/store.svelte.js';
  import { midPath, participants, spaceBadges } from '../../components/settings/collab/core.js';
  import { Empty, Mark, Row } from '../ui.js';
  import { cellOf } from '../adapters/index.js';
  import { cx } from '../context.svelte.js';
  import { useShell } from '../shell/ctx.js';
  import { whole } from '../state/whole.js';
  const { nav } = useShell(), load = $derived(cellOf('collab.spaces')?.load), all = $derived(collabAgents());
  const list = $derived(collabRows().on.map((r) => { const b = spaceBadges(r.entry, C.defaults, C.range); return { ...r, who: participants(r.entry, all), tags: [b.ask ? t('派发前确认') : '', b.limits ? t('单独上限') : '', b.debug ? t('协作调试') : ''].filter(Boolean) }; }));
  // 手机上一行放不下几个小签，接在路径后面
  const sub = (r) => [midPath(r.path, cx.wide ? 64 : 40), ...(cx.wide ? [] : r.tags.map(whole))].join(' · ');
</script>

{#each list as r (r.key)}
  <Row id="collab.spaces:{r.key}" icon="folder" label={r.name} sub={sub(r)} tag={cx.wide ? r.tags.join(' · ') : ''} name="{r.name}，{r.who.map(agentName).join('、')}" chev="go" onclick={() => nav.push({ page: 'shared/collab-space', arg: r.key })}>
    {#snippet trail()}<span class="who">{#each all as id (id)}<i class:off={!r.who.includes(id)}><Mark {id} s={16} mono /></i>{/each}</span>{/snippet}
  </Row>
{:else}{#if load === 'ready'}<Empty text={t('暂无协作空间')} />{:else if load === 'failed'}<Row label={t('协作空间')} value="—" stale />{:else if load !== 'stale'}<Row loading />{/if}{/each}

<style>
  /* 每家占一格，没参与的空着：上下对齐，看一眼就知道哪几个空间少了谁 */
  .who { display: inline-flex; align-items: center; gap: 8px; color: var(--lk-ink2); }
  .who i { width: 16px; height: 16px; display: grid; place-items: center; }
  .who .off { visibility: hidden; }
</style>
