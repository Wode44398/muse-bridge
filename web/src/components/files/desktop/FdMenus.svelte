<script>
  // 工作空间 · 桌面版（FilesDesktop）的两处菜单宿主：右键菜单（从光标那一点长出来）与工具栏下拉（从按钮长出来）。
  // 底和动作是 ios27/MorphMenu（实时玻璃，圆角按指针端给小一些），内容是 FdMenu。挂在页面根下：玻璃要采得到底下的列表，中间不能隔层叠上下文。
  // 菜单一直挂着、open 只管展开 / 收起（收起动画才放得完）；条目留在状态里，收起途中照旧画着。
  // P 是外壳（FilesDesktop.svelte）交出来的状态与动作视图；样式在 fd.css。
  import MorphMenu from '../../ios27/MorphMenu.svelte';
  import FdMenu from './FdMenu.svelte';
  import { glassRow } from './fdGlass.js';

  const { P } = $props();
  const noNeighbors = () => [];
</script>

<!-- 定位框（见 fdMenus 的 popupMenu）：MorphMenu 把菜单夹进它所在的容器，框贴着光标，菜单的一角就正落在光标上 -->
<div class="fd-ctxbox" style:left="{P.menu?.frame.left ?? 0}px" style:right="{P.menu?.frame.right ?? 0}px">
  <MorphMenu open={!!P.menu?.open} point={P.menu?.point || null} width={P.menu?.w || 236} radius={16} class="fd-mm" onclose={() => P.closeMenu(true)}>
    <FdMenu entries={P.menu?.entries || []} live={!!P.menu?.open} onrun={P.runEntry} onclose={() => P.closeMenu(true)} />
  </MorphMenu>
</div>
<!-- 下拉：同排被终态菜单盖到的玻璃件（搜索、视图分段、别的胶囊）在菜单边缘扫到时并进液滴、缩成水滴流进去，收起时滴回原位（同手机版顶栏）。
     neighbors 给函数：按下预热、空闲排练量的外包范围也把它们算进去，和真展开时一样大，展开那一帧不用重建滤镜。
     dripGlass：工具栏底下是一片纯色，实时水滴深色下几乎看不见，滴回来时让按钮自己的玻璃跟着符号一起显出来 -->
<!-- 工具栏上由液态皮肤画着的那几件（P.skinOn）：它们的下拉从胶囊里倒出来（fdLiquid，内容画在 FdToolbar 里），这里只剩路径条「…」那一个，
     也不再把邻钮融进液滴（邻钮的玻璃不在 .wg 贴图上了）；按下预热同理让给 fdLiquid -->
<MorphMenu open={!!P.drop?.open && !P.drop.pour} anchor={P.drop?.anchor || null} neighbors={P.skinOn ? noNeighbors : glassRow} onfuse={P.onFuse} dripGlass width={P.drop?.w || 220} radius={16} drift={0} warmOn={P.skinOn ? '' : '[data-mm]'} class="fd-mm" onclose={P.closeDrop}>
  <FdMenu entries={P.drop?.pour ? [] : P.drop?.entries || []} live={!!P.drop?.open && !P.drop.pour} onrun={P.runEntry} onclose={P.closeDrop} />
</MorphMenu>
