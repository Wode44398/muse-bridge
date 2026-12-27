<script>
  // 不在行里的选择：表单、弹层、工具条里的一格，样子是值加上下箭头。鼠标从值的位置原地长开（Menu），手机从底部升起一列（PickList），选好就收。
  // 行里的用 ChoiceRow。start：这一格靠左排，菜单朝右长；search：选项多时手机上先给一个搜索框
  import { fadeOverflow } from '../lib/fadeOverflow.js';
  import { t } from '../lib/i18n.js';
  import Ic from './Ic.svelte';
  import Menu from './Menu.svelte';
  import PickList from './PickList.svelte';
  import Search from './Search.svelte';
  import { useLook } from './context.svelte.js';
  import { norm } from './options.js';
  import { outcome } from './states.js';
  let { options = [], value, label = '', text = undefined, state: st = '', disabled = false, start = false, onchange } = $props();
  const lk = useLook(), L = $derived(norm(options)), now = $derived(text ?? L.find((o) => o.value === value)?.label ?? ''), many = $derived(L.length > 12);
  let open = $state(false), q = $state(''), mine = $state.raw(null);
  const list = $derived(q.trim() ? L.filter((o) => `${o.label} ${o.desc ?? ''}`.toLowerCase().includes(q.trim().toLowerCase())) : L);
  function tap() {
    if (!lk.phone) { open = true; return; }
    q = ''; mine = { ask: { q: label }, role: 'dialog', body, close: () => (mine = null) }; lk.raise(mine);
  }
  // 选好就收：对勾一边滑到新选的那一行，一边跟着降下去
  function choose(v) { if (v !== value) onchange?.(v); if (mine && lk.sheet === mine) lk.drop(); }
  // 这一格没了（条件变了、整页走了），升起来的那一列跟着收
  $effect(() => () => { if (mine && lk.sheet === mine) lk.drop(); });
</script>

{#snippet body()}<h3 class="lk-akt">{label}</h3>{#if many}<div class="lk-pks"><Search side bind:value={q} label={t('搜索')} /></div>{/if}<PickList options={list} {value} {label} always onchange={choose} />{/snippet}
<span class="lk-pk" class:start class:open><button type="button" class="lk-pkb" aria-haspopup={lk.phone ? 'dialog' : 'listbox'} aria-expanded={open || !!mine} aria-label="{label}，{now}" {disabled} onclick={tap}><span class:pend={outcome(st)?.hollow} use:fadeOverflow>{now}</span><Ic n="pick" s={15} /></button>{#if open}<Menu options={L} {value} {label} {onchange} onclose={() => (open = false)} />{/if}</span>
