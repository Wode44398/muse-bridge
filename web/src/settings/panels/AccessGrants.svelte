<script>
  // 已授权的应用。还没到期的免确认时段逐条列在名字下面：此刻有哪些调用不用批准，不能省
  import { slide } from 'svelte/transition';
  import { ui } from '../../lib/state.svelte.js';
  import { t } from '../../lib/i18n.js';
  import { grantTitle } from '../../lib/connector.svelte.js';
  import { Act, DUR, Empty, Row, reduced } from '../ui.js';
  import { cellOf } from '../adapters/index.js';
  import connector from '../adapters/connector.svelte.js';
  import { grantLine, mcp, windowLine } from '../state/access.svelte.js';
  import { act, acting, broke } from '../write.svelte.js';
  import { useShell } from '../shell/ctx.js';
  const { nav } = useShell(), load = $derived(cellOf('connector.grants')?.load), list = $derived(mcp.value?.grants || []);
  let open = $state(''), now = $state(Date.now());
  // 时段到点就没了，服务器不会专门来说一声
  $effect(() => { const id = setInterval(() => { now = Date.now(); }, 15_000); return () => clearInterval(id); });
  const live = (g) => (g.windows || []).filter((w) => w.until > now);
  function ask(g) { const s = /** @type {any} */ (connector.ask)('revoke', undefined, { item: g.id }); return { q: s.title, t: s.body, yes: s.yes, red: true, fn: () => act('connector.revoke', { item: g.id }, { inline: true }) }; }
</script>

{#each list as g (g.id)}
  {@const at = { item: g.id }}{@const why = broke('connector.revoke', at)}{@const wins = live(g)}
  <div transition:slide|local={{ duration: reduced() ? 0 : DUR.base }}>
    <Row id="connector.grants:{g.id}" label={grantTitle(g)} sub={grantLine(g)} state={why ? 'broken' : ''} error={why} ask={open === g.id ? ask(g) : null} onask={() => (open = '')} below={wins.length ? windows : null}>
      {#snippet trail()}
        <Act onclick={() => nav.push({ page: 'shared/access-app-log', arg: g.id })}>{t('记录')}</Act>
        <Act busy={acting('connector.revoke', at)} busyText={t('正在吊销…')} disabled={ui.offline || load === 'stale'} onclick={() => (open = open === g.id ? '' : g.id)}>{t('吊销')}</Act>
      {/snippet}
    </Row>
  </div>
  {#snippet windows()}<ul>{#each wins as w (w.key)}<li>{windowLine(w)}</li>{/each}</ul>{/snippet}
{:else}{#if load === 'ready'}<Empty text={t('暂无已授权的应用')} />{:else if load === 'failed'}<Row label={t('已授权的应用')} value="—" stale />{:else if load !== 'stale'}<Row loading />{/if}{/each}

<style>
  ul { list-style: none; margin: -4px 0 0; padding: 0 0 12px; font-size: 13px; line-height: 20px; color: var(--lk-ink2); }
</style>
