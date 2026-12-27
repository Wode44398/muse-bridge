<script>
  // 根元素。令牌与样式只在它里面生效；宽窄、触屏由它量，里面的控件从上下文取，不用一层层传。
  // 明暗跟着 <html data-theme> 走；dark 给了真假就钉死。窄于 700 是手机版式；触屏另外判断，只影响一件事：选择是推入一页还是行内下拉。
  import './look.css';
  import { untrack } from 'svelte';
  import AskBody from './AskBody.svelte';
  import Pop from './Pop.svelte';
  import { LookState, provideLook } from './context.svelte.js';
  /** layer(close)：下拉、弹层、确认打开时登记系统返回，回一个注销函数（主应用给 pushBackLayer）。Esc 不归它管，由最上面那一层自己关（layers.js） */
  let { phone = undefined, touch = undefined, dark = undefined, layer = null, width = $bindable(0), tall = $bindable(0), class: cls = '', children, ...rest } = $props();
  const lk = provideLook(new LookState()), COARSE = '(pointer: coarse)', has = typeof matchMedia === 'function';
  let coarse = $state(has && matchMedia(COARSE).matches);
  $effect(() => { if (!has) return; const q = matchMedia(COARSE), f = () => (coarse = q.matches); q.addEventListener('change', f); return () => q.removeEventListener('change', f); });
  const sync = () => { lk.phone = phone ?? (width || (typeof innerWidth === 'number' ? innerWidth : 1000)) < 700; lk.touch = touch ?? coarse; lk.layer = layer; };
  untrack(sync);
  $effect.pre(sync);
</script>

<div class="look {cls}" class:phone={lk.phone} class:touch={lk.touch} class:dark={dark === true} class:light={dark === false} bind:clientWidth={width} bind:clientHeight={tall} {...rest}>
  {@render children?.()}
  <Pop what={lk.sheet} role={lk.sheet?.role ?? 'alertdialog'} label={lk.sheet?.ask.q ?? ''} onclose={() => lk.drop()}>{#snippet children(s)}<div class="lk-sheet">{#if s.body}{@render s.body()}{:else}<AskBody ask={s.ask} onclose={() => lk.drop()} />{/if}</div>{/snippet}</Pop>
</div>
