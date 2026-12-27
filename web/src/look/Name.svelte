<script>
  // 表里的名字：放不下时右缘渐隐，不硬切（切掉端口号的末位会看成另一个数）。sub 跟在后面；stack 时排在下面一行
  import { fadeOverflow } from '../lib/fadeOverflow.js';
  let { name = '', sub = '', tone = '', stack = false } = $props();
</script>
<span class="lk-nmc" class:stack><b use:fadeOverflow>{name}</b>{#if sub}<i class:lk-warn={tone === 'warn'} class:lk-err={tone === 'err'} use:fadeOverflow>{sub}</i>{/if}</span>
