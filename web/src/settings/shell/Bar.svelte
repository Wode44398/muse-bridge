<script>
  // 手机左上角的返回：页名滚走以后向右长开，写上这一页的名字
  import { Back, Float } from '../ui.js';
  import { useShell } from './ctx.js';
  let { title = '', show = false, ...rest } = $props();
  const { nav } = useShell();
</script>

<Float at="tl" {...rest}><Back {title} {show} onclick={() => nav.pop()} /></Float>
