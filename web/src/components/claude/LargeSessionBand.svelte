<script>
  // 输入框上方的「会话记录过大」横条：记录到几百 MB 后，加载历史与续聊前的准备都会变慢，建议换一个新会话。
  // 体积由服务端随 /api/session 给出（lib/chat/largeSession.svelte.js），旧服务端不给就不出现。
  // 只是建议，不拦发送；关闭后这个会话不再提示。已归档的会话只留归档那一条。
  import { largeBytesOf, dismissLarge } from '../../lib/chat/largeSession.svelte.js';
  import { isArchivedId } from '../../lib/sessionArchive.svelte.js';
  import { fmtSize } from '../../lib/files/common.js';
  import { glyph } from '../../lib/claudeIcons.js';
  import { t } from '../../lib/i18n.js';
  import { bandIn, bandOut } from '../../lib/transitions.js';

  let { sessionId = null, onNew = null } = $props();
  const bytes = $derived(sessionId && !isArchivedId(sessionId) ? largeBytesOf(sessionId) : 0);
</script>

{#if bytes}
  <div class="band" in:bandIn out:bandOut role="status">
    <div class="band-main">
      <span class="band-msg">{t('此会话记录已达 {size}，加载与继续对话可能变慢，建议新建会话。', { size: fmtSize(bytes) })}</span>
      {#if onNew}<button type="button" class="lnk" onclick={() => onNew()}>{t('新建会话')}</button>{/if}
    </div>
    <button type="button" class="band-x" aria-label={t('关闭')} onmousedown={(e) => e.preventDefault()} onclick={() => dismissLarge(sessionId)}>
      <span class="gi" aria-hidden="true">{glyph('X')}</span>
    </button>
  </div>
{/if}

<style>
  /* 与 RefusalBand 同一套 aux band 外形：min-h 40 / p8 / r10 / 底 --hover；窄屏时链接换到文字下一行 */
  .band { display: flex; align-items: flex-start; gap: 5px; width: 100%; box-sizing: border-box; min-height: 40px; padding: 8px;
    border-radius: 10px; background: var(--hover); font-size: 14px; line-height: 20px; color: var(--text); }
  .band-main { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; align-items: baseline; gap: 3px 8px; padding: 2px 0 2px 4px; }
  .band-msg { min-width: 0; }
  .lnk { flex: none; padding: 0; color: var(--serif); text-decoration: underline; text-underline-offset: 3px;
    text-decoration-color: color-mix(in srgb, currentColor 45%, transparent); font-size: 14px; line-height: 20px; border-radius: 4px; }
  @media (hover: hover) { .lnk:hover { color: var(--text); } }
  .band-x { flex: none; width: 24px; height: 24px; display: inline-flex; align-items: center; justify-content: center; border-radius: 6px; color: var(--muted);
    transition: background-color .12s ease, color .12s ease; }
  @media (hover: hover) { .band-x:hover { color: var(--text); background: var(--hover-strong); } }
  .band-x:active { background: var(--hover-strong); }
  .gi { font-family: var(--icons); font-style: normal; font-feature-settings: "liga" 0; font-variation-settings: "opsz" 16, "wght" 533;
    font-size: 16px; line-height: 1; width: 16px; height: 16px; display: inline-flex; align-items: center; justify-content: center; }
</style>
