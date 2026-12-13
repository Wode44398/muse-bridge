<script>
  // 手机 App（离线壳）首次启动 / 地址失效时的「连接你的 bridge」：只做编排，各屏在 serverConfig/ 下。
  //   first：小月桥 +「扫码连接」+「手动填写地址」；manual：地址 + 配对码（或访问令牌）。
  // 主路径是扫电脑上的配对二维码（PairScan，mode:'connect'）：服务器地址、一张自己的长期会话、局域网候选、服务器身份一次到位，
  // 扫完整页重载走正常启动流程；连上之后的「已连上 / 欢迎」那一屏见 onboard/Arrival.svelte。
  // 颜色是「墨与象牙」，跟系统明暗走（这时还没有 App 自己的外观偏好）。
  import './onboard/tokens.css';
  import FirstScreen from './serverConfig/FirstScreen.svelte';
  import ManualScreen from './serverConfig/ManualScreen.svelte';
  import { ui } from '../lib/state.svelte.js';
  import { getServerBase } from '../lib/server.js';
  import { sysTheme } from '../lib/onboard/theme.svelte.js';
  import { enter, ghostOut } from '../lib/onboard/motion.js';
  import { pushBackLayer } from '../lib/nav.js';

  // 地址失效（以前填过）时直接进手填，方便改地址；「返回」回到首屏，重新扫码
  const stale = !!getServerBase();
  let screen = $state(stale ? 'manual' : 'first');
  let dx = $state(0);
  function go(s, dir) { dx = dir * 24; screen = s; }
  // 系统返回：手填页回首屏（同页上那颗「返回」）；首屏已经是底，再按就退到后台
  $effect(() => { if (screen === 'manual') return pushBackLayer(() => go('first', -1), { name: 'server-config-manual' }); });
  function scan() { ui.pairScan = { mode: 'connect' }; }
</script>

<div class="sc obk" class:dark={sysTheme.dark}>
  {#key screen}
    <div class="scr" use:enter={{ dx }} out:ghostOut={{ dx }}>
      {#if screen === 'first'}
        <FirstScreen onscan={scan} onmanual={() => go('manual', 1)} />
      {:else}
        <ManualScreen onback={() => go('first', -1)} />
      {/if}
    </div>
  {/key}
</div>

<style>
  .sc { position: fixed; inset: 0; z-index: 215; overflow: hidden; }
  .scr { position: absolute; inset: 0; }
</style>
