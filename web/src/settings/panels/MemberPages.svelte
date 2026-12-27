<script>
  // 给这位成员用哪些分页。接口收的是整份名单，所以一次只写一项（whole）：保存中别的点不动，免得后一次拿着旧名单把前一次盖掉
  import { sa } from '../../lib/serverAdmin.svelte.js';
  import { t } from '../../lib/i18n.js';
  import { Act, Agents, NAMES, outcome } from '../ui.js';
  import { member } from '../adapters/members.svelte.js';
  import { grantable, pageWhy } from '../state/membersView.js';
  import { blocked, recheck, retry, viewCell, wholeBusy, write } from '../write.svelte.js';
  let { arg } = $props();
  const REF = 'members.u.page', at = (id) => ({ arg, item: id });
  const u = $derived(member(arg)), all = $derived(sa.agentStatus);
  const cells = $derived(all.map((a) => ({ a, c: viewCell(REF, at(a.id)) })));
  const going = (c) => c?.state === 'saving' || c?.state === 'waiting';
  const value = $derived(cells.filter(({ c }) => (going(c) ? c.next : c?.value)).map(({ a }) => a.id));
  const busy = $derived(wholeBusy(REF, { arg })), stale = $derived(blocked('members.u.name', { arg }) === 'stale');
  const flip = (next) => { const id = all.map((a) => a.id).find((x) => next.includes(x) !== value.includes(x)); if (id) write(REF, next.includes(id), at(id), { whole: true }); };
  /** 给不了的写原因；全局关着的可以先给上，开了才生效 */
  const notes = $derived(all.map((a) => [a, pageWhy(a, u)]).filter(([, why]) => why).map(([a, why]) => ({ id: a.id, name: NAMES[a.id] ?? a.label, why })));
  const said = $derived(cells.map(({ a, c }) => ({ a, w: c?.state && c.state !== 'ok' ? outcome(c.state === 'failed' ? 'rejected' : c.state, c.error) : null, c })).filter((x) => x.w));
</script>

{#if u}
  <Agents ids={all.map((a) => a.id)} {value} least={0} label={t('可用分页')} disabled={stale || busy} pend={cells.filter(({ c }) => going(c)).map(({ a }) => a.id)} off={all.filter((a) => !grantable(a, u)).map((a) => a.id)} onchange={flip} />
  {#each said as { a, w, c } (a.id)}
    {#if !going(c)}<p class="lk-hint msg" class:lk-err={w.tone === 'err'} class:lk-warn={w.tone === 'warn'} role="status"><span>{NAMES[a.id] ?? a.label}：{w.text}</span>{#if w.act === 'retry'}<Act onclick={() => retry(REF, at(a.id))}>{w.actText}</Act>{:else if w.act === 'recheck'}<Act onclick={() => recheck(REF, at(a.id))}>{w.actText}</Act>{/if}</p>{/if}
  {/each}
  {#if notes.length}<div class="why">{#each notes as n (n.id)}<p><b>{n.name}</b>{n.why}</p>{/each}</div>{/if}
{/if}

<style>
  .msg { display: flex; align-items: baseline; gap: 14px; padding: 14px 0 0 !important; }
  .msg.lk-err { color: var(--lk-red); }
  .msg.lk-warn { color: var(--lk-warn); }
  .why { display: flex; flex-wrap: wrap; gap: 2px 24px; padding-top: 14px; }
  .why p { font-size: 13px; line-height: 18px; color: var(--lk-ink3); }
  .why b { font-weight: 400; color: var(--lk-ink2); margin-right: 8px; }
</style>
