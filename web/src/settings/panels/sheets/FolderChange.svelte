<script>
  // 更换默认文件夹：写服务器上的完整路径，或从服务器上选一个填进来，点了保存才写。
  import { untrack } from 'svelte';
  import { t } from '../../../lib/i18n.js';
  import { Act, Btn, Field, Foot } from '../../ui.js';
  import { cx } from '../../context.svelte.js';
  import { pickServerFolder } from '../../state/pick-folder.js';
  import { blocked, viewCell, write } from '../../write.svelte.js';
  let { onclose } = $props();
  const REF = 'files.folder', now = $derived(String(viewCell(REF)?.value || ''));
  let path = $state(untrack(() => now)), busy = $state(false), why = $state('');
  async function browse() { const p = await pickServerFolder({ title: t('选择默认文件夹'), from: path.trim() || now }); if (p) { path = p; why = ''; } }
  async function save(e) {
    e.preventDefault();
    if (busy) return;
    busy = true; why = '';
    const ok = await write(REF, path.trim(), undefined, { restart: true }), c = viewCell(REF);
    busy = false;
    if (ok) onclose?.(); else why = c?.state === 'unverified' ? t('无法确认更改是否生效，请重新读取后核对') : c?.error || t('保存失败');
  }
</script>

{#snippet pick()}<Act disabled={busy} onclick={browse}>{t('浏览…')}</Act>{/snippet}
<form onsubmit={save}>
  <Field label={t('路径')} bind:value={path} bad={why} focus={!cx.touch} disabled={busy} oninput={() => (why = '')} trail={pick} />
  <p class="lk-hint how">{t('重启服务器后生效')}</p>
  <Foot {why}><Btn kind="quiet" onclick={onclose}>{t('取消')}</Btn><Btn type="submit" kind="main" {busy} busyText={t('正在保存…')} disabled={!path.trim() || path.trim() === now || !!blocked(REF)}>{t('保存')}</Btn></Foot>
</form>

<style>
  .how { border-top: 1px solid var(--lk-line); padding: 12px 0 0; }
</style>
