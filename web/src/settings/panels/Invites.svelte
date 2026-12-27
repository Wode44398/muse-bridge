<script>
  // 邀请码：谁拿到都能注册，所以没用过的都能作废；还能用的才给复制。迁来的成员的设置码也在这张表里，只能给他本人
  import { sa } from '../../lib/serverAdmin.svelte.js';
  import { copyText } from '../../lib/clipboard.js';
import { showToast } from '../../lib/toast.svelte.js';
  import { t, tc } from '../../lib/i18n.js';
  import { Act, Empty, Row, Section } from '../ui.js';
  import adapter, { closed, member } from '../adapters/members.svelte.js';
  import { askOf, closeAsk, hostAsk } from '../ask.svelte.js';
  import { useShell } from '../shell/ctx.js';
  import { inviteView } from '../state/membersView.js';
  import { act, acting, broke, keyOf } from '../write.svelte.js';
  const { nav, page } = useShell(), REF = 'members.dropInvite';
  const c = $derived(adapter.cell('invites')), old = $derived(c?.load === 'stale'), list = $derived([...sa.invites].sort((a, b) => (a.used || a.expired ? 1 : 0) - (b.used || b.expired ? 1 : 0) || b.created - a.created));
  let copied = $state('');
  async function copy(code) { if (!(await copyText(code))) { showToast(t('复制失败'), 'err'); return; } copied = code; setTimeout(() => { if (copied === code) copied = ''; }, 1600); }
  const hosts = new Map();
  const host = (code) => { let h = hosts.get(code); if (!h) hosts.set(code, (h = { live: () => page?.active ?? true })); return h; };
  const codes = $derived(list.map((i) => i.code).join('\n'));
  $effect(() => { const offs = (codes ? codes.split('\n') : []).map((x) => hostAsk(keyOf(REF, { item: x }), host(x))); return () => offs.forEach((f) => f()); });
  const TONE = { warn: 'warn' };
</script>

{#snippet make()}<Act data-row="members.invite" disabled={old} onclick={() => nav.follow({ sheet: 'InviteNew', title: t('生成邀请码') })}>{t('生成邀请码')}</Act>{/snippet}
<Section id="codes" title={tc('admin', '邀请码')} act={make}>
  {#if c?.value === undefined}{#if c?.load === 'failed'}<Row label={tc('admin', '邀请码')} value="—" stale />{:else}<Row loading />{/if}
  {:else}
    {#each list as i (i.code)}{@const v = inviteView(i, { closed: closed(), who: i.setupFor ? member(i.setupFor)?.name : '' })}{@const at = { item: i.code }}{@const why = broke(REF, at)}
      <Row kind="mono" label={i.code} sub={v.sub} value={v.text} tone={TONE[v.tone] || ''} off={v.tone === 'off'} stale={old} {trail} state={why ? 'broken' : ''} error={why} onretry={() => act(REF, at, { inline: true })} ask={askOf(host(i.code))} onask={closeAsk} />
      {#snippet trail()}{#if v.copy}<Act onclick={() => copy(i.code)}>{copied === i.code ? t('已复制') : t('复制')}</Act>{/if}{#if v.drop}<Act busy={acting(REF, at)} busyText={t('正在作废…')} disabled={old} onclick={() => act(REF, at, { confirm: 'ask', inline: true })}>{t('作废')}</Act>{/if}{/snippet}
    {:else}<Empty text={t('暂无邀请码')} />{/each}
  {/if}
</Section>

<style>
  :global(.look .lk-it.mono .lk-lt) { font: 500 14px/20px var(--lk-mono); letter-spacing: .02em; user-select: text; }
</style>
