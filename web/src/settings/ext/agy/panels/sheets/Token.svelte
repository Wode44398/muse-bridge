<script>
  // 更换某个账号的 Refresh Token：服务器先验证再存
  import { t } from '../../../../../lib/i18n.js';
  import { showToast } from '../../../../../lib/toast.svelte.js';
  import { updateAgyAccount } from '../../../../../lib/agy/pool.svelte.js';
  import { Btn, Field, Foot } from '../../../../ui.js';
  import { cx } from '../../../../context.svelte.js';
  import { settled } from '../../pool.svelte.js';
  let { arg, onclose } = $props();
  let token = $state(''), busy = $state(false), why = $state('');
  async function save(e) {
    e.preventDefault();
    if (busy || !token.trim()) return;
    busy = true; why = '';
    const r = await updateAgyAccount(arg, { refreshToken: token });
    busy = false;
    if (!r.ok) { why = r.error || t('保存失败'); return; }
    settled(null); showToast(t('授权已更新')); onclose?.();
  }
</script>
<form onsubmit={save}>
  <Field label={t('令牌')} type="password" bind:value={token} placeholder="1//…" focus={!cx.touch} oninput={() => (why = '')} />
  <Foot {why}><Btn kind="quiet" onclick={() => onclose?.()}>{t('取消')}</Btn><Btn type="submit" kind="main" {busy} busyText={t('正在验证…')} disabled={!token.trim()}>{t('保存')}</Btn></Foot>
</form>
