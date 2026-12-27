<script>
  // 从 GitHub 安装，或登记服务器上的一个目录
  import { t } from '../../../lib/i18n.js';
  import { Btn, Field, Foot } from '../../ui.js';
  import { cx } from '../../context.svelte.js';
  import { installFrom } from '../../state/plugins.svelte.js';
  let { arg = 'github', onclose } = $props();
  const git = $derived(arg === 'github');
  let value = $state(''), busy = $state(false), why = $state('');
  async function save(e) {
    e.preventDefault();
    if (busy || !value.trim()) return;
    busy = true; why = '';
    try { await installFrom(git ? { github: value.trim() } : { path: value.trim() }); onclose?.(); }
    catch (err) { why = err?.message || t('安装失败'); }
    finally { busy = false; }
  }
</script>

<form onsubmit={save}>
  <Field label={git ? t('仓库') : t('目录')} bind:value focus={!cx.touch} placeholder={git ? 'owner/repo' : t('例如：D:\\dev\\my-plugin')} oninput={() => (why = '')} />
  <p class="lk-hint how">{git ? t('可写 owner/repo、owner/repo@版本或仓库网址。插件与 Bridge 在同一进程中运行、权限相同，请仅安装可信的插件。') : t('服务器上插件目录的绝对路径，其中需包含 bridge-plugin.json。')}</p>
  <Foot {why}><Btn kind="quiet" onclick={() => onclose?.()}>{t('取消')}</Btn><Btn type="submit" kind="main" {busy} busyText={git ? t('正在安装…') : t('正在登记…')} disabled={!value.trim()}>{git ? t('安装') : t('登记')}</Btn></Foot>
</form>

<style>
  .how { padding: 12px 0 4px !important; border-top: 1px solid var(--lk-line); }
</style>
