<script>
  // 从旧的 Vertex 配置导入：四样来源各一行，写明能不能导入；再点一次是就地更新。没有模型中心媒体服务的旧服务器才有
  import { t } from '../../../../lib/i18n.js';
  import { IMPORT_ITEMS, importStatusText, importVertex, importedProviders, lastImportAt, sp, trErr } from '../../../../modules/studio/settings.svelte.js';
  import { ActionRow, Row } from '../../../ui.js';
  import { openServices } from '../open.js';
  import { whenText } from '../../../state/serverView.js';
  const can = $derived(sp.vertexImport?.available || {}), any = $derived(IMPORT_ITEMS.some((x) => can[x.id])), done = $derived(importedProviders().length > 0);
  const of = (id) => sp.importResult?.items?.find((x) => x.id === id) || null;
  const at = $derived(whenText(lastImportAt()));
</script>

{#each IMPORT_ITEMS as x (x.id)}
  {@const r = of(x.id)}{@const tap = x.id === 'google' && (!r || r.status === 'missing')}
  <!-- Google 云凭据点进去就地配、就地换 -->
  <Row label={x.name()} sub={r && !r.ok && r.reason ? trErr(r.reason) : ''} value={r ? importStatusText(r.status) : can[x.id] ? t('可导入') : t('未配置')} tone={r ? (r.ok ? 'ok' : r.status === 'error' ? 'err' : '') : ''}
    chev={tap ? 'go' : ''} onclick={tap ? () => openServices({ view: 'google' }) : null} />
{/each}
<ActionRow id="studio.fromVertex" label={t('上次导入')} value={done && at ? at : t('从未')} state={sp.importResult?.error ? 'broken' : ''} error={sp.importResult?.error || ''} onretry={() => importVertex()}
  acts={[{ text: done ? t('重新导入') : t('导入'), busy: sp.importing, busyText: t('正在导入…'), off: !any, onclick: () => importVertex() }]} />
