<script>
  // 没有能用的 Claude 账号（自己没登录、服主也没提供）时输入框上方的那一条：直接引导去登录，或改用模型中心的模型。
  // 看的是 /api/status 里「这个会话 / 下一条消息用的是谁」那一份（QuotaRing 每 30 秒取一次，账号有变动当场取）；
  // 选中的是自己填的服务的模型时用不着订阅账号，不出。
  import { session, settings, status, caps } from '../../lib/state.svelte.js';
  import { isCustomModel } from '../../lib/claudeProviders.svelte.js';
  import { claudeDefaultModel } from '../../lib/caps.js';
  import { noAccountView } from '../../lib/noAccount.js';
  import { canOpenSettingsFromChat, openSettingsFromChat } from '../../lib/settingsNav.svelte.js';
  import { bandIn, bandOut } from '../../lib/transitions.js';

  const cur = $derived(session.id ? status.sessionLimits[session.id] : status.draftLimits);
  const v = $derived(cur?.blocked && !isCustomModel(settings.model || claudeDefaultModel(caps.data)) ? noAccountView('claude', cur.blocked, canOpenSettingsFromChat ? openSettingsFromChat : null) : null);
</script>

{#if v}
  <div class="band" in:bandIn out:bandOut role="status">
    <span class="band-msg">{v.title}{#if v.message}<span class="band-sub">{v.message}</span>{/if}</span>
    {#each v.acts as a (a.label)}<button class="lnk" onclick={a.run}>{a.label}</button>{/each}
  </div>
{/if}

<style>
  /* 与 ArchivedBand / RefusalBand 同一套 aux band 外形：min-h 40 / p8 / r10 / 底 --hover */
  .band { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; width: 100%; box-sizing: border-box; min-height: 40px; padding: 8px 8px 8px 12px;
    border-radius: 10px; background: var(--hover); font-size: 14px; line-height: 20px; color: var(--text); }
  .band-msg { flex: 1; min-width: 10em; }
  .band-sub { display: block; font-size: 13px; line-height: 18px; color: var(--serif); }
  .lnk { flex: none; padding: 0 4px; color: var(--serif); text-decoration: underline; text-underline-offset: 3px;
    text-decoration-color: color-mix(in srgb, currentColor 45%, transparent); font-size: 14px; line-height: 20px; border-radius: 4px; }
  @media (hover: hover) { .lnk:hover { color: var(--text); } }
</style>
