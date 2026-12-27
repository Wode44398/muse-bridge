<script>
  // 页头：页名、下面一行状态。换页以后外壳把焦点放在页名上，读屏报得出新页。手机上页名一往上走就淡掉，交给左上角长开的返回钮（Back）
  import { fadeOverflow } from '../lib/fadeOverflow.js';
  import { t } from '../lib/i18n.js';
  import Ic from './Ic.svelte';
  import Key from './Key.svelte';
  import Mark from './Mark.svelte';
  import { useLook } from './context.svelte.js';
  /** subs：字符串，或 { text, tone: warn|err, key: 带龙门石, onclick }；onback 只给宽版里不在左栏的子页；trail 放在页名后面（总开关） */
  let { title = '', subs = [], mark = '', onback = null, back = '', trail = null, under = undefined, children } = $props();
  const lk = useLook(), L = $derived(subs.filter(Boolean).map((s) => (typeof s === 'string' ? { text: s } : s)));
</script>
<header class="lk-hd" class:under={under ?? lk.phone}>
  {#if onback && !lk.phone}<button type="button" class="lk-fbtn" aria-label={back ? t('返回{page}', { page: back }) : t('返回')} onclick={onback}><Ic n="back" s={20} w={1.8} /></button>{/if}
  <div class="lk-ttl"><h1 class="lk-h1" tabindex="-1">{#if mark}<Mark id={mark} s={30} alt={false} />{/if}<span use:fadeOverflow>{title}</span>{@render trail?.()}</h1>
    {#if L.length}<p>{#each L as s, i (i)}{#if s.onclick}<button type="button" class="lk-hnt" onclick={s.onclick}>{#if s.key}<Key k={s.tone || 'warn'} />{/if}{s.text}</button>{:else}<span class:warn={s.tone === 'warn'} class:err={s.tone === 'err'}>{#if s.key}<Key k={s.tone || 'warn'} />{/if}{s.text}</span>{/if}{/each}</p>{/if}{@render children?.()}</div>
</header>
