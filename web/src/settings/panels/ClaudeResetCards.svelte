<script>
  // 某个账号的重置卡。正文与旧外壳共用（components/ClaudeResets.svelte）
  import ClaudeResets from '../../components/ClaudeResets.svelte';
  import { ags } from '../../lib/agentSettings.svelte.js';
  import { t } from '../../lib/i18n.js';
  import { whenText } from '../state/serverView.js';
  let { arg } = $props();
  const account = $derived(ags.accounts.find((a) => a.id === arg));
  const expiry = (g) => (g.endsAt ? t('{time} 到期', { time: whenText(g.endsAt, { day: g.endsAt - Date.now() > 86400_000 }) }) : '');
</script>
{#if account}<div class="lk-raw"><ClaudeResets {account} skin="look" {expiry} /></div>{/if}
