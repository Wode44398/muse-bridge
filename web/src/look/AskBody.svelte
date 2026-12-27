<script>
  // 确认的内容：标题是动作加问号，正文写后果，按钮重复动词。几种做法列成单选，默认第一种（影响最小、能恢复的）；选到撤不回来的那项，按钮才变红
  import { t } from '../lib/i18n.js';
  import Btn from './Btn.svelte';
  import Options from './Options.svelte';
  /** ask：{ q, t, yes, red, opts: [{ t, d, yes, red }], fn(选了第几种) } */
  let { ask, onclose } = $props();
  let sel = $state(0);
  const pick = $derived(ask.opts?.[sel]);
  const go = () => { const i = sel, f = ask.fn; onclose?.(); f?.(i); };
</script>
<h3 class="lk-akt">{ask.q}</h3>{#if ask.t}<p class="lk-akp">{ask.t}</p>{/if}
{#if ask.opts}<Options options={ask.opts.map((o, i) => ({ value: i, label: o.t, desc: o.d }))} value={sel} label={ask.q} onchange={(i) => (sel = i)} />{/if}
<div class="lk-fa"><Btn kind="quiet" onclick={() => onclose?.()}>{t('取消')}</Btn><Btn kind={ask.red || pick?.red ? 'danger' : 'main'} onclick={go}>{pick?.yes ?? ask.yes}</Btn></div>
