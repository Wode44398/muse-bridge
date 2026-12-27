<script>
  // 设置 › 账户（iOS 外壳，已登录时）：头图（头像点了换头像、名字、身份 · 服务器）+「用量 / 账户」两个视图。
  //   用量 = 四个分页合在一起的 token 统计（components/usage/UsageView，两套外壳共用）；
  //   账户 = 个人信息（头像、名字、登录名、密码）、这台设备上的账号、服务器（只有 App 里能切）、成员的管理员可见性、退出登录。
  // 没登录时这一页是登录页，在 RootPages 里。改名表单页、退出确认、改密码表单页在 SettingsDialogs（挂在外壳根上）。
  import { getContext } from 'svelte';
  import { useSettings, hasCjk } from './ctx.js';
  import Segmented from '../../ios27/Segmented.svelte';
  import Sym from '../../ios27/Sym.svelte';
  import Toggle from '../../ios27/Toggle.svelte';
  import Avatar from '../../account/Avatar.svelte';
  import AvatarCrop from '../../account/AvatarCrop.svelte';
  import UsageView from '../../usage/UsageView.svelte';
  import { accessDisclosure, accessItems, logLine } from '../../../lib/adminAccess.js';
  import { canSwitchServers } from '../../../lib/serverProfiles.js';
  import { serverInitial } from '../../../lib/accountServer.js';
  import { shownName } from '../../../lib/profile.svelte.js';
  import { me } from '../../../lib/state.svelte.js';
  import { t } from '../../../lib/i18n.js';

  const S = useSettings();
  const { acc, prof: P } = S;
  const ios = getContext('ios27');
  const dark = $derived(!!ios?.dark);
  let view = $state('usage');
  const name = $derived(shownName());
  const srv = $derived(P.servers.cur);
  const appServers = canSwitchServers();
  const role = (a) => (a.kind === 'admin' ? t('管理员') : a.tier === 'pro' ? t('完全信任用户') : t('普通用户'));
</script>
{#snippet chev()}<Sym name="chevron.right" weight={600} size={13} class="chev" />{/snippet}
{#snippet check()}<Sym name="checkmark" weight={600} size={15} class="ck" />{/snippet}
{#snippet ghead(text)}<h2 class="ghead">{text}</h2>{/snippet}

<div class="hero">
  <button class="avbtn" type="button" aria-label={t('更换头像')} onclick={P.pickAvatar}>
    <Avatar {name} src={me.avatar} size={84} {dark} />
    <span class="cam" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M5.6 3.6 6.5 2.4h3l.9 1.2h1.9A1.7 1.7 0 0 1 14 5.3v6.1a1.7 1.7 0 0 1-1.7 1.7H3.7A1.7 1.7 0 0 1 2 11.4V5.3a1.7 1.7 0 0 1 1.7-1.7z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><circle cx="8" cy="8.2" r="2.4" fill="none" stroke="currentColor" stroke-width="1.4"/></svg></span>
  </button>
  <div class="hero-name" class:cjk={hasCjk(name)}>{name}</div>
  <div class="hero-sub srvline"><span>{acc.roleLabel}</span>{#if srv.name}<i class="vbar" aria-hidden="true"></i>{#if srv.color}<i class="sdot" style:background={srv.color} aria-hidden="true"></i>{/if}<span class="srv">{srv.name}</span>{/if}</div>
</div>
{#if acc.portal}
  <div class="ig">
    <button class="r" type="button" onclick={acc.returnToPortal}>
      <span class="r-main"><span class="r-tx accent">{t('返回成员门户')}</span>{@render chev()}</span>
    </button>
  </div>
{/if}
<div class="vseg"><Segmented options={[{ value: 'usage', label: t('用量') }, { value: 'account', label: t('账户') }]} value={view} onchange={(v) => (view = v)} label={t('账户')} /></div>

{#if view === 'usage'}
  <UsageView variant="ios" {dark} />
{:else}
  {@render ghead(t('个人信息'))}
  <div class="ig">
    <button class="r" type="button" onclick={P.pickAvatar}>
      <span class="r-main"><span class="r-tx">{t('头像')}</span><Avatar {name} src={me.avatar} size={32} {dark} />{@render chev()}</span>
    </button>
    {#if me.avatar}
      <button class="r" type="button" disabled={P.avatarBusy} onclick={P.removeAvatar}>
        <span class="r-main"><span class="r-tx red">{t('移除头像')}</span></span>
      </button>
    {/if}
    <button class="r" type="button" onclick={P.editName}>
      <span class="r-main"><span class="r-tx">{t('名称')}</span><span class="r-d">{name}</span>{@render chev()}</span>
    </button>
    {#if me.kind === 'user'}
      <div class="r"><span class="r-main"><span class="r-tx">{t('登录名')}</span><span class="r-d sel">{me.user}</span></span></div>
      <button class="r" type="button" onclick={() => { acc.pwDone = false; acc.pw = { old: '', next: '', again: '', busy: false, err: '' }; }}>
        <span class="r-main"><span class="r-tx">{t('修改密码')}{#if acc.pwDone}<span class="r-sub">{t('已修改，其他设备需使用新密码重新登录')}</span>{/if}</span>{@render chev()}</span>
      </button>
    {/if}
  </div>
  {#if P.avatarErr}<p class="gfoot err">{P.avatarErr}</p>{/if}

  {@render ghead(t('账号'))}
  <div class="ig">
    {#each acc.accts as a (a.key)}
      <div class="r recent" class:sel={a.current}>
        <button class="rc-pick" type="button" onclick={() => acc.doSwitch(a)} disabled={a.current || !!acc.switching}>
          <Avatar name={a.name || a.user} src={a.avatar} size={32} {dark} />
          <span class="r-main"><span class="r-tx">{a.name || a.user}<span class="r-sub">{a.name && a.name !== a.user ? a.user + ' · ' : ''}{role(a)}</span></span>
            {#if acc.switching === a.key}<span class="r-d">{t('正在切换…')}</span>{/if}</span>
        </button>
        {#if a.current}
          <span class="rc-x" aria-label={t('当前账号')}>{@render check()}</span>
        {:else}
          <button class="rc-x" type="button" onclick={() => acc.dropAcct(a)} disabled={!!acc.switching} aria-label={t('从此设备移除 {name}', { name: a.name || a.user })}><Sym name="xmark" weight={500} size={13} /></button>
        {/if}
      </div>
    {/each}
    <button class="r" type="button" onclick={acc.addSignIn} disabled={!!acc.switching}>
      <span class="r-main"><span class="r-tx accent">{t('添加账号')}</span></span>
    </button>
  </div>
  {#if acc.acctErr}<p class="gfoot err">{acc.acctErr}</p>{/if}

  {#if appServers}
    {@render ghead(t('服务器'))}
    <div class="ig">
      {#each [srv, ...P.servers.others] as s (s.id || 'cur')}
        <div class="r recent" class:sel={s === srv}>
          <button class="rc-pick" type="button" onclick={() => P.goServer(s.id)} disabled={s === srv}>
            <span class="stile" aria-hidden="true">{serverInitial(s.name)}{#if s.color}<i style:background={s.color}></i>{/if}</span>
            <span class="r-main"><span class="r-tx">{s.name}<span class="r-sub">{s.host}</span></span>
              {#if P.dropAsk === s.id}<span class="r-d err">{t('再次点击移除')}</span>{/if}</span>
          </button>
          {#if s === srv}
            <span class="rc-x" aria-label={t('当前服务器')}>{@render check()}</span>
          {:else}
            <button class="rc-x" class:arm={P.dropAsk === s.id} type="button" onclick={() => P.dropServer(s.id)} aria-label={t('从此设备移除 {name}', { name: s.name })}><Sym name="xmark" weight={500} size={13} /></button>
          {/if}
        </div>
      {/each}
      <button class="r" type="button" onclick={P.addServer}>
        <span class="r-main"><span class="r-tx accent">{t('添加服务器')}</span></span>
      </button>
    </div>
  {/if}

  {#if me.kind === 'user' && acc.aa}
    {@render ghead(t('管理员可见性'))}
    <div class="ig">
      {#each accessItems() as it (it.key)}
        <div class="r"><span class="r-main"><span class="r-tx">{it.title}<span class="r-sub">{it.sub}</span></span>
          <Toggle checked={!!acc.aa.consents[it.key]} onchange={() => acc.toggleAa(it.key)} label={it.title} /></span></div>
      {/each}
    </div>
    <p class="gfoot">{accessDisclosure()}</p>
    {#if acc.aa.log?.length}
      {@render ghead(t('管理员访问记录'))}
      <div class="ig">
        {#each acc.aa.log.slice(0, 10) as e, i (e.at + e.action + i)}
          <div class="r"><span class="r-main"><span class="r-tx">{logLine(e)}<span class="r-sub">{new Date(e.at).toLocaleString()}</span></span></span></div>
        {/each}
      </div>
    {/if}
  {/if}

  <div class="ig">
    <button class="r" type="button" onclick={() => (acc.acctAsk = 'logout')}>
      <span class="r-main center"><span class="r-tx red">{t('退出登录')}</span></span>
    </button>
  </div>
{/if}

<input class="file" type="file" accept="image/*" tabindex="-1" aria-hidden="true" use:P.bindInput onchange={P.onFile} />
{#if P.cropFile}<AvatarCrop file={P.cropFile} {dark} busy={P.cropBusy} error={P.cropErr} onDone={P.useCrop} onCancel={P.cancelCrop} />{/if}

<style>
  @import './kit.css';
  .hero { padding-bottom: 20px; }
  .avbtn { position: relative; border: 0; padding: 0; background: none; border-radius: 50%; cursor: pointer; -webkit-tap-highlight-color: transparent; }
  .avbtn:active { opacity: .85; }
  /* 相机角标：触屏没有悬停，换头像的入口要一直看得见 */
  .cam { position: absolute; right: -2px; bottom: -2px; width: 28px; height: 28px; border-radius: 50%; display: flex; align-items: center; justify-content: center;
    background: var(--i-card); color: var(--i-label); box-shadow: 0 0 0 2.5px var(--i-bg), 0 1px 4px rgba(0, 0, 0, .18); }
  .cam svg { width: 15px; height: 15px; }
  .srvline { display: flex; align-items: center; justify-content: center; gap: 8px; }
  .vbar { width: 1px; height: 10px; background: var(--i-label4); flex: none; }
  .srv { display: inline-flex; align-items: center; gap: 6px; }
  .sdot { width: 6px; height: 6px; border-radius: 50%; flex: none; }
  .vseg { margin: 0 0 22px; }
  .stile { position: relative; width: 32px; height: 32px; border-radius: 9px; flex: none; display: inline-flex; align-items: center; justify-content: center;
    background: var(--i-tile); color: var(--i-label2); font-size: 14px; font-weight: 600; }
  .stile i { position: absolute; right: -2px; bottom: -2px; width: 10px; height: 10px; border-radius: 50%; box-shadow: 0 0 0 2px var(--i-card); }
  .rc-x.arm { color: var(--i-red); }
  .file { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
</style>
