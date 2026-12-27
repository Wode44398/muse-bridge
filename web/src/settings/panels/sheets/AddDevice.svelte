<script>
  // 添加设备：二维码加 8 位配对码，另一台设备扫了就以自己的身份登录。打开即领票，关掉就作废还没用的那张；到期自动换。
  // 没有「复制链接」：链接里就是这张票，贴进聊天等于把登录交出去；没有相机的输配对码。状态机在 lib/connectPair.js
  import { onDestroy } from 'svelte';
  import { t, tr } from '../../../lib/i18n.js';
  import { startConnectPresenter } from '../../../lib/connectPair.js';
  import { Btn, Ic } from '../../ui.js';
  import Tile from '../pair/Tile.svelte';

  // 兑换后服务器留 10 分钟可以撤回，按收到的时刻算，留半分钟余量
  const REVOKE_MS = 9.5 * 60_000;
  let st = $state.raw(/** @type {any} */ ({ status: 'loading' })), now = $state(Date.now()), got = $state(0), used = $state(0), busy = $state(false), why = $state('');
  const ctl = startConnectPresenter((u) => { if (u.status === 'pending') got = Date.now(); if (u.status === 'redeemed') used = Date.now(); st = u; why = ''; }, { via: 'settings' });
  const tick = setInterval(() => { now = Date.now(); }, 1000);
  onDestroy(() => { clearInterval(tick); ctl.stop(); });

  const tk = $derived(st.ticket || null), live = $derived(st.status === 'pending');
  const left = $derived(live && tk ? Math.max(0, Math.round((got + (tk.ttl || 180_000) - now) / 1000)) : 0), clock = $derived(`${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`);
  const as = $derived(tk?.as?.kind === 'admin' ? t('以管理员身份登录') : tk?.as?.user ? t('以 {user} 的身份登录', { user: tk.as.user }) : '');
  const host = $derived(String(tk?.origin || '').replace(/^https?:\/\//, ''));
  const canRevoke = $derived(!!st.info?.revocable && now - used < REVOKE_MS);
  const over = $derived(st.status === 'loading' ? t('生成中…') : st.status === 'error' ? t('{error} · 点击刷新', { error: st.error || t('二维码生成失败') }) : st.status === 'revoked' ? t('已撤销 · 点击刷新') : t('二维码已过期 · 点击刷新'));
  async function revoke() {
    if (busy) return;
    busy = true; why = '';
    try { await ctl.revoke(); } catch (e) { why = tr(e?.body?.error) || t('撤销失败'); }
    busy = false;
  }
</script>

<div class="add">
  {#if st.status === 'redeemed'}
    <span class="ok"><Ic n="check" s={40} w={1.6} /></span>
    <p class="big">{t('已连接：{device}', { device: tr(st.info?.device) || t('未知设备') })}</p>
    <p>{[as, st.info?.ip].filter(Boolean).join(' · ')}</p>
    {#if st.info?.revocable && !canRevoke}<p>{tk?.as?.kind === 'admin' ? t('如需撤销该设备的登录，请在「账户 › 已登录的设备」中吊销。') : t('如需撤销该设备的登录，请在「设置 › 账户」中修改密码。修改后，其他设备将全部退出登录。')}</p>{/if}
    {#if why}<p class="lk-err" role="alert">{why}</p>{/if}
    <div class="lk-fa">{#if canRevoke}<Btn kind="quiet" {busy} busyText={t('正在撤销…')} onclick={revoke}>{t('撤销连接')}</Btn>{/if}<Btn kind="main" onclick={() => ctl.refresh()}>{t('连接其他设备')}</Btn></div>
  {:else}
    <Tile svg={tk?.svg || ''} {live} text={over} label={t('登录二维码')} onrefresh={st.status === 'loading' ? null : () => ctl.refresh()} />
    <p>{t('在另一台设备上打开 Bridge 并扫码')}</p>
    <!-- 码不能用时不写数字：还亮着的话有人会照抄，白记一次失败 -->
    <div class="num" aria-label={t('配对码')}>{live && tk ? tk.codeText : '···· ····'}</div>
    <!-- 手动输配对码时还要填地址 -->
    {#if live && host && tk.reachable}<p class="host">{host}</p>{/if}
    {#if live && tk && !tk.reachable}<p class="lk-warn">{t('此服务器仅允许本机访问，其他设备无法连接。请先开启公网访问或允许局域网连接。')}</p>{/if}
    <p class="lk-hint who">{t('请仅使用本人设备扫码，扫码者将以你的身份登录。')}</p>
    <div class="foot"><span>{live ? t('{t} 后刷新', { t: clock }) : '\u00a0'}</span><span>{live ? as : ''}</span></div>
  {/if}
</div>

<style>
  .add { display: grid; justify-items: center; padding-top: 14px; }
  .add p { font-size: 13px; line-height: 18px; color: var(--lk-ink2); text-align: center; text-wrap: balance; word-break: keep-all; overflow-wrap: anywhere; margin-top: 14px; }   /* 只在标点处折行 */
  .ok { color: var(--lk-ok); margin-top: 6px; }
  .add .big { font-size: 15px; line-height: 20px; color: var(--lk-ink); }
  .add .big + p { margin-top: 4px; }
  .num { font: 300 28px/36px var(--lk-num); font-variant-numeric: tabular-nums; letter-spacing: .04em; margin-top: 6px; user-select: text; }
  .add .host { margin-top: 0; user-select: text; }
  .add .who { margin-top: 8px; padding: 0 !important; }
  .add .lk-warn { color: var(--lk-warn); }
  .add .lk-err { color: var(--lk-red); }
  .foot { width: 100%; display: flex; justify-content: space-between; gap: 12px; margin-top: 18px; font-size: 13px; line-height: 18px; color: var(--lk-ink2); font-variant-numeric: tabular-nums; }
  .add .lk-fa { width: 100%; margin-top: 18px; }
</style>
