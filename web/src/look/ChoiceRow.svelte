<script>
  // 选择行。手感按输入方式分：鼠标在行内长开，触屏交给 onpick 推入一页（页里放 PickList）；没给 onpick 的，触屏也用行内下拉。
  // 三个以内的短选项直接摆成分段。as 可以指定：segment、menu、list（带说明的单选，排在标签下面）、cards（带图）
  import Cards from './Cards.svelte';
  import Menu from './Menu.svelte';
  import Options from './Options.svelte';
  import Row from './Row.svelte';
  import Seg from './Seg.svelte';
  import { useLook } from './context.svelte.js';
  import { fitsSegment, norm } from './options.js';
  let { options = [], value, as = '', text = undefined, state: st = '', disabled = false, onchange, onpick = null, ...row } = $props();
  const lk = useLook(), L = $derived(norm(options)), how = $derived(as || (fitsSegment(L) ? 'segment' : 'menu')), dead = $derived(disabled || !!row.stale), now = $derived(text ?? L.find((o) => o.value === value)?.label ?? '');
  let open = $state(false);
  const tap = () => { if (lk.touch && onpick) onpick(); else open = true; };
</script>
{#if how === 'segment'}<Row {...row} state={st}>{#snippet trail()}<Seg options={L} {value} state={st} label={row.label} disabled={dead} {onchange} />{/snippet}</Row>
{:else if how === 'list' || how === 'cards'}<Row {...row} state={st}>{#snippet below()}{#if !row.loading}<div class="lk-blw">{#if how === 'list'}<Options options={L} {value} label={row.label} disabled={dead} {onchange} />{:else}<Cards options={L} {value} state={st} label={row.label} disabled={dead} {onchange} />{/if}</div>{/if}{/snippet}</Row>
{:else}<Row {...row} state={st} value={now} chev="pick" menu={open} disabled={dead} onclick={tap} popup={lk.touch && onpick ? undefined : 'listbox'} expanded={lk.touch && onpick ? undefined : open} name="{row.label}，{now}">{#snippet trail()}{#if open}<Menu options={L} {value} label={row.label} {onchange} onclose={() => (open = false)} />{/if}{/snippet}</Row>{/if}
