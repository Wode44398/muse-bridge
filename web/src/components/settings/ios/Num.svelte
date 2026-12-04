<script>
  // 会变的数字（用量百分比、轮数）：值换了只滚变了的那一位——旧的往上走、新的从下面上来，两层叠在同一个格子里。
  // 每一位各是一个 {#key}：没变的位不重建、不动。页面刚挂上时不播（局部过渡只在 key 换的那一下才演）。
  import { DUR, bezier, reduced } from '../../../lib/motion.js';
  let { value = '' } = $props();
  const chars = $derived(String(value ?? '').split(''));
  const ease = bezier(0.2, 0, 0, 1);
  const roll = (_n, { dir }) => (reduced() ? { duration: 0 } : { duration: DUR.base, easing: ease, css: (k) => `transform:translateY(${(1 - k) * 62 * dir}%);opacity:${k}` });
</script>
<span class="num-roll">{#each chars as c, i (chars.length - i)}<span class="nr-cell">{#key c}<span class="nr-d" in:roll={{ dir: 1 }} out:roll={{ dir: -1 }}>{c}</span>{/key}</span>{/each}</span>

<style>
  .num-roll { display: inline-flex; font-variant-numeric: tabular-nums; }
  .nr-cell { display: inline-grid; overflow: hidden; }
  .nr-d { grid-area: 1 / 1; }
</style>
