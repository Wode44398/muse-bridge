<script>
  // 清单里 { sheet: '名字', title } 打开的弹层：正文在 panels/sheets/，经 onclose 关掉自己
  import { Pop } from '../ui.js';
  import { useShell } from './ctx.js';
  import PanelHost from './PanelHost.svelte';
  const { nav } = useShell();
  let width = $state(400);
  $effect.pre(() => { if (nav.sheet) width = nav.sheet.width ?? 400; });   // 收起的途中不变宽
</script>

<Pop what={nav.sheet} {width} label={nav.sheet?.title ?? ''} onclose={nav.closeSheet}>
  {#snippet children(s)}<div class="lk-sheet"><h2 class="lk-h2">{s.title}</h2>{#key s}<PanelHost kind="sheet" name={s.name} arg={s.arg} props={{ onclose: nav.closeSheet }} />{/key}</div>{/snippet}
</Pop>
