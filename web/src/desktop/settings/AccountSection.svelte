<script>
  // 桌面设置 › 账户。已登录：头部（头像、名字、身份 · 服务器）+「用量 / 账户」两个视图——
  //   用量 = 四个分页合在一起的 token 统计（components/usage/UsageView，两套外壳共用）；
  //   账户 = 个人信息（头像、名字、登录名、密码）、这台设备上的账号、服务器（只有 App 里能切）、成员的管理员可见性、退出登录。
  // 没登录时是登录 / 注册 / 令牌 / 扫码。状态在外壳创建的控制器里（./ctx.js 的 useDesk），个人信息与服务器那两组的状态
  // 在 lib/settings/profileEditor.svelte.js（手机设置共用）。样式是同一套 kit.css。
  import { useDesk, PERSON } from './ctx.js';
  import AdminAccessSection from './AdminAccessSection.svelte';
  import DButton from '../kit/DButton.svelte';
  import DField from '../kit/DField.svelte';
  import DGroup from '../kit/DGroup.svelte';
  import DRow from '../kit/DRow.svelte';
  import DSegmented from '../kit/DSegmented.svelte';
  import Avatar from '../../components/account/Avatar.svelte';
  import AvatarCrop from '../../components/account/AvatarCrop.svelte';
  import UsageView from '../../components/usage/UsageView.svelte';
  import { shownName } from '../../lib/profile.svelte.js';
  import { serverInitial } from '../../lib/accountServer.js';
  import { canSwitchServers } from '../../lib/serverProfiles.js';
  import { createProfileEditor } from '../../lib/settings/profileEditor.svelte.js';
  import { extAuth, startExtLogin } from '../../lib/authProviders.svelte.js';
  import { me, ui } from '../../lib/state.svelte.js';
  import { t, tc } from '../../lib/i18n.js';

  const D = useDesk();
  const { acc } = D;
  const P = createProfileEditor();
  const dark = $derived(ui.theme !== 'light');
  let view = $state('usage');
  const name = $derived(shownName());
  const appServers = canSwitchServers();
  const srv = $derived(P.servers.cur);
  // 右边一列（服务器 / 管理员可见性）都没有时，账号那一列独占整行
  const twoCols = $derived(appServers || me.kind === 'user');
  // 改名那一行：出现时把光标放进输入框，Esc 取消
  function nameField(node) {
    queueMicrotask(() => node.querySelector('input')?.focus());
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); P.cancelName(); } };
    node.addEventListener('keydown', key);
    return { destroy() { node.removeEventListener('keydown', key); } };
  }
  // 设置搜索跳过来：个人信息 / 管理员可见性在「账户」视图，用量在「用量」视图
  $effect(() => { if (D.fl('profile') || D.fl('admin-access')) view = 'account'; else if (D.fl('usage')) view = 'usage'; });
</script>
{#snippet ava(cls = '')}
  <span class="ava {cls}" class:none={me.kind === 'none'}>{#if me.kind !== 'none'}{acc.initial}{:else}{@html PERSON}{/if}</span>
{/snippet}

<!-- 这台设备上保存着登录的账号：当前这个标「当前」，别的号「切换」/「移除」（移除 = 在服务端退出那张会话） -->
{#snippet acctRows()}
  {#each acc.accts as a (a.key)}
    <div class="drow arow">
      <Avatar name={a.name || a.user} src={a.avatar} size={28} {dark} />
      <span class="txt"><span class="t">{a.name || a.user}</span><span class="s">{a.name && a.name !== a.user ? a.user + ' · ' : ''}{acc.acctRole(a)}</span></span>
      <span class="trl">
        {#if a.current}<span class="cur-on">{t('当前')}</span>
        {:else}
          <span class="hov"><DButton size="sm" variant="ghost" disabled={!!acc.switching} onclick={() => acc.dropAcct(a)}>{t('移除')}</DButton></span>
          <DButton size="sm" variant="secondary" disabled={!!acc.switching} onclick={() => acc.doSwitch(a)}>{acc.switching === a.key ? t('正在切换…') : t('切换')}</DButton>
        {/if}
      </span>
    </div>
  {/each}
{/snippet}

{#if me.kind !== 'none'}
  <div class="acw">
    <header class="ahd">
      <button class="avbtn" type="button" title={t('更换头像')} aria-label={t('更换头像')} onclick={P.pickAvatar}>
        <Avatar {name} src={me.avatar} size={52} {dark} />
        <span class="cam" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M5.6 3.6 6.5 2.4h3l.9 1.2h1.9A1.7 1.7 0 0 1 14 5.3v6.1a1.7 1.7 0 0 1-1.7 1.7H3.7A1.7 1.7 0 0 1 2 11.4V5.3a1.7 1.7 0 0 1 1.7-1.7z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><circle cx="8" cy="8.2" r="2.4" fill="none" stroke="currentColor" stroke-width="1.3"/></svg></span>
      </button>
      <div class="who">
        <h2>{name}</h2>
        <p><span>{acc.roleLabel}</span>{#if srv.name}<i class="vbar" aria-hidden="true"></i><span class="srv">{#if srv.color}<i class="sdot" style:background={srv.color}></i>{/if}{srv.name}</span>{/if}</p>
      </div>
      <div class="vseg"><DSegmented options={[{ value: 'usage', label: t('用量') }, { value: 'account', label: t('账户') }]} bind:value={view} /></div>
    </header>

    {#if view === 'usage'}
      <UsageView variant="desk" {dark} />
    {:else}
      <DGroup label={t('个人信息')} foot={P.avatarErr}>
        <div class="drow">
          <span class="txt"><span class="t">{t('头像')}</span></span>
          <span class="trl">
            {#if me.avatar}<span class="hov"><DButton size="sm" variant="ghost" disabled={P.avatarBusy} onclick={P.removeAvatar}>{t('移除')}</DButton></span>{/if}
            <DButton size="sm" variant="secondary" onclick={P.pickAvatar}>{me.avatar ? t('更换') : t('上传')}</DButton>
            <Avatar {name} src={me.avatar} size={30} {dark} />
          </span>
        </div>
        {#if P.nameForm}
          <form class="drow nform" use:nameField onsubmit={P.saveName}>
            <span class="txt"><span class="t">{t('名称')}</span>{#if P.nameForm.err}<span class="s bad">{P.nameForm.err}</span>{/if}</span>
            <span class="trl">
              <DField bind:value={P.nameForm.value} placeholder={me.user || 'Admin'} width="200px" />
              <DButton size="sm" variant="ghost" onclick={P.cancelName}>{t('取消')}</DButton>
              <DButton size="sm" variant="primary" type="submit" disabled={P.nameForm.busy}>{P.nameForm.busy ? t('保存中…') : t('保存')}</DButton>
            </span>
          </form>
        {:else}
          <DRow title={t('名称')} onclick={P.editName}>
            {#snippet trailing()}<span class="qv">{name}</span>{/snippet}
          </DRow>
        {/if}
        {#if me.kind === 'user'}
          <DRow title={t('登录名')}>{#snippet trailing()}<span class="qv sel">{me.user}</span>{/snippet}</DRow>
          {#if acc.pwForm}
            <form class="lform" onsubmit={acc.savePw}>
              {#if acc.pwForm.err}<p class="err">{acc.pwForm.err}</p>{/if}
              <DField bind:value={acc.pwForm.old} placeholder={t('原密码')} type="password" width="100%" />
              <DField bind:value={acc.pwForm.next} placeholder={t('新密码（至少 8 位）')} type="password" width="100%" />
              <DField bind:value={acc.pwForm.again} placeholder={t('确认新密码')} type="password" width="100%" />
              <div class="lacts">
                <span class="sp"></span>
                <DButton variant="ghost" onclick={() => { acc.pwForm = null; }}>{t('取消')}</DButton>
                <DButton variant="primary" type="submit" disabled={acc.pwForm.busy}>{acc.pwForm.busy ? t('保存中…') : t('保存')}</DButton>
              </div>
            </form>
          {:else}
            <DRow title={t('修改密码')} sub={acc.pwOk ? t('已修改，其他设备需使用新密码重新登录') : ''} onclick={() => { acc.pwOk = false; acc.pwForm = { old: '', next: '', again: '', busy: false, err: '' }; }} />
          {/if}
        {/if}
      </DGroup>

      <div class="cols" class:one={!twoCols}>
        <div class="col">
          <DGroup label={t('账号')} foot={acc.acctErr}>
            {@render acctRows()}
            <DRow title={t('添加账号')} chevron={false} onclick={acc.addSignIn} />
          </DGroup>
          <DGroup>
            <DRow title={t('退出登录')} danger chevron={false} onclick={() => { acc.logoutAsk = 'logout'; }} />
          </DGroup>
        </div>
        {#if twoCols}
          <div class="col">
            {#if appServers}
              <DGroup label={t('服务器')}>
                {#each [srv, ...P.servers.others] as s (s.id || 'cur')}
                  <div class="drow arow">
                    <span class="stile" aria-hidden="true">{serverInitial(s.name)}{#if s.color}<i style:background={s.color}></i>{/if}</span>
                    <span class="txt"><span class="t">{s.name}</span><span class="s">{s.host}</span></span>
                    <span class="trl">
                      {#if s === srv}<span class="cur-on">{t('当前')}</span>
                      {:else}
                        <span class="hov" class:keep={P.dropAsk === s.id}><DButton size="sm" variant={P.dropAsk === s.id ? 'danger' : 'ghost'} onclick={() => P.dropServer(s.id)}>{P.dropAsk === s.id ? t('确认移除') : t('移除')}</DButton></span>
                        <DButton size="sm" variant="secondary" onclick={() => P.goServer(s.id)}>{t('切换')}</DButton>
                      {/if}
                    </span>
                  </div>
                {/each}
                <DRow title={t('添加服务器')} chevron={false} onclick={P.addServer} />
              </DGroup>
            {/if}
            {#if me.kind === 'user'}<AdminAccessSection highlight={D.fl('admin-access')} />{/if}
          </div>
        {/if}
      </div>
    {/if}
  </div>
  <input class="file" type="file" accept="image/*" tabindex="-1" aria-hidden="true" use:P.bindInput onchange={P.onFile} />
  {#if P.cropFile}<AvatarCrop file={P.cropFile} {dark} busy={P.cropBusy} error={P.cropErr} onDone={P.useCrop} onCancel={P.cancelCrop} />{/if}
{:else}
  <div class="hero">
    {@render ava('xl')}
    <h2>{acc.mode === 'qr' ? t('扫码登录') : acc.mode === 'register' ? t('注册新账号') : acc.mode === 'token' ? t('管理员令牌') : t('登录 The Bridge')}</h2>
    {#if acc.mode === 'qr'}<p>{t('在手机上打开 The Bridge，然后在账户卡片或账户菜单中点击「扫码登录网页版」。')}</p>{/if}
  </div>
  {#if acc.mode === 'login' && acc.accts.length}
    <DGroup label={t('此设备上的账号')} foot={acc.acctErr}>{@render acctRows()}</DGroup>
  {/if}
  <div class="lwrap">
    {#if acc.mode === 'qr'}
      <div class="qrpane">
        <div class="qrbox" class:dim={acc.pair.status !== 'pending'}>
          {#if acc.pair.svg}{@html acc.pair.svg}{/if}
          {#if acc.pair.status !== 'pending'}
            <button class="qrov" onclick={() => acc.pairCtl?.refresh()} disabled={acc.pair.status === 'loading' || acc.pair.status === 'idle' || acc.pair.status === 'approved' || acc.pair.status === 'scanned'}>{acc.pairMsg}</button>
          {/if}
        </div>
        <DButton variant="ghost" onclick={() => { acc.mode = 'login'; acc.lgErr = ''; }}>{t('账号密码登录')}</DButton>
      </div>
    {:else}
      <form class="lform card" onsubmit={acc.submitAuth}>
        {#if acc.mode === 'token'}
          <DField bind:value={acc.lgTok} placeholder={t('访问令牌')} type="password" width="100%" />
        {:else}
          <DField bind:value={acc.lgUser} placeholder={acc.mode === 'register' ? t('账号（2–32 位字母/数字/_/-）') : tc('settings', '账号')} width="100%" />
          <DField bind:value={acc.lgPass} placeholder={acc.mode === 'register' ? t('密码（至少 8 位）') : t('密码')} type="password" width="100%" />
          {#if acc.mode === 'register'}
            <DField bind:value={acc.lgPass2} placeholder={t('确认密码')} type="password" width="100%" />
            <DField bind:value={acc.lgInvite} placeholder={t('邀请码')} width="100%" />
          {/if}
        {/if}
        {#if acc.lgErr}<p class="err">{acc.lgErr}</p>{/if}
        <button class="go" type="submit" disabled={acc.lgBusy}>{acc.lgBusy ? t('请稍候…') : acc.mode === 'register' ? t('注册') : t('登录')}</button>
      </form>
      {#if acc.mode === 'login' && extAuth.list.length}
        <div class="extl">
          {#each extAuth.list as p (p.key)}
            <button class="extb" onclick={() => startExtLogin(p.key)}>{#if p.icon}<img src={p.icon} alt="" />{/if}<span>{t('使用 {name} 登录', { name: p.label })}</span></button>
          {/each}
        </div>
      {/if}
      <div class="alts">
        {#if acc.mode === 'login'}
          <button onclick={() => { acc.mode = 'qr'; acc.lgErr = ''; }}>{t('扫码登录')}</button>
          {#if me.features?.register !== false}<button onclick={() => { acc.mode = 'register'; acc.lgErr = ''; }}>{t('注册新账号')}</button>{/if}
          <button onclick={() => { acc.mode = 'token'; acc.lgErr = ''; }}>{t('使用访问令牌登录')}</button>
        {:else}
          <button onclick={() => { acc.mode = 'login'; acc.lgErr = ''; }}>{t('返回登录')}</button>
        {/if}
      </div>
    {/if}
  </div>
{/if}

<style>
  @import './kit.css';
  /* 头部：头像（点了换头像）· 名字与「身份 | 服务器」· 右边切视图 */
  .ahd { display: flex; align-items: center; gap: 14px; margin: 4px 0 24px; }
  .avbtn { position: relative; flex: none; border-radius: 50%; padding: 0; }
  .avbtn:focus-visible { outline: none; box-shadow: var(--dsk-focus); }
  .cam { position: absolute; inset: 0; border-radius: 50%; display: flex; align-items: center; justify-content: center; background: rgba(0, 0, 0, .42); color: #fff; opacity: 0; transition: opacity var(--dsk-t-fast) ease; }
  .cam svg { width: 20px; height: 20px; }
  .avbtn:hover .cam, .avbtn:focus-visible .cam { opacity: 1; }
  .who { flex: 1; min-width: 0; }
  .who h2 { font-family: var(--font-brand-serif), Georgia, "Songti SC", serif; font-size: 22px; line-height: 28px; font-weight: 500; letter-spacing: -.01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .who p { display: flex; align-items: center; gap: 8px; margin-top: 1px; font-size: var(--dsk-fs-sm); color: var(--dsk-ink-3); white-space: nowrap; min-width: 0; }
  .vbar { width: 1px; height: 10px; background: var(--dsk-line-strong); flex: none; }
  .srv { display: inline-flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .sdot { width: 6px; height: 6px; border-radius: 50%; flex: none; }
  .vseg { flex: none; width: 150px; }

  /* 自己画的行（账号、服务器、头像、改名）：尺寸同 DRow，分隔线由 DGroup 统一画 */
  .drow { display: flex; align-items: center; gap: var(--dsk-s3); width: 100%; min-height: var(--dsk-row-h); padding: var(--dsk-s2) var(--dsk-s3); font-family: var(--dsk-font); color: var(--dsk-ink); }
  .txt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .txt .t { font-size: var(--dsk-fs-body); line-height: 1.35; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .txt .s { font-size: var(--dsk-fs-sm); line-height: 1.35; color: var(--dsk-ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .txt .s.bad { color: var(--dsk-crit); }
  .trl { flex: none; display: inline-flex; align-items: center; gap: var(--dsk-s2); color: var(--dsk-ink-2); font-size: var(--dsk-fs-ui); }
  .cur-on { display: inline-flex; align-items: center; gap: 5px; font-size: var(--dsk-fs-sm); color: var(--dsk-ink-2); }
  .cur-on::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--dsk-ok); }
  /* 次要动作（移除）悬停才出；等确认时一直亮着 */
  .hov { opacity: 0; transition: opacity var(--dsk-t-fast) ease; }
  .drow:hover .hov, .drow:focus-within .hov, .hov.keep { opacity: 1; }
  .stile { position: relative; width: 28px; height: 28px; border-radius: 8px; flex: none; display: inline-flex; align-items: center; justify-content: center; background: var(--sd-tile); font-size: 13px; font-weight: 600; color: var(--dsk-ink-2); }
  .stile i { position: absolute; right: -2px; bottom: -2px; width: 9px; height: 9px; border-radius: 50%; box-shadow: 0 0 0 2px var(--dsk-panel); }
  .qv.sel { user-select: text; }
  .nform { flex-wrap: wrap; }
  .cols { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 0 22px; align-items: start; }
  .cols.one { grid-template-columns: minmax(0, 1fr); }
  .col { min-width: 0; }
  .file { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
  @media (max-width: 900px) { .cols { grid-template-columns: minmax(0, 1fr); } .vseg { width: 132px; } }
</style>
