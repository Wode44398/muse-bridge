<script>
  // 表里的「用了 / 一共」：用了多少右对齐、加重，「/ 配额 单位」左对齐跟在后面，一列里的斜杠对得齐；手机上连着写。
  // 没给 all 的是单独一个数（毫秒、轮次），连单位一起右对齐。used 是 null 只写配额，两个都没有写「—」。w 是左边那一格多宽
  let { used = null, all = null, unit = '', hot = false, w = 30 } = $props();
  const no = (x) => x === null || x === undefined || x === '';
</script>
{#if no(all)}<span class="lk-qt one">{#if no(used)}—{:else}<b class:warn={hot}>{used}</b>{unit}{/if}</span>
{:else}<span class="lk-qt" style:--lk-qtw="{w}px"><b class:warn={hot}>{used}</b><span>{no(used) ? '' : '/ '}{all} {unit}</span></span>{/if}
