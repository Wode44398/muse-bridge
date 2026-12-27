<script>
  // 账号明细的一行：名字与套餐、几条用量、状态。三档排法都在这里：宽版一项一列；右栏窄于 700 时套餐让出来、状态写到名字下面；手机上、右栏摆不下几列时，一条用量占一行（nar）。
  // head 是表头（手机上没有）；动作放 detail，点开排在行下
  import { fadeOverflow } from '../lib/fadeOverflow.js';
  import MeterCell from './MeterCell.svelte';
  import Name from './Name.svelte';
  import TableRow from './TableRow.svelte';
  import { useLook, usePage } from './context.svelte.js';
  import { textWidth } from './measure.js';
  /** uses：[{ id, label, p（用了几成，null 没有数）, note（什么时候重置）, hot }]；rest：p 是还剩几成；on 图上正在量哪一项；tone：warn、err */
  let { name = '', plan = '', uses = [], on = '', status = '', tone = '', head = false, flat = false, rest = false, ...row } = $props();
  const NAR = 'minmax(0,1fr) auto';
  const lk = useLook(), pg = usePage(), n = $derived(uses.length), nar = $derived(lk.phone || pg.tight || (pg.slim && n > 3 && pg.W < 640)), bad = $derived(!head && uses.every((u) => u.p === null || u.p === undefined));
  // 名字长的（几组额度各有几个窗口）给它让出地方，尺寸线收短
  const wide = $derived(Math.min(112, Math.ceil(Math.max(0, ...uses.map((u) => textWidth(u.label, 12))))));
  // 三条以上时每列收窄：正文只有 640 宽，照两条的宽度排，名字那一列就没有了
  const cols = $derived(n > 3 ? `minmax(128px,1fr) repeat(${n},minmax(76px,106px)) minmax(64px,92px)` : n > 2 ? `minmax(112px,1fr) repeat(${n},minmax(76px,112px)) minmax(64px,112px)` : `minmax(0,1fr) repeat(${n},128px) 152px`), slim = $derived(n > 2 ? `minmax(96px,1fr) repeat(${n},minmax(72px,112px))` : `minmax(0,1fr) repeat(${n},112px)`);
</script>
{#if head}{#if !nar}<TableRow head {flat} kind="lk-ur{n > 3 ? ' many' : ''}" {cols} {slim}><span>{name}</span>{#each uses as u (u.id)}<span>{u.label}</span>{/each}<span class="lk-wide">{status}</span></TableRow>{/if}
{:else}<TableRow two kind="lk-ur{n > 3 ? ' many' : ''}{bad ? ' bad' : ''}{nar ? ' nar' : ''}" {cols} slim={nar ? NAR : slim} narrow={NAR} {...row}>
  <span class="lk-un1"><Name {name} sub={plan} stack={!nar} />{#if status}<i class="lk-us2" use:fadeOverflow class:lk-warn={tone === 'warn'} class:lk-err={tone === 'err'}>{status}</i>{/if}</span>
  {#each uses as u (u.id)}<MeterCell p={u.p} label={u.label} note={u.note} hot={u.hot} {rest} on={on === u.id} name={nar && wide > 56 ? wide : 0} />{/each}
  <span class="lk-us" use:fadeOverflow class:lk-warn={tone === 'warn'} class:lk-err={tone === 'err'}>{status}</span></TableRow>{/if}
