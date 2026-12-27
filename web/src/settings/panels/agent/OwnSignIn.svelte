<script>
  // 成员登录自己的订阅账号：官方登录，或粘贴长期令牌、API Key。带 arg 是给已有的账号重新登录。
  // 官方登录有两种：在授权页上同意后把授权码贴回来（Claude）；或者先给一个验证码，到官方页面上输入（Codex，流程里带着 code）。
  // 各家只给名字、哪几种方式、令牌叫什么、怎么来；流程与接口相同（state/own-pool.svelte.js）。第一个账号加好后问一次以后用谁的，不自动改。
  import { untrack } from 'svelte';
  import { t, tr } from '../../../lib/i18n.js';
  import { errorText } from '../../../lib/adminUserChange.js';
  import { copyText } from '../../../lib/clipboard.js';
  import { openExternalUrl } from '../../../lib/pluginUi.svelte.js';
  import { Act, Btn, Field, Foot, Seg } from '../../ui.js';
  import { cx } from '../../context.svelte.js';
  import { ownPrivacy } from '../../state/own-pool.svelte.js';
  /** ways：能用的方式，'login' 'token'，头一个是默认的。tokenField：那一格叫什么 */
  let { arg = undefined, onclose, pool, name, how, ways = ['login', 'token'], tokenLabel = t('长期令牌'), tokenField = t('令牌'), tokenHint = '', tokenPlaceholder = '' } = $props();

  const renew = untrack(() => !!arg), login = $derived(pool.data?.login || null);
  let way = $state(untrack(() => ways[0])), copied = $state(false), label = $state(''), token = $state(''), code = $state(''), busy = $state(false), why = $state(''), flow = $state(''), first = $state(false);
  // 开始以后这条流程不见了（服务重启、在另一台设备上重新开始、放得太久）算中止，不能一直等下去
  const mine = $derived(flow && login?.id === flow ? login : null), step = $derived(first ? 'choose' : !flow ? '' : mine?.state || 'gone');
  const said = (e) => tr(errorText(e)) || t('操作失败，请重试');
  const run = async (fn) => { if (busy) return; busy = true; why = ''; try { await fn(); } catch (e) { why = said(e); } finally { busy = false; } };
  /** 加好了：自己的第一个账号要问一句以后用谁的，别的直接收起。服主没提供账号时没得选，也不问 */
  const added = () => { const d = pool.data; if (!renew && d?.accounts?.length === 1 && d.shared?.available && d.prefs?.source !== 'own') first = true; else onclose?.(); };
  let shut = false;
  const cancel = (id) => { if (id) pool.post('login/cancel', { flow: id }).catch(() => {}); };

  const start = () => run(async () => { flow = ''; code = ''; const r = await pool.post('login/start', { label, ...(renew ? { id: arg } : {}) }), id = r.login?.id || ''; if (shut) cancel(id); else flow = id; });
  const submit = () => run(async () => { if (!code.trim()) { why = t('请输入授权码'); return; } await pool.post('login/code', { flow, code: code.trim() }); });
  const paste = () => run(async () => { if (!token.trim()) { why = t('{field}不能为空', { field: tokenField }); return; } await pool.post(renew ? 'update' : 'add', { ...(renew ? { id: arg } : { label }), token: token.trim() }); added(); });
  const choose = (source) => run(async () => { await pool.post('prefs', { source }); onclose?.(); });

  // 官方程序在服务器上跑：开着弹层时隔一会儿问一次到哪一步了。上一次还没回来就等它，网络慢时才收得到
  $effect(() => {
    if (!['starting', 'checking', 'waiting'].includes(step)) return;
    const id = setInterval(() => pool.load(), step === 'waiting' ? 4000 : 900);
    return () => clearInterval(id);
  });
  $effect(() => {
    if (step === 'done') untrack(added);
    else if (step === 'failed' || step === 'gone') untrack(() => { why = tr(mine?.error || '') || t('登录已中止，请重新开始。'); flow = ''; });
  });
  // 关掉弹层就是不登录了：服务器上那个进程一并停掉
  $effect(() => () => { shut = true; if (['starting', 'checking', 'waiting'].includes(untrack(() => step))) cancel(untrack(() => flow)); });
  const onsubmit = (e) => { e.preventDefault(); if (way === 'token') paste(); else if (step === 'waiting') { if (!mine.code) submit(); } else if (!flow) start(); };
</script>

{#if step === 'choose'}
  <p class="lk-hint say">{t('账号已添加。选择今后使用 {name} 时所用的账号，之后可随时更改。', { name })}</p>
  <Foot {why}><Btn kind="quiet" disabled={busy} onclick={() => choose('shared')}>{t('服务器账号')}</Btn><Btn kind="main" {busy} busyText={t('正在保存…')} onclick={() => choose('own')}>{t('自己的账号')}</Btn></Foot>
{:else}
  <form {onsubmit}>
    {#if !flow}
      {#if ways.length > 1}<div class="lk-fr far"><span>{t('添加方式')}</span><Seg options={[{ value: 'login', label: t('官方登录') }, { value: 'token', label: tokenLabel }].filter((o) => ways.includes(o.value))} value={way} label={t('添加方式')} onchange={(v) => { way = v; why = ''; }} /></div>{/if}
      {#if !renew}<Field label={t('名称')} bind:value={label} placeholder={t('例如：主账号')} focus={!cx.touch} />{/if}
      {#if way === 'token'}<Field label={tokenField} type="password" bind:value={token} bad={why} oninput={() => (why = '')} placeholder={tokenPlaceholder} /><p class="lk-hint say">{tokenHint}</p>
      {:else}<p class="lk-hint say">{how}</p>{/if}
    {:else if step === 'waiting' && mine.code}
      <ol class="steps"><li><span>{t('复制验证码')} <b>{mine.code}</b></span><Act onclick={async () => { copied = await copyText(mine.code); }}>{copied ? t('已复制') : t('复制')}</Act></li>
        <li><span>{t('在浏览器中打开验证页面，登录后输入验证码')}</span><Btn onclick={() => openExternalUrl(mine.url)}>{t('打开验证页面')}</Btn></li></ol>
      <p class="lk-hint say wait" role="status">{t('正在等待授权，完成后将自动继续。')}</p>
    {:else if step === 'waiting'}
      <ol class="steps"><li><span>{t('在浏览器中打开授权页面，登录并同意授权')}</span><Btn onclick={() => openExternalUrl(mine.url)}>{t('打开授权页面')}</Btn></li><li><span>{t('复制页面显示的授权码，粘贴到下方')}</span></li></ol>
      <Field label={t('授权码')} bind:value={code} bad={why} oninput={() => (why = '')} focus={!cx.touch} />
    {:else}<p class="lk-hint say wait" role="status">{step === 'checking' ? t('正在验证授权码…') : t('正在打开官方登录…')}</p>{/if}
    <p class="lk-hint priv">{ownPrivacy()}</p>
    <Foot {why}><Btn kind="quiet" onclick={() => onclose?.()}>{t('取消')}</Btn>
      {#if way === 'token' && !flow}<Btn type="submit" kind="main" {busy} busyText={t('正在保存…')}>{renew ? t('保存') : t('添加')}</Btn>
      {:else if step === 'waiting' && mine.code}<!-- 官方程序自己等着，这边没有要点的 -->
      {:else if step === 'waiting'}<Btn type="submit" kind="main" {busy} busyText={t('正在验证…')}>{t('完成登录')}</Btn>
      {:else}<Btn type="submit" kind="main" busy={busy || !!flow} busyText={t('正在处理…')}>{t('开始登录')}</Btn>{/if}
    </Foot>
  </form>
{/if}

<style>
  .far { justify-content: space-between; }
  .say, .priv { border-top: 1px solid var(--lk-line); padding: 12px 0 !important; }
  .priv { color: var(--lk-ink3); }
  .steps { margin: 0; padding: 4px 0 0; list-style: none; counter-reset: s; }
  .steps li { counter-increment: s; display: flex; align-items: center; gap: 12px; min-height: 44px; border-top: 1px solid var(--lk-line); font-size: 14px; line-height: 20px; color: var(--lk-ink); }
  .steps li::before { content: counter(s); flex: none; width: 14px; color: var(--lk-ink3); font-variant-numeric: tabular-nums; }
  .steps li span { flex: 1; min-width: 0; padding: 8px 0; }
  /* 要对着另一块屏幕敲的一串：放大、等宽 */
  .steps b { display: block; font: 500 24px/34px var(--lk-mono); letter-spacing: .06em; user-select: text; }
</style>
