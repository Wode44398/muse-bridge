<script>
  // 附加工作目录的「添加」：桌面客户端连本机时用系统的选择框，其余从服务器上选。最多 16 个
  import { t } from '../../../../lib/i18n.js';
  import { hasNativePickDirectory, nativePickDirectory } from '../../../../lib/nativeDesktop.js';
  import { agyPrefs } from '../../../../lib/agy/settings.svelte.js';
  import ProjectPicker from '../../../../components/ProjectPicker.svelte';
  import { Row } from '../../../ui.js';
  import { unread } from '../../../core/unread.js';
  import { blocked, recheck, retry, viewCell, write } from '../../../write.svelte.js';
  const REF = 'agy.additionalDirectories', MOST = 16;
  let open = $state(false);
  // 前一次还没有结果时在它上面接着加，不然后一次会把它盖掉
  const c = $derived(viewCell(REF)), list = $derived(/** @type {string[]} */ (['saving', 'waiting'].includes(c?.state || '') ? c?.next : c?.value) || []), full = $derived(list.length >= MOST);
  function add(dir) {
    open = false;
    const d = String(dir || '').trim();
    if (d && !list.some((x) => x.toLowerCase() === d.toLowerCase())) write(REF, [...list, d]);
  }
  // 页在自己的层叠上下文里，选择器得挂到外面，不然宽屏会被左栏盖住
  const outside = (node) => { document.body.appendChild(node); return { destroy: () => node.remove() }; };
  async function pick() { if (hasNativePickDirectory()) add(await nativePickDirectory(agyPrefs.settings.defaultCwd || '')); else open = true; }
</script>

<Row id="agy.addDir" icon="plus" label={t('添加目录')} sub={full ? t('最多添加 {n} 个', { n: MOST }) : ''} disabled={full || !!blocked(REF)} stale={blocked(REF) === 'stale'} loading={unread(c) === 'loading'} onclick={pick}
  state={c?.state === 'failed' ? 'rejected' : c?.state === 'ok' ? '' : c?.state} error={c?.error} onretry={() => retry(REF)} onrecheck={() => recheck(REF)} />
{#if open}<div use:outside><ProjectPicker title={t('添加附加工作目录')} preferPath={agyPrefs.settings.defaultCwd || ''} onPick={add} onClose={() => (open = false)} /></div>{/if}
