<script>
  // 主页右上的账户入口：只做编排。
  //   已登录：胶囊 → 账户卡（login/AccountCard：液滴菜单从胶囊长出来，卡里是 login/AccountMenu）。
  //   没登录：胶囊写「登录」，点了（或未登录点分页）置 ui.loginOpen，App 那一层盖上整屏登录页（login/LoginPage；
  //   挂在 App 是因为主页自己是层叠上下文，盖不过常驻的品牌标题）。
  // 首屏只填了地址、进来还没登录时，这里把登录页自动打开（第一次见面），不用再去找右上角。
  import AccountCard from './login/AccountCard.svelte';
  import { ui, me } from '../lib/state.svelte.js';
  import { arrival } from '../lib/onboard/arrival.svelte.js';

  let nudged = false;
  $effect(() => {
    if (nudged || arrival.via !== 'open' || !ui.booted || me.kind !== 'none') return;
    nudged = true; ui.loginOpen = true;
  });
</script>

<AccountCard />
