<script>
  // 工作空间 · 桌面版（FilesDesktop）的两处菜单宿主：右键菜单（从光标那一点长出来）与工具栏下拉（从按钮长出来）。
  // 底和动作是 ios27/MorphMenu（实时玻璃，圆角按指针端给小一些），内容是 FdMenu。挂在页面根下：玻璃要采得到底下的列表，中间不能隔层叠上下文。
  // 菜单一直挂着、open 只管展开 / 收起（收起动画才放得完）；条目留在状态里，收起途中照旧画着。
  // P 是外壳（FilesDesktop.svelte）交出来的状态与动作视图；样式在 fd.css。
  import MorphMenu from '../../ios27/MorphMenu.svelte';
  import FdMenu from './FdMenu.svelte';

  const { P } = $props();
</script>

<!-- 定位框（见 fdMenus 的 popupMenu）：MorphMenu 把菜单夹进它所在的容器，框贴着光标，菜单的一角就正落在光标上 -->
<div class="fd-ctxbox" style:left="{P.menu?.frame.left ?? 0}px" style:right="{P.menu?.frame.right ?? 0}px">
  <MorphMenu open={!!P.menu?.open} point={P.menu?.point || null} width={P.menu?.w || 236} radius={16} class="fd-mm" onclose={() => P.closeMenu(true)}>
    <FdMenu entries={P.menu?.entries || []} live={!!P.menu?.open} onrun={P.runEntry} onclose={() => P.closeMenu(true)} />
  </MorphMenu>
</div>
<MorphMenu open={!!P.drop?.open} anchor={P.drop?.anchor || null} width={P.drop?.w || 220} radius={16} drift={0} warmOn="[data-mm]" class="fd-mm" onclose={P.closeDrop}>
  <FdMenu entries={P.drop?.entries || []} live={!!P.drop?.open} onrun={P.runEntry} onclose={P.closeDrop} />
</MorphMenu>
