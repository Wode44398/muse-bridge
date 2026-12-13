<script>
  // 没登录时的整屏登录页（主页右上「登录」、未登录点分页、首屏连上后自动打开）。能力与原来的登录卡一致：
  // 账号密码 / 邀请码注册 / 访问令牌 / 网页出码让手机扫（只在电脑上）/ 手机上扫电脑的配对码 / 插件提供的「用 X 登录」/ 切换服务器。
  // 登录、注册、令牌的三步（存 Bearer、刷新身份、记最近登录）走 lib/account.js，这里只换形态和动效。
  //
  // 「欢迎回来」只给这台设备上登录过的人（最近登录的用户名或账号保险箱里有记录）；第一次见面说「欢迎」，
  // 开放注册的服务器给一个「登录 / 注册」分段。欢迎回来时顶上是满月（倒影画出来＝这台服务器认得你），
  // 第一次见面只画桥。最近登录只记用户名：点那一行把账号填好、光标落到密码。
  // 出错的原因锚在出错的那一栏下面（那一栏描红），不另起提示条。颜色是「墨与象牙」，跟系统明暗走。
  import '../onboard/tokens.css';
  import { onMount, tick, untrack } from 'svelte';
  import { fade } from 'svelte/transition';
  import SmallMoon from '../onboard/SmallMoon.svelte';
  import Btn from '../onboard/Btn.svelte';
  import Seg from '../onboard/Seg.svelte';
  import { ui, me } from '../../lib/state.svelte.js';
  import { signIn, signUp, signInToken, recentUsers } from '../../lib/account.js';
  import { loadVault } from '../../lib/accountVault.js';
  import { extAuth, loadAuthProviders, startExtLogin } from '../../lib/authProviders.svelte.js';
  import { startPairLogin } from '../../lib/pair.js';
  import { isOffline, getServerBase } from '../../lib/server.js';
  import { activeProfile, listProfiles, canSwitchServers, hostLabel } from '../../lib/serverProfiles.js';
  import { pushBackLayer } from '../../lib/nav.js';
  import { arrival } from '../../lib/onboard/arrival.svelte.js';
  import { loginPage } from '../../lib/login/page.svelte.js';
  import { sysTheme } from '../../lib/onboard/theme.svelte.js';
  import { icon } from '../../lib/onboard/icons.js';
  import { anim, enter, ghostOut, growFrom, lineIn, sleep, SP } from '../../lib/onboard/motion.js';
  import { EASE, bezier } from '../../lib/motion.js';
  import { t, tc, tr } from '../../lib/i18n.js';

  const recent = recentUsers()[0] || '';
  const firstMeet = arrival.via === 'open' || (!recent && !loadVault().length);
  const canReg = $derived(me.features?.register !== false);
  // 「扫码」在手机上是扫电脑的配对码（这台手机自己连上）；在电脑上是网页出码、让已登录的手机扫
  const canScan = (() => { try { return isOffline() || matchMedia('(pointer: coarse)').matches; } catch { return false; } })();
  const prof = activeProfile();
  const host = hostLabel(getServerBase() || location.origin);
  const where = prof && prof.name !== host ? `${prof.name} · ${host}` : host;
  const srv = canSwitchServers() && listProfiles().filter((p) => !p.pending).length > 1 ? prof : null;

  let mode = $state('login');   // 'login' | 'register' | 'token' | 'qr'
  let username = $state(''), password = $state(''), password2 = $state(''), invite = $state(''), tok = $state('');
  let busy = $state(false), done = $state(false), err = $state(''), errAt = $state('');
  let region = $state(), pwEl = $state(), userEl = $state();

  // 单人服务器（没开多用户）账号密码只有服务账号能登，默认摆令牌登录；用户自己点过别的就不再改
  let picked = false;
  $effect(() => { if (!picked && mode === 'login' && me.features?.multiUser === false) untrack(() => { mode = 'token'; }); });
  onMount(() => { if (!isOffline()) loadAuthProviders(); });
  $effect(() => pushBackLayer(back, { name: 'login' }));

  function close() { if (!loginPage.finishing) ui.loginOpen = false; }
  // 系统返回：人自己点进去的另一种登录方式（令牌 / 扫码）先退回开头摆着的那一种，再按才收起登录页
  function back() {
    const base = me.features?.multiUser === false ? 'token' : 'login';
    if (picked && (mode === 'token' || mode === 'qr') && mode !== base && !busy) { setMode(base); return; }
    close();
  }
  async function setMode(m) {
    if (m === mode) return;
    picked = true;
    const h0 = region?.getBoundingClientRect().height || 0;
    mode = m; err = ''; errAt = ''; done = false;
    await tick();
    growFrom(region, h0);
  }
  function scanConnect() { ui.loginOpen = false; ui.pairScan = { mode: 'connect' }; }
  function openServers() { ui.loginOpen = false; ui.serverSwitcherOpen = true; }
  function useRecent() {
    username = recent;
    anim(userEl, [{ background: 'var(--ob-fill2)' }, { background: 'var(--ob-field)' }], { dur: 600, ease: EASE.fade });
    pwEl?.focus();
  }

  // 成功：按钮就地画勾，停一下再收起（这时身份已经有了，finishing 让本页别被立刻卸载）
  async function run(fn, failMsg, at) {
    if (busy || done) return;
    busy = true; err = ''; errAt = '';
    loginPage.finishing = true;
    try { await fn(); }
    catch (e) { loginPage.finishing = false; busy = false; err = tr(e?.body?.error) || failMsg; errAt = at; return; }
    busy = false; done = true;
    await sleep(460);
    finish();
  }
  function finish() { loginPage.finishing = false; ui.loginOpen = false; }
  const doLogin = () => run(() => signIn(username.trim(), password), t('登录失败'), 'pw');
  const doRegister = () => run(() => signUp({ username: username.trim(), password, password2, invite: invite.trim() }), t('注册失败'), 'reg');
  const doToken = () => run(() => signInToken(tok), t('令牌无效'), 'tok');
  const submit = () => (mode === 'register' ? doRegister() : mode === 'token' ? doToken() : doLogin());

  // 网页扫码登录：进 qr 模式即领票出码 + 长轮询；离开模式 / 关页 / 登录成功即停（作废的码服务端 3 分钟后自己过期）
  let pair = $state({ status: 'idle', svg: '', error: '' });
  let pairCtl = null;
  $effect(() => {
    if (mode !== 'qr') return;
    // 回调里不读 pair（读了就成了本 effect 的依赖，写回又触发自己重跑，每圈领一张新票把服务端限流打满）
    let svg = '';
    const ctl = startPairLogin((u) => {
      if (u.svg !== undefined) svg = u.svg;
      pair = { status: u.status, svg, error: u.error || '' };
      if (u.status === 'done') finish();
    });
    pairCtl = ctl;
    return () => { ctl.stop(); if (pairCtl === ctl) pairCtl = null; pair = { status: 'idle', svg: '', error: '' }; };
  });
  const pairMsg = $derived(pair.status === 'rejected' ? t('已在手机上取消')
    : pair.status === 'error' ? (tr(pair.error) || t('出错了'))
    : pair.status === 'expired' ? t('二维码已过期') : '');

  const title = $derived(mode === 'token' ? t('用访问令牌登录') : mode === 'qr' ? t('扫码登录')
    : mode === 'register' && !firstMeet ? t('注册') : firstMeet ? t('欢迎') : t('欢迎回来'));
  const showSeg = $derived(firstMeet && canReg && (mode === 'login' || mode === 'register'));
  const onEnter = (e, fn) => { if (e.key === 'Enter') fn(); };

  // 进场：底先淡出来，内容从下方 16px 浮上来；退场：整页淡掉、微微放大
  function rise(node) { anim(node, [{ opacity: 0, transform: 'translateY(16px)' }, { opacity: 1, transform: 'none' }], { dur: SP.move.dur, delay: 80, ease: SP.move.easing }); }
  const accel = bezier(0.3, 0, 0.8, 0.15);
  function leave() { return { duration: 200, easing: accel, css: (x, u) => `opacity:${x};transform:scale(${1 + 0.02 * u})` }; }
  const onKey = (e) => { if (e.key === 'Escape') close(); };
</script>

<svelte:window onkeydown={onKey} />

<div class="lgo obk" class:dark={sysTheme.dark} in:fade={{ duration: 260 }} out:leave role="dialog" aria-modal="true" aria-label={title}>
  <button class="x" type="button" onclick={close} aria-label={t('关闭')}>{@html icon('x', 22)}</button>
  <div class="col" use:rise>
    <div class="moonw"><SmallMoon play={firstMeet ? 'pen' : 'refl'} /></div>
    {#key title}<h2 use:lineIn>{title}</h2>{/key}
    <p class="sub">{where}{#if showSeg}{' · '}{t('这台服务器开放注册')}{/if}</p>

    {#if showSeg}
      <div class="segw">
        <Seg label={t('登录或注册')} value={mode} onchange={setMode} options={[{ id: 'login', label: t('登录') }, { id: 'register', label: t('注册') }]} />
      </div>
    {/if}

    <div class="region" bind:this={region}>
      {#key mode}
        <div class="v" use:enter={{ delay: 40 }} out:ghostOut={{ lift: true }}>
          {#if mode === 'login'}
            {#if recent && !firstMeet}
              <button class="recent" type="button" onclick={useRecent}>
                <span class="av" aria-hidden="true">{recent.charAt(0).toUpperCase()}</span>
                <span class="rt"><b>{recent}</b><span>{t('上次在这台设备上登录')}</span></span>
              </button>
            {/if}
            <input class="ob-fld" class:err={errAt === 'pw'} bind:this={userEl} bind:value={username} placeholder={tc('settings', '账号')}
              autocomplete="username" autocapitalize="off" spellcheck="false" enterkeyhint="next" onkeydown={(e) => onEnter(e, () => pwEl?.focus())} />
            <input class="ob-fld" class:err={errAt === 'pw'} bind:this={pwEl} bind:value={password} type="password" placeholder={t('密码')}
              autocomplete="current-password" enterkeyhint="go" aria-invalid={errAt === 'pw'} onkeydown={(e) => onEnter(e, doLogin)} />
          {:else if mode === 'register'}
            <p class="note">{t('服主默认只看得到你的会话标题、时间和用量；看内容要你在设置里允许。')}</p>
            <input class="ob-fld" bind:value={invite} placeholder={t('邀请码')} autocomplete="off" autocapitalize="off" spellcheck="false" />
            <input class="ob-fld" bind:value={username} placeholder={t('账号（2–32 位字母/数字/_/-）')} autocomplete="off" autocapitalize="off" spellcheck="false" />
            <input class="ob-fld" bind:value={password} type="password" placeholder={t('密码（至少 8 位）')} autocomplete="new-password" />
            <input class="ob-fld" class:err={errAt === 'reg'} bind:value={password2} type="password" placeholder={t('确认密码')} autocomplete="new-password"
              enterkeyhint="go" onkeydown={(e) => onEnter(e, doRegister)} />
          {:else if mode === 'token'}
            <p class="note">{t('令牌在服务器那台电脑的托盘「访问信息」里。')}</p>
            <input class="ob-fld mono" class:err={errAt === 'tok'} bind:value={tok} placeholder={t('访问令牌')}
              autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="go" onkeydown={(e) => onEnter(e, doToken)} />
          {:else}
            <p class="note">{t('打开手机上的 The Bridge，在账户卡点「扫一扫」')}</p>
            <div class="qrwrap">
              <div class="qrbox" class:dim={pair.status !== 'pending'}>{#if pair.svg}{@html pair.svg}{/if}</div>
              {#if pair.status === 'scanned'}
                <div class="qrov" in:fade={{ duration: 160 }}><b>{t('已扫描')}</b><small>{t('请在手机上确认')}</small></div>
              {:else if pair.status === 'approved'}
                <div class="qrov"><span class="spin"></span><b>{t('登录中…')}</b></div>
              {:else if pair.status === 'loading' || pair.status === 'idle'}
                <div class="qrov"><span class="spin"></span></div>
              {:else if pair.status !== 'pending'}
                <button class="qrov tap" type="button" onclick={() => pairCtl?.refresh()}><b>{pairMsg}</b><small>{t('点击刷新')}</small></button>
              {/if}
            </div>
          {/if}
          {#if err}{#key err}<p class="why" role="alert" use:lineIn>{err}</p>{/key}{/if}
          {#if mode !== 'qr'}
            <div class="go">
              <Btn kind="pri" size="xl" block {busy} {done} onclick={submit} label={mode === 'register' ? t('注册并进入') : t('登录')} />
            </div>
          {/if}
          {#if mode === 'login' && extAuth.list.length}
            {#each extAuth.list as p (p.key)}
              <Btn kind="soft" size="lg" block onclick={() => startExtLogin(p.key)}>{#if p.icon}<img class="ext-ic" src={p.icon} alt="" />{/if}{t('用 {name} 登录', { name: p.label })}</Btn>
            {/each}
          {/if}
        </div>
      {/key}
    </div>

    <div class="alt">
      {#if mode === 'login'}
        {#if canScan}<button class="ob-lnk" type="button" onclick={scanConnect}>{t('扫码连接')}</button>
        {:else}<button class="ob-lnk" type="button" onclick={() => setMode('qr')}>{t('扫码登录')}</button>{/if}
        <span class="dot" aria-hidden="true">·</span>
        <button class="ob-lnk" type="button" onclick={() => setMode('token')}>{t('用访问令牌登录')}</button>
        {#if !firstMeet && canReg}
          <span class="dot" aria-hidden="true">·</span>
          <button class="ob-lnk" type="button" onclick={() => setMode('register')}>{t('注册新账号')}</button>
        {/if}
      {:else if mode === 'register' && showSeg}
        <!-- 第一次见面：注册和登录之间靠上面的分段切 -->
      {:else}
        <button class="ob-lnk" type="button" onclick={() => setMode('login')}>{t('用账号密码登录')}</button>
        {#if mode === 'token' && canScan}
          <span class="dot" aria-hidden="true">·</span>
          <button class="ob-lnk" type="button" onclick={scanConnect}>{t('扫码连接')}</button>
        {/if}
      {/if}
      {#if srv && mode !== 'qr'}
        {#if !(mode === 'register' && showSeg)}<span class="dot" aria-hidden="true">·</span>{/if}
        <button class="ob-lnk" type="button" onclick={openServers}>{t('切换服务器')}</button>
      {/if}
    </div>
  </div>
</div>

<style>
  .lgo { position: fixed; inset: 0; z-index: 212; overflow-y: auto; overscroll-behavior: contain; display: flex; justify-content: center;
    padding: calc(var(--sat, 0px) + 56px) 24px calc(var(--sab, 0px) + 32px); }
  .x { position: fixed; z-index: 2; left: 10px; top: calc(var(--sat, 0px) + 6px); width: 44px; height: 44px; border-radius: 22px; display: grid; place-items: center; color: var(--ob-tx2);
    transition: background-color 140ms var(--ea-std), color 140ms var(--ea-std); }
  .x:active { background: var(--ob-fill); color: var(--ob-tx); }
  /* 不垂直居中：换模式时内容高度会变，居中的话标题跟着上下跳；顶距按屏高给，大屏上落在偏上三分之一 */
  .col { width: 100%; max-width: 340px; display: flex; flex-direction: column; margin-top: max(0px, calc(14vh - 56px)); }
  .moonw { display: grid; place-items: start; margin-left: -4px; }
  h2 { margin-top: 16px; font-size: 26px; font-weight: 650; letter-spacing: -.01em; line-height: 1.25; }
  .sub { margin-top: 4px; font-size: 13.5px; color: var(--ob-tx2); overflow-wrap: anywhere; }
  .segw { margin-top: 20px; }
  .region { position: relative; margin-top: 18px; }
  .v { display: flex; flex-direction: column; gap: 10px; }
  .note { font-size: 13px; line-height: 1.6; color: var(--ob-tx2); margin-bottom: 2px; }
  .lgo :global(.ob-fld) { height: 48px; font-size: 15.5px; }
  .why { margin: -2px 4px 0; font-size: 13px; line-height: 1.5; color: var(--ob-red); }
  .go { margin-top: 6px; display: flex; }
  .recent { display: flex; align-items: center; gap: 12px; width: 100%; padding: 10px 14px 10px 10px; border-radius: 16px; background: var(--ob-card); box-shadow: var(--ob-e1); text-align: left;
    transition: transform 460ms var(--ea-settle); }
  .recent:active { transform: scale(.98); transition-duration: 90ms; }
  .av { width: 36px; height: 36px; border-radius: 50%; display: grid; place-items: center; flex: none; background: var(--ob-av); color: var(--ob-av-ink); font-size: 16px; font-weight: 600; }
  .rt { display: flex; flex-direction: column; min-width: 0; }
  .rt b { font-size: 15px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .rt span { font-size: 12.5px; color: var(--ob-tx3); }
  .ext-ic { width: 20px; height: 20px; flex: none; object-fit: contain; border-radius: 5px; }
  .alt { display: flex; justify-content: center; align-items: center; flex-wrap: wrap; column-gap: 8px; margin-top: 12px; color: var(--ob-tx3); font-size: 13px; }
  .dot { color: var(--ob-tx4); }

  /* 网页扫码登录：码块恒为白底墨码（相机认的是深码浅底），状态盖在码上 */
  .qrwrap { position: relative; width: 220px; height: 220px; margin: 6px 0 4px; flex: none; }
  .qrbox { position: absolute; inset: 0; padding: 14px; border-radius: 18px; background: #fff; box-shadow: var(--ob-e1); }
  .qrbox :global(svg) { display: block; width: 100%; height: 100%; transition: opacity 200ms var(--ea-fade); }
  .qrbox.dim :global(svg) { opacity: .08; }
  .qrov { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; color: #1d1b18; text-align: center; padding: 12px; border-radius: 18px; }
  .qrov b { font-size: 15px; font-weight: 600; }
  .qrov small { font-size: 12.5px; color: rgba(29, 27, 24, .56); }
  .qrov.tap:active { background: rgba(0, 0, 0, .04); }
  .spin { width: 24px; height: 24px; border-radius: 50%; border: 2.5px solid rgba(29, 27, 24, .14); border-top-color: #1d1b18; animation: lg-spin .8s linear infinite; }
  @keyframes lg-spin { to { transform: rotate(360deg); } }
</style>
