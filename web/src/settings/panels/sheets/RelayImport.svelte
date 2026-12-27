<script>
  // 把旧中继的 devices.json 并进来：填它在服务器上的完整路径
  import { t } from '../../../lib/i18n.js';
  import { api } from '../../../lib/api.js';
  import { showToast } from '../../../lib/toast.svelte.js';
  import { Btn, Field, Foot } from '../../ui.js';
  import { cx } from '../../context.svelte.js';
  import { reasonOf } from '../../state/reason.js';
  import { devices } from '../../state/server.svelte.js';
  let { onclose } = $props();
  let path = $state(''), busy = $state(false), why = $state('');
  async function run(e) {
    e.preventDefault();
    if (busy || !path.trim()) return;
    busy = true; why = '';
    try {
      const r = await api.post('/api/devices/import-relay', { path: path.trim() });
      showToast(t('已并入 {a} 台，跳过 {b} 台（已存在或缺少令牌哈希）', { a: r.added, b: r.skipped }));
      devices.read(true); onclose?.();
    } catch (x) { why = reasonOf(x, t('导入失败')); }
    busy = false;
  }
</script>

<form onsubmit={run}>
  <Field label={t('文件路径')} bind:value={path} placeholder={t('服务器上 devices.json 的完整路径')} bad={why} focus={!cx.touch} oninput={() => (why = '')} />
  <p class="lk-hint how">{t('令牌保持有效，设备无需重新配对。')}</p>
  <Foot {why}><Btn kind="quiet" onclick={onclose}>{t('取消')}</Btn><Btn type="submit" kind="main" {busy} busyText={t('正在导入…')} disabled={!path.trim()}>{t('导入')}</Btn></Foot>
</form>

<style>
  .how { border-top: 1px solid var(--lk-line); padding: 12px 0 0; }
</style>
