<script>
  // 标识：不是按钮，平台是独立网站，没有上一级。手机上只留图标
  import tile from '../../public/favicon.svg';
  import { useLook } from './context.svelte.js';
  let { text = '' } = $props();
  const lk = useLook();
</script>
<span class="lk-brand" role="img" aria-label="Bridge {text}"><img src={tile} alt="" draggable="false" />{#if !lk.phone}<b>Bridge</b>{#if text}<span>{text}</span>{/if}{/if}</span>
