<script>
  // 手动填写地址：地址 + 电脑上显示的 8 位配对码；这一栏也认访问令牌——拿它换一张管理员会话（可吊销），本地只存会话、不存主令牌。
  // 只填地址 = 先连上，进去再用账号密码登录。只有数字却不是 8 位 = 抄错了的配对码，直接提示，不当令牌发去登录
  // （那边会回「用户名或密码错误」，还记一次登录失败）。
  // 局域网地址没写协议补 http（没有证书），裸 IP 没写端口补 :8787；其余补 https（lib/connectPayload.js）。
  // 出错的原因锚在出错的那一栏下面，那一栏描红。连上后按钮就地画勾，整页重载走正常启动（lib/onboard/arrival 记着「刚连上」）。
  import { onMount } from 'svelte';
  import Btn from '../onboard/Btn.svelte';
  import { icon } from '../../lib/onboard/icons.js';
  import { lineIn, sleep } from '../../lib/onboard/motion.js';
  import { getServerBase, setServerBase } from '../../lib/server.js';
  import { normalizeServerAddress, looksLikeCode, looksLikeDigits, redeemCode, loginWithToken, applyConnect, probeServer, connectErrorText } from '../../lib/connectPair.js';
  import { markArrival } from '../../lib/onboard/arrival.svelte.js';
  import { t } from '../../lib/i18n.js';

  let { onback, canBack = true } = $props();

  let addr = $state(getServerBase() || ''), cred = $state('');
  let busy = $state(false), done = $state(false);
  let err = $state(''), errAt = $state('');   // errAt：'addr' | 'cred' —— 原因挂在哪一栏下面
  let addrEl = $state(), credEl = $state();

  // 地址失效（以前填过）进来的：光标直接落在地址栏，方便改
  onMount(() => { if (addr) addrEl?.focus(); });

  function fail(msg, at) { err = msg; errAt = at; busy = false; }
  async function connect() {
    if (busy || done) return;
    const origin = normalizeServerAddress(addr);
    if (!origin) return fail(t('请填入电脑上 bridge 的地址'), 'addr');
    const c = cred.trim();
    if (c && looksLikeDigits(c) && !looksLikeCode(c)) return fail(connectErrorText({ code: 'digits' }), 'cred');
    busy = true; err = ''; errAt = '';
    try {
      if (c && looksLikeCode(c)) applyConnect(await redeemCode(origin, c));
      else if (c) applyConnect(await loginWithToken(origin, c));
      else {
        const s = await probeServer(origin);
        if (s !== 'ok') return fail(s === 'unreachable' ? t('连不上这个地址，确认电脑 server 开着、地址没填错') : t('连接异常（HTTP {status}），检查地址', { status: s.slice(5) }), 'addr');
        setServerBase(origin);
      }
    } catch (e) {
      // 兑换 / 令牌登录失败多半是第二栏的问题；连不上是地址的问题
      return fail(connectErrorText(e), e?.code === 'unreachable' || e?.code === 'mismatch' ? 'addr' : 'cred');
    }
    markArrival(c ? 'code' : 'open');
    busy = false; done = true;
    await sleep(520);   // 勾画完再走
    location.reload();
  }
  function clearErr(at) { if (errAt === at) { err = ''; errAt = ''; } }
</script>

<div class="pf">
  {#if canBack}<button class="back" type="button" onclick={onback} aria-label={t('返回')}>{@html icon('back', 22)}</button>{/if}
  <div class="top">
    <h2>{t('连接服务器')}</h2>
    <p class="lead">{t('地址和配对码都在电脑上的二维码旁边。不填配对码也能先连上，进去再登录。')}</p>
    <div class="form">
      <input class="ob-fld mono" class:err={errAt === 'addr'} bind:this={addrEl} bind:value={addr} placeholder={t('服务器地址，如 192.168.1.5:8787')}
        aria-invalid={errAt === 'addr'} aria-describedby={errAt === 'addr' ? 'sc-err' : undefined}
        autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" inputmode="url" enterkeyhint="next"
        oninput={() => clearErr('addr')} onkeydown={(e) => { if (e.key === 'Enter') credEl?.focus(); }} />
      {#if errAt === 'addr'}{#key err}<p class="why" id="sc-err" role="alert" use:lineIn>{err}</p>{/key}{/if}
      <input class="ob-fld mono" class:err={errAt === 'cred'} bind:this={credEl} bind:value={cred} placeholder={t('8 位配对码（也可填访问令牌）')}
        aria-invalid={errAt === 'cred'} aria-describedby={errAt === 'cred' ? 'sc-err' : undefined}
        autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="go"
        oninput={() => clearErr('cred')} onkeydown={(e) => { if (e.key === 'Enter') connect(); }} />
      {#if errAt === 'cred'}{#key err}<p class="why" id="sc-err" role="alert" use:lineIn>{err}</p>{/key}{/if}
    </div>
  </div>
  <div class="acts">
    <Btn kind="pri" size="xl" block {busy} {done} onclick={connect} label={t('连接')} />
  </div>
</div>

<style>
  .pf { position: absolute; inset: 0; display: flex; flex-direction: column; padding: calc(var(--sat, 0px) + 24px) 24px calc(var(--sab, 0px) + 28px); overflow-y: auto; }
  .back { position: absolute; left: 10px; top: calc(var(--sat, 0px) + 6px); width: 44px; height: 44px; border-radius: 22px; display: grid; place-items: center; color: var(--ob-tx); transition: background-color 140ms var(--ea-std); }
  .back:active { background: var(--ob-fill); }
  .top { flex: 1; display: flex; flex-direction: column; align-items: stretch; text-align: left; padding-top: 52px; }
  h2 { font-size: 26px; font-weight: 650; letter-spacing: -.01em; line-height: 1.25; }
  .lead { margin-top: 10px; font-size: 15px; line-height: 1.65; color: var(--ob-tx2); }
  .form { display: flex; flex-direction: column; gap: 10px; margin-top: 24px; }
  .why { margin: -4px 4px 2px; font-size: 13px; line-height: 1.5; color: var(--ob-red); }
  .acts { display: flex; flex-direction: column; gap: 8px; padding-top: 16px; }
</style>
