<script>
  // 保存条：有没保存的更改时从底边升起。落下途中文字停在离开前的样子，不会露出「0 项」。放在 <Float at="save"> 里
  import { untrack } from 'svelte';
  import { t, tc } from '../lib/i18n.js';
  import Act from './Act.svelte';
  import Btn from './Btn.svelte';
  import { useLook } from './context.svelte.js';
  import { PULL, Spring } from './motion.svelte.js';
  /** n 几项没保存；state：''、saving、waiting（很久没有结果，这时不能再发）、failed；yes 按钮上的字（会重启的写「保存并重启实例」） */
  let { n = 0, state: st = '', error = '', yes = '', onsave, onrevert } = $props();
  const lk = useLook(), on = $derived(n > 0 || !!st), o = new Spring(untrack(() => (on ? 1 : 0)), PULL), word = () => ({ n, st, yes: yes || t('保存'), error });
  let was = $state.raw(untrack(word));
  const going = $derived(['saving', 'waiting'].includes(on ? st : was.st));   // 办完落下去的途中，按钮上的字也停在离开前的样子
  $effect(() => { const v = on, w = word(); untrack(() => { if (v) was = { ...w, n: w.n || was.n }; if (o.to !== (v ? 1 : 0)) o.set(v ? 1 : 0); }); });
</script>
<div class="lk-sbar" role="region" aria-label={t('未保存的更改')} style:transform="translateY({((1 - o.v) * (lk.phone ? 110 : 92)).toFixed(2)}px)" style:visibility={o.v < .01 ? 'hidden' : 'visible'} inert={!on}><span class:err={was.st === 'failed'} role="status">{was.st === 'failed' ? was.error || t('保存失败，更改仍保留') : was.st === 'waiting' ? t('仍在处理…') : t('{n} 项未保存的更改', { n: was.n })}</span>
  <Act disabled={going} onclick={onrevert}>{tc('更改', '还原')}</Act><Btn kind="main" busy={going} busyText={t('正在保存…')} onclick={onsave}>{was.st === 'failed' ? t('重试') : was.yes}</Btn></div>
