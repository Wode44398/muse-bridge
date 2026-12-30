<script>
  // 说明的逐段开关：Bridge 的按类收成几组；程序自带的附加说明（group 为 official，不是每家都有）单独一节，段数少，直接摊开。
  // 开关只管模型读不读得到，不改权限
  import { tick } from 'svelte';
  import { t } from '../../../lib/i18n.js';
  import { Act, Fold, Row, Switch } from '../../ui.js';
  import Title from './Title.svelte';
  import { groupName, noteWhy } from './labels.js';
  import { noteOn, noteUsable } from './segs.js';
  let { desk, k } = $props();
  // svelte-ignore state_referenced_locally （一页只对着一家产品，不会中途换）
  const { groups, row: pre, noteName, noteLoss, words } = desk.product;
  const s = $derived(desk.s), dir = $derived(desk.dir), tok = $derived(Object.fromEntries(desk.segs.filter((x) => x.part === 'notes' || x.part === 'given').map((x) => [x.id, x])));
  const usable = (x) => noteUsable(x.id, s, dir), lit = (x) => noteOn(x.id, s, dir);
  const given = $derived(dir.list.filter((x) => x.group === 'official')), notes = $derived(dir.list.filter((x) => x.group !== 'official'));
  const G = $derived(groups.map((id) => { const list = notes.filter((x) => x.group === id), on = list.filter(lit); return { id, list, n: on.length, tok: on.reduce((n, x) => n + (tok[x.id]?.tok ?? 0), 0) }; }));
  const op = $derived(desk.op('off'));
  function flip(id, v) {
    desk.put({ off: (L) => (v ? L.filter((x) => x !== id) : [...new Set([...L, id])]) });
    if (v && k.side) tick().then(() => k.onview(id));
  }
  // 此刻用不上的那几段不动：换回全部工具时还是原来的样子
  const all = (list, v) => { const U = list.filter(usable).map((x) => x.id); desk.put({ off: (L) => (v ? L.filter((x) => !U.includes(x)) : [...new Set([...L, ...U])]) }); };
</script>

{#snippet sweep(list)}{@const some = list.some(lit)}<Act onclick={() => all(list, !some)} disabled={!list.some(usable)}>{some ? t('全部关闭') : t('全部开启')}</Act>{/snippet}
{#snippet row(n, dep)}{@const v = lit(n)}{@const no = usable(n) ? '' : noteWhy(n, s)}{@const x = tok[n.id]}
      <Row id="n:{n.id}" {dep} label={noteName(n.id)} sub={no || (x?.varies ? (x.text ? t('随项目而定') : t('内容随项目而定，未计入')) : '') || noteLoss(n.id) || (x?.phoneOnly ? t('仅从手机发起时附带') : '')} disabled={!!no} role="switch" checked={v} flash={k.flash === 'n:' + n.id} hov={k.hot === n.id} onhover={(h) => (k.hot = h ? n.id : null)} onclick={() => flip(n.id, !v)}>
        {#snippet trail()}{#if x?.text}<Act aria-label={t('查看「{name}」的内容，约 {n} token', { name: noteName(n.id), n: x.tok })} onclick={(e) => { e?.stopPropagation?.(); k.onview(n.id); }}>{x.tok}</Act>{/if}<Switch on={v} />{/snippet}
      </Row>{/snippet}

{#if given.length}<section class="lk-sec"><Title src="official" text={t('附加说明')}>{@render sweep(given)}</Title>
  {#each given as n (n.id)}{@render row(n, false)}{/each}
</section>{/if}

<section class="lk-sec"><Title src="bridge" text={t('Bridge 说明')}>{@render sweep(notes)}</Title>
  <p class="lk-hint">{words.hint()}</p>
  {#if op.state === 'failed'}<Row label={t('Bridge 说明')} {...op} />{/if}
  <div class:still={k.still}>{#each G as g (g.id)}
    <Row id="{pre}g-{g.id}" label={groupName(g.id)} who="{g.n} / {g.list.length}" value={String(g.tok)} chev="open" expanded={!!k.open[g.id]} hov={k.hot === 'g:' + g.id} onhover={(v) => (k.hot = v ? 'g:' + g.id : null)} onclick={() => (k.open[g.id] = !k.open[g.id])} />
    <Fold open={!!k.open[g.id]}>{#each g.list as n (n.id)}{@render row(n, true)}{/each}</Fold>
  {/each}</div>
</section>
<style>.still :global(.lk-fold) { transition: none; }</style>
