<script>
  // 正文：照用官方、在官方上微调、全部重写。三档来回切，各自写过的都留着
  import { t } from '../../../lib/i18n.js';
  import { ActionRow, ChoiceRow, Row } from '../../ui.js';
  import Conflicts from './Conflicts.svelte';
  import Title from './Title.svelte';
  import { BODIES } from './labels.js';
  let { desk, k } = $props();
  // svelte-ignore state_referenced_locally （一页只对着一家产品，不会中途换）
  const { name, row, words: W } = desk.product;
  const s = $derived(desk.s), own = $derived(s.body !== 'official'), v = $derived(desk.view?.official?.version), b = $derived(desk.segs.find((x) => x.id === 'body')), n = $derived((desk.view?.segs ?? []).filter((x) => x.kind === 'body' && x.src === 'custom').length);
  const draft = $derived(desk.op('draft:' + s.body)), failed = $derived(draft.state === 'failed' ? draft : { state: '', error: '', onretry: null });
  const blank = $derived(s.body === 'rewrite' && !desk.text.trim());
  const sub = $derived(s.body === 'rewrite' ? W.rewrite() : s.body === 'tweak' ? W.tweak() : W.official());
</script>

<section class="lk-sec"><Title src={s.body === 'rewrite' ? 'custom' : 'official'} text={t('正文')} />
  <ChoiceRow id="{row}source" label={t('来源')} as="segment" options={BODIES()} value={desk.body} onchange={desk.setBody} {...desk.op('body')} />
  <Row id="{row}body" label={s.body === 'rewrite' ? t('自定义正文') : s.body === 'tweak' ? t('编辑正文') : v ? `${name} ${v}` : name} {sub} chev="go" flash={['body', 'edit'].includes(k.flash)} hov={['body', 'edit'].includes(k.hot)} onhover={(x) => (k.hot = x ? 'body' : null)} onclick={() => (own ? k.onedit() : k.onview('body'))} state={failed.state} error={failed.error} onretry={failed.onretry}>
    {#snippet trail()}<span class="lk-vl num">{own && desk.dirty ? t('有未保存的更改') : blank ? t('空白') : s.body === 'tweak' && n ? t('已改 {n} 处', { n }) : b?.all || ''}</span>{/snippet}</Row>
  {#each desk.others as kind (kind)}{@const op = desk.op('draft:' + kind)}
    <ActionRow label={kind === 'tweak' ? t('微调的正文') : t('重写的正文')} sub={t('有未保存的更改')} acts={[{ text: t('还原'), onclick: () => desk.forget(s.id, kind) }, { text: t('保存'), onclick: () => desk.save(s.id, kind) }]} {...op} />{/each}
  <Conflicts {desk} />
</section>
<style>.num { min-width: 4ch; text-align: right; }</style>
