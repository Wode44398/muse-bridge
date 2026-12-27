<script>
  // 一个人的会话。点开看正文，在那里代发。没允许看内容的只有标题与时间
  import { untrack } from 'svelte';
  import { t, tc } from '../../lib/i18n.js';
  import { Act, Empty, Name, Row, Section, TableRow } from '../ui.js';
  import { allowed, chatArg, of, person, show, titleOf } from '../adapters/activity.svelte.js';
  import { useShell } from '../shell/ctx.js';
  import { whenText } from '../state/serverView.js';
  const { nav, page } = useShell(), STEP = 40;
  const who = $derived(person()), src = $derived(of('sessions', who)), list = $derived(src.value?.sessions || []), can = $derived(allowed(who));
  let n = $state(STEP);
  $effect(() => { const s = src; n = STEP; return untrack(() => show(s)); });
  // 从一段会话返回：那里可能刚开了新的一段
  $effect(() => { if (page?.active) untrack(() => src.read()); });
  const go = (sid) => nav.push({ page: 'server/session', arg: chatArg(who, sid) });
</script>

{#snippet fresh()}<Act data-row="activity.newChat" onclick={() => go('')}>{t('新会话')}</Act>{/snippet}
<Section title={tc('admin', '会话')} act={can.assist ? fresh : null} desc={src.value && !can.view ? t('该成员未允许查看对话内容，仅显示标题与时间。') : ''}>
  {#if src.load === 'failed'}<Row label={tc('admin', '会话')} value="—" stale />
  {:else if src.value === undefined}{#each { length: 4 } as _, i (i)}<Row loading />{/each}
  {:else}
    {#each list.slice(0, n) as s (s.id)}<TableRow cols="minmax(0,1fr) 112px" onclick={() => go(s.id)}><Name name={titleOf(s)} /><span class="lk-qy tm">{whenText(s.mtime)}</span></TableRow>
    {:else}<Empty text={t('暂无会话')} />{/each}
    {#if list.length > n}<div class="more"><Act onclick={() => (n += STEP)}>{t('显示更多')}</Act></div>{/if}
  {/if}
</Section>

<style>
  .tm { text-align: right; font-variant-numeric: tabular-nums; }
  .more { padding: 14px 0; border-top: 1px solid var(--lk-line); }
</style>
