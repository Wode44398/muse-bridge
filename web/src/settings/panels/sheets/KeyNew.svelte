<script>
  // 生成一把密钥：只要名字。明文回来以后在页里显示，不在弹层里：点一下背后就没了
  import { t } from '../../../lib/i18n.js';
  import { ui } from '../../../lib/state.svelte.js';
  import { Btn, Field, Foot } from '../../ui.js';
  import { cx } from '../../context.svelte.js';
  import { createKey } from '../../state/access.svelte.js';
  import { reasonOf } from '../../state/reason.js';
  let { onclose } = $props();
  let label = $state(''), busy = $state(false), why = $state('');
  async function create(e) {
    e.preventDefault();
    if (busy || !label.trim()) return;
    busy = true; why = '';
    try { await createKey(label.trim()); onclose?.(); } catch (err) { why = reasonOf(err, t('生成失败')); }
    busy = false;
  }
</script>

<form onsubmit={create}>
  <Field label={t('名称')} bind:value={label} placeholder={t('例如：家里的 Codex')} bad={why} focus={!cx.touch} disabled={busy} oninput={() => (why = '')} />
  <Foot {why}><Btn kind="quiet" onclick={onclose}>{t('取消')}</Btn><Btn type="submit" kind="main" {busy} busyText={t('正在生成…')} disabled={!label.trim() || ui.offline}>{t('生成')}</Btn></Foot>
</form>
