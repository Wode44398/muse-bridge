<script>
  // 一行的外框：标签在左，值与控件在右，上边一道细线。点击区是整行；写操作的结果写在标签下面，占行内原有的高度，不推动别的行。
  // 各种行（开关、选择、数值、输入、动作）都是在它上面摆控件；跳转、状态、接管、列表项直接用它。
  import { untrack } from 'svelte';
  import { fadeOverflow } from '../lib/fadeOverflow.js';
  import { t } from '../lib/i18n.js';
  import Act from './Act.svelte';
  import Ask from './Ask.svelte';
  import Ic from './Ic.svelte';
  import Key from './Key.svelte';
  import Mark from './Mark.svelte';
  import { useLook } from './context.svelte.js';
  import { hover } from './gesture.js';
  import { SPRING, Spring, clamp } from './motion.svelte.js';
  import { outcome } from './states.js';
  /**
   * id 行的名字（data-row，直达用）；sub 第二行；path + onpath 搜索结果里它在哪一页；tag 名字旁的「此设备」；find 要加粗的搜索词
   * 行首：icon 图标、mark 品牌标（单色，说明是谁的）、lead 自己摆；who 右边一段次要的字（谁在用，手机上不出），后面跟 value
   * value + tone（ok 绿勾、warn / err 龙门石）；trail 右边自己摆；chev：go 右箭头、pick 上下箭头、open 折起的（配 expanded）
   * onclick 整行可点；hov + onhover(真假) 和图上的东西一起亮；role / checked / popup / expanded 是读屏用的；state + error 写操作的结果；onretry / onrecheck；onreset 与默认值不同时给
   * disabled 整行可点但此刻点不动（读屏仍念得出值）；live 拖滑块时别的都退开、只留这一行（data-live，由外壳画）；onsave 断线时留着的字，连上以后由人自己存；askBody 确认的内容自己画
   * dep 依附上一行（主项开着才有的）：标签和分隔线往里缩一格，右边不动
   * stale 只有旧数据；loading 还没读到；off 离线；lock 由谁管理；danger 危险操作；ask 在这一行下面展开的确认；below 行下面再放一块；input 标签对应哪个输入框
   */
  let {
    id = '', label = '', sub = '', path = '', onpath = null, tag = '', find = '', icon = '', mark = '', lead = null, who = '', value = '', tone = '', trail = null, chev = '', expanded = undefined,
    onclick = null, hov = false, onhover = null, role = null, checked = undefined, popup = undefined, name = '', state: st = '', error = '', onretry = null, onrecheck = null, onreset = null,
    dep = false, stale = false, loading = false, off = false, lock = '', danger = false, flash = false, menu = false, kind = '', ask = null, onask = null, below = null, tallText = false, input = '', disabled = false, live = false, onsave = null, askBody = null, ...unknown
  } = $props();
  // 名字写错的属性不会报错，那一行只是照常显示：开发时说一声
  if (import.meta.env?.DEV) $effect(() => { const L = Object.keys(unknown); if (L.length) console.warn(`[look] Row「${label}」不认识的属性：${L.join('、')}`); });
  const lk = useLook(), uid = $props.id(), out = $derived(outcome(st, error)), under = $derived(lock || sub), two = $derived(!!(under || path)), at = $derived(find ? label.toLowerCase().indexOf(find.toLowerCase()) : -1);
  // 标签上移与状态字淡入用同一根弹簧；退掉时字留到淡完
  const up = new Spring(untrack(() => (out && !out.delay ? 1 : 0)), SPRING.crisp);
  let word = $state.raw(untrack(() => out));
  $effect(() => { const o = out; untrack(() => { const to = o ? 1 : 0; if (o) word = o; if (up.to !== to) up.set(to, { delay: to && up.v < .01 ? o.delay : 0 }); else if (o && !o.delay && up.wait > 0) up.set(1); }); });
  // 出错的原因手机上写不下时折行（没有悬停提示可看），这一行跟着长高多出来的那几行，和字同一根弹簧
  let msH = $state(0), ud = $state(), more = $state(0);
  $effect(() => { const h = msH, one = two ? ud?.offsetHeight || 18 : lk.phone ? 17 : 15; if (h) more = Math.max(0, h - one); });
  const grow = $derived(word && more ? more * clamp(up.v) : 0);
  const click = $derived(!!onclick && !loading && !disabled), shown = $derived(!!out && up.v > .01), signed = $derived(!!tone && !stale && !chev && !trail), arrow = $derived(chev === 'pick' ? (lk.touch ? 'chev' : 'pick') : chev ? 'chev' : '');
  // 还在加载的行画不到 disabled，一直没有人读它。Svelte 5.56 里传进来的若是算出来的值，这一行没加载完就卸载时会漏在内存里（见 settings/shell/keep.svelte.js）
  $effect(() => { void disabled; });
</script>

<div class="lk-it {kind}" class:dep class:two class:hov class:old={stale} class:offl={off} class:click class:menu class:flash class:danger class:lock={!!lock} data-row={id || null} data-live={live || null} style:--lk-more={grow > .01 ? grow.toFixed(2) + 'px' : null} use:hover={onhover}>
  {#if onclick && !loading}<button type="button" class="lk-hb" {disabled} {role} aria-checked={role === 'switch' || role === 'checkbox' ? !!checked : undefined} aria-haspopup={popup} aria-expanded={expanded} aria-label={name || label} aria-describedby={out ? uid : null} {onclick}></button>{/if}
  {#if lead}<span class="lk-ld">{@render lead()}</span>{:else if mark}<span class="lk-ld ink"><Mark id={mark} s={18} mono alt={false} /></span>{:else if icon}<span class="lk-ld"><Ic n={icon} s={lk.phone ? 22 : 20} /></span>{/if}
  <span class="lk-lb">
    <svelte:element this={input ? 'label' : 'span'} for={input || null} class="lk-lt" class:wrap={tallText} use:fadeOverflow={!tallText} style:transform={two || up.v < .002 ? null : `translateY(${(-9 * up.v).toFixed(2)}px)`}>{#if at >= 0}{label.slice(0, at)}<b>{label.slice(at, at + find.length)}</b>{label.slice(at + find.length)}{:else if !label && loading}<span class="lk-ghost"></span>{:else}{label}{/if}{#if tag}<em>{tag}</em>{/if}</svelte:element>
    <span class="lk-ud" bind:this={ud}>{#if path}<button type="button" class="lk-sb lk-pth" onclick={onpath} style:opacity={1 - clamp(up.v)}><span use:fadeOverflow>{path}</span></button>{:else if under}<span class="lk-sb" style:opacity={1 - clamp(up.v)}>{under}</span>{/if}
    {#if word && (out || up.v > .01)}<span class="lk-ms" class:show={shown} class:warn={word.tone === 'warn'} class:err={word.tone === 'err'} style:opacity={clamp(up.v)} title={word.text} bind:clientHeight={msH}>
      <span id={uid} role={word.tone === 'err' ? 'alert' : 'status'} use:fadeOverflow>{word.text}</span>{#if word.act === 'retry' && onretry}<Act onclick={onretry} disabled={!shown}>{word.actText}</Act>{:else if word.act === 'recheck' && onrecheck}<Act onclick={onrecheck} disabled={!shown}>{word.actText}</Act>{:else if word.act === 'save' && onsave}<Act onclick={onsave} disabled={!shown}>{word.actText}</Act>{/if}</span>{/if}</span>
  </span>
  {#if onreset && !lk.touch && !stale && !loading && !out?.hollow}<span class="lk-rst"><Act onclick={onreset}>{t('恢复默认')}</Act></span>{/if}
  {#if loading}{#if label}<span class="lk-ghost" role="status" aria-label={t('正在加载…')}></span>{/if}
  {:else}
    {#if who}<span class="lk-wh">{who}</span>{/if}
    {#if value !== '' && value !== null && value !== undefined}<span class="lk-vl" class:pend={out?.hollow} class:warn={tone === 'warn' && !signed} class:err={tone === 'err' && !signed}>{value}</span>{/if}
    {@render trail?.()}
    {#if arrow && !(stale && chev === 'pick')}<span class="lk-trl" class:lk-cv={chev === 'open'} class:up={chev === 'open' && expanded}><Ic n={arrow} s={15} /></span>
    {:else if signed}<span class="lk-trl">{#if tone === 'ok'}<span class="lk-ok"><Ic n="check" s={15} w={1.8} /></span>{:else}<Key k={tone} />{/if}</span>{/if}
  {/if}
</div>
{@render below?.()}
{#if onask}<Ask {ask} onclose={onask} children={askBody} />{/if}
