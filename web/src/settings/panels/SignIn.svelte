<script>
  // 登录页的正文：账号密码、注册、访问令牌三种表单，或扫码登录的二维码。换哪一种由页里的几行决定（adapters/login），状态在 state/sign-in。
  // 随外壳一起下载：断线时也要能进来。
  import { onDestroy, tick, untrack } from 'svelte';
  import { me } from '../../lib/state.svelte.js';
  import { t, tc } from '../../lib/i18n.js';
  import { createPairLogin } from '../../lib/settings/common.svelte.js';
  import { Btn, Field, Foot } from '../ui.js';
  import { cx } from '../context.svelte.js';
  import { login, resetLogin, submit } from '../state/sign-in.svelte.js';
  import { useShell } from '../shell/ctx.js';
  import Tile from './pair/Tile.svelte';
  const { nav } = useShell(), f = $derived(login.form), mode = $derived(login.mode);
  let box = $state();

  // 登录上了这一页就没有了，落到账户页；换了账号时整页随即重载
  const done = async () => { await tick(); if (me.kind !== 'none') nav.go({ page: 'me/account' }); };
  async function send(e) { e.preventDefault(); if (await submit()) done(); }

  // 进到扫码才领票，离开就停
  const pairing = createPairLogin(() => mode === 'qr' && me.kind === 'none', () => { resetLogin(); done(); });
  const pair = $derived(pairing.pair), waiting = $derived(['idle', 'loading', 'scanned', 'approved'].includes(pair.status));

  // 换了方式，光标放进第一格；点了最近登录的名字，放进密码那一格。触屏不抢，免得一进来键盘就弹起来
  const focus = (sel) => tick().then(() => box?.querySelector(sel)?.focus({ preventScroll: true }));
  let was = untrack(() => mode), jumped = 0;
  $effect(() => { const m = mode; if (m !== was) { was = m; if (!cx.touch) untrack(() => focus('input')); } });
  $effect(() => { const n = login.focus; if (n && n !== jumped) { jumped = n; untrack(() => focus('input[type="password"]')); } });
  onDestroy(resetLogin);
</script>

<div bind:this={box}>
  {#if mode === 'qr'}
    <div class="qr">
      <Tile svg={pair.svg} live={pair.status === 'pending'} text={pairing.pairMsg} label={t('登录二维码')} onrefresh={waiting ? null : () => pairing.pairCtl?.refresh()} />
      <p>{t('在已登录的手机上打开 Bridge，点击「扫码登录网页版」')}</p>
    </div>
  {:else}
    <form onsubmit={send}>
      {#if mode === 'token'}
        <Field label={t('访问令牌')} type="password" bind:value={f.token} oninput={() => (login.why = '')} />
      {:else}
        <Field label={t('用户名')} bind:value={f.user} auto="username" placeholder={mode === 'register' ? t('2–32 位字母、数字、_ 或 -') : ''} oninput={() => (login.why = '')} />
        <Field label={t('密码')} type="password" bind:value={f.password} auto={mode === 'register' ? 'new-password' : 'current-password'} placeholder={mode === 'register' ? t('至少 8 位') : ''} oninput={() => (login.why = '')} />
        {#if mode === 'register'}
          <Field label={tc('field', '确认密码')} type="password" bind:value={f.again} auto="new-password" oninput={() => (login.why = '')} />
          <Field label={t('邀请码')} bind:value={f.invite} oninput={() => (login.why = '')} />
        {/if}
      {/if}
      <Foot why={login.why}><Btn type="submit" kind="main" busy={login.busy} busyText={mode === 'register' ? t('正在注册…') : t('正在登录…')}>{mode === 'register' ? t('注册') : t('登录')}</Btn></Foot>
    </form>
  {/if}
</div>

<style>
  .qr { display: grid; justify-items: center; gap: 16px; padding: 20px 0 8px; border-top: 1px solid var(--lk-line); }
  .qr p { font-size: 13px; line-height: 18px; color: var(--lk-ink2); text-align: center; text-wrap: balance; }
</style>
