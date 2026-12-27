<script>
  // i18n-ignore-file（开发专用，不翻译）
  // 样例面板：一个普通文本框，自己不接 Esc；草稿跟着组件走，登记在所在的那一页名下
  import { useShell } from '../shell/ctx.js';
  const { nav, page } = useShell();
  let saved = $state(''), text = $state('');
  $effect(() => page.hold({ dirty: () => text !== saved, save: () => { saved = text; return true; }, discard: () => { text = saved; } }));
</script>

<div style="padding: 12px 16px; display: grid; gap: 8px"><textarea rows="3" aria-label="草稿" bind:value={text}></textarea>
  <button type="button" onclick={() => nav.push({ page: 'dev/sub' })}>往里走一层</button><span data-page={page.loc.page}>{saved ? '已存：' + saved : '没有存过'}</span></div>
