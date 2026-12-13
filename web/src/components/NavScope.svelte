<script>
  // 分页作用域：包在每个分页外面，告诉里面的组件「你们属于哪一屏」。
  // 分页是保活的，切走只休眠、组件不卸载——里面开着的返回层（工作区、抽屉、弹层）还登记着；
  // 有了作用域，它们只在自己那一屏上算数，人在别的屏按返回不会去关一个看不见的东西（lib/nav.js）。
  // screen：屏名，或一组屏名（同一个页面挂在两个屏名下时）。
  import { setNavScope, navScopeHere } from '../lib/nav.js';

  let { screen, children } = $props();
  setNavScope(() => screen);

  // 自检：返回层是在 $effect 里登记的，靠的是 effect 执行时还读得到组件上下文。
  // 哪天这一点不成立了，层会全部退化成全局层（休眠分页吃返回键），这里先喊出来。
  if (import.meta.env.DEV) {
    $effect(() => {
      if (navScopeHere() !== screen) console.warn('[nav] 返回层认不出所在分页：effect 里读不到组件上下文了，分页里的层会被当成全局层');
    });
  }
</script>

{@render children?.()}
