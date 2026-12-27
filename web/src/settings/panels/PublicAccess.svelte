<script>
  // 公网访问的方式：关闭、临时地址、Cloudflare 隧道、自有域名。换方式和填参数是一张表，点了主按钮才提交；要关掉或换掉正在用的先问。
  // 令牌只往服务器写，从不回显，只说存过没有。正经由它连着时服务器回 409，原话写在按钮旁边。
  import { t, tc } from '../../lib/i18n.js';
  import { ui } from '../../lib/state.svelte.js';
  import { showToast } from '../../lib/toast.svelte.js';
  import { Ask, Btn, ChoiceRow, TextRow, useLook, usePage } from '../ui.js';
  import network, { postAccess } from '../adapters/network.svelte.js';
  import { modeName, tunnelMode } from '../state/networkView.js';
  import { overview, publicAccess } from '../state/server.svelte.js';
  import { useShell } from '../shell/ctx.js';
  const { page } = useShell(), lk = useLook(), pg = usePage();

  const pa = $derived(publicAccess.value), mode = $derived(pa?.mode || 'off'), port = $derived(pa?.port || overview.value?.phonePort || 8787), saved = $derived(pa?.configuredUrl || '');
  let pick = $state(''), token = $state(''), url = $state(/** @type {string | null} */ (null)), busy = $state(false), why = $state(''), ask = $state.raw(/** @type {any} */ (null));
  const sel = $derived(pick || mode), address = $derived(url ?? saved), dead = $derived(ui.offline || publicAccess.load === 'stale');
  const dirty = $derived(!!pick || !!token.trim() || (url !== null && url.trim() !== saved));
  const OPTIONS = $derived(['off', 'quick', 'token', 'manual'].map((value) => ({ value, label: modeName(value) })));

  const HOW = $derived({
    quick: t('无需注册即可获得 https://….trycloudflare.com 地址，仅适合试用：服务器或隧道每次重启都会更换地址，已连接的手机 App 将自动更新，网页与分享链接需手动修改；Cloudflare 不保证其可用性。长期使用请改用自有域名。'),
    token: t('使用托管在 Cloudflare 的域名，地址固定。在 Cloudflare 控制台 Zero Trust → Networks → Tunnels 中新建隧道，将令牌粘贴到下方；再为该隧道添加 Public Hostname，服务填写 http://localhost:{port}。', { port }),
    manual: t('适用于已通过 Nginx、Caddy 等反向代理将域名转发到此服务器 {port} 端口的情况（需支持长连接）。此处仅记录公网地址，用于生成分享链接和扫码登录，并定期检查可访问性。', { port }),
  });
  const verb = $derived(sel === 'off' ? t('关闭公网访问') : sel === 'quick' ? t('开启临时地址') : sel === 'token' ? t('保存并连接') : t('保存'));

  function drop() { pick = ''; token = ''; url = null; why = ''; }
  function wrong() {
    if (sel === 'token' && !token.trim() && !pa?.hasToken) return t('请先粘贴隧道令牌');
    return sel === 'manual' && !address.trim() ? t('请先填写公网地址') : '';
  }
  /** 关掉、换掉正在对外的那条：先说清楚会怎样 */
  function doubt() {
    if (sel === 'off') return { q: t('关闭公网访问？'), t: t('关闭后，仅可在此服务器上或同一局域网内访问；通过此地址连接的手机与网页将断开。'), yes: tc('public-access-confirm', '关闭'), red: true };
    return sel !== mode && tunnelMode(mode) && pa?.url ? { q: t('切换公网访问方式？'), t: t('当前地址 {url} 将停用，需同步修改手机 App 中的服务器地址。', { url: pa.url }), yes: t('切换') } : null;
  }
  async function send() {
    const next = sel, body = /** @type {any} */ ({ mode: next });
    if (next === 'token') { if (token.trim()) body.token = token.trim(); body.url = address.trim(); }
    if (next === 'manual') body.url = address.trim();
    busy = true; why = '';
    try { await postAccess(body); drop(); if (next === 'off') showToast(t('已关闭公网访问')); return true; }
    catch (e) { why = network.explain(e); return false; }
    finally { busy = false; }
  }
  /** 问过才发。回真：已经生效 @returns {Promise<boolean>} */
  function save() {
    if (busy || (why = wrong())) return Promise.resolve(false);
    const q = doubt();
    if (!q) return send();
    return new Promise((done) => {
      let yes = false;
      ask = { ...q, fn: () => { yes = true; send().then(done); } };
      shut = () => { ask = null; queueMicrotask(() => { if (!yes) done(false); }); };
    });
  }
  let shut = () => { ask = null; };
  $effect(() => page?.hold({ dirty: () => dirty && !busy, save, discard: drop }));
</script>

{#if pa}
  <ChoiceRow id="access.mode" label={t('访问方式')} options={OPTIONS} value={sel} as={lk.phone || pg.slim ? 'menu' : 'segment'} disabled={dead || busy} onchange={(v) => { drop(); pick = v === mode ? '' : v; }} />
  {#if HOW[sel]}<p class="lk-hint how">{HOW[sel]}</p>{/if}
  <form onsubmit={(e) => { e.preventDefault(); save(); }}>
    {#if sel === 'token'}<TextRow id="access.token" label={t('隧道令牌')} secret form value={token} width={lk.phone ? 176 : 320} placeholder={pa.hasToken ? t('已保存，留空则不变') : lk.phone ? t('以 eyJ 开头') : t('以 eyJ 开头，也可粘贴完整安装命令')} disabled={dead || busy} onchange={(s) => { token = s; why = ''; }} />{/if}
    {#if sel === 'token' || sel === 'manual'}<TextRow id="access.url" label={t('公网地址')} form value={address} width={lk.phone ? 250 : 320} mode="url" placeholder={sel === 'token' ? t('可选，连接后自动识别') : 'https://bridge.example.com'} disabled={dead || busy} onchange={(s) => { url = s; why = ''; }} />{/if}
    {#if dirty || why}<div class="lk-fa end">{#if why}<span class="lk-why" role="alert">{why}</span>{/if}<Btn kind="quiet" disabled={busy} onclick={drop}>{t('取消')}</Btn><Btn type="submit" kind={sel === 'off' ? 'danger' : 'main'} {busy} busyText={t('处理中…')} disabled={dead}>{verb}</Btn></div>{/if}
  </form>
  <Ask {ask} onclose={() => shut()} />
{/if}

<style>
  .how { padding-bottom: 14px; }
  .end { margin: 10px 0 16px; }
</style>
