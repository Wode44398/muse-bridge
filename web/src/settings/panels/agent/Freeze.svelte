<script>
  // 冻结一个账号：先选多久再确认，冻着时可以改时长、立即解冻。时长里最短的排第一，默认选它。有账号池的几家共用：
  // 键是「<适配层>.freeze」，值 { frozen, at, until }，写 { frozen, forMs }（0 = 直到手动解冻）
  import { t } from '../../../lib/i18n.js';
  import { FREEZE_CHOICES, chosenChoice, previewThaw, thawText } from '../../../lib/poolFreeze.svelte.js';
  import { ActionRow, Ask } from '../../ui.js';
  import { unread } from '../../core/unread.js';
  import { blocked, recheck, retry, viewCell, write } from '../../write.svelte.js';
  let { pool, arg } = $props();
  const ref = $derived(`${pool}.freeze`), at = $derived({ arg }), c = $derived(viewCell(ref, at));
  const v = $derived(/** @type {any} */ (c?.value) || { frozen: false }), busy = $derived(c?.state === 'saving' || c?.state === 'waiting');
  const name = $derived(String(viewCell(`${pool}.name`, at)?.value || ''));
  let ask = $state.raw(null);
  const set = (next) => write(ref, next, at);
  function choose() {
    // 正冻着时，当初选的那一档不再列：再选一次只会让人以为没改成
    const now = v.frozen ? chosenChoice({ frozen: true, frozenAt: v.at, frozenUntil: v.until }) : null, list = FREEZE_CHOICES().filter((x) => x.ms !== now);
    ask = { q: v.frozen ? t('更改冻结时长？') : t('冻结「{name}」？', { name }), t: v.frozen ? '' : t('冻结期间，此账号不接收新请求。'),
      opts: list.map((x) => ({ t: x.label, d: x.ms ? previewThaw(x.ms) : '', yes: v.frozen ? t('更改') : t('冻结') })), fn: (i) => set({ frozen: true, forMs: list[i].ms }) };
  }
  const acts = $derived(v.frozen ? [{ id: 'more', text: t('更改时长'), off: busy, onclick: choose }, { id: 'thaw', text: t('立即解冻'), off: busy, onclick: () => set({ frozen: false }) }]
    : [{ id: 'freeze', text: t('冻结'), off: busy, onclick: choose }]);
</script>

<ActionRow id="{pool}.freeze" label={t('冻结此账号')} sub={v.frozen ? thawText(v.until) : ''} {acts} disabled={!!blocked(ref, at)} loading={unread(c) === 'loading'}
  state={c?.state === 'failed' ? 'rejected' : c?.state === 'ok' ? '' : c?.state} error={c?.error} onretry={() => retry(ref, at)} onrecheck={() => recheck(ref, at)} />
<Ask {ask} onclose={() => (ask = null)} />
