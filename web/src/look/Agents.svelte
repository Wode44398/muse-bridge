<script>
  // 给不给用哪些分页：开着的是彩色加一道线，关着的灰掉。
  // least 至少留几个（缺省 1）；off 此刻给不了的几个，点不动；pend 正在保存的几个，那道线先画淡，落实了再变实
  import Mark, { NAMES } from './Mark.svelte';
  import { useLook } from './context.svelte.js';
  let { ids = Object.keys(NAMES), value = [], label = '', disabled = false, least = 1, off = [], pend = [], onchange } = $props();
  const lk = useLook();
  const flip = (a) => { const next = value.includes(a) ? value.filter((x) => x !== a) : ids.filter((x) => x === a || value.includes(x)); if (next.length >= least) onchange?.(next); };
</script>
<div class="lk-agt" role="group" aria-label={label} style:grid-template-columns="repeat({ids.length}, auto)">{#each ids as a (a)}<button type="button" aria-pressed={value.includes(a)} aria-busy={pend.includes(a) || null} class:on={value.includes(a)} class:pend={pend.includes(a)} disabled={disabled || off.includes(a)} onclick={() => flip(a)}><Mark id={a} s={lk.phone ? 24 : 25} alt={false} /><span>{NAMES[a] ?? a}</span></button>{/each}</div>
