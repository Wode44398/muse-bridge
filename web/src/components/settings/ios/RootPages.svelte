<script>
  // 设置的根页（账户卡 → 我的设备 → 待办 → 分页卡片 → 插件 → 模型与接入 → 此设备 → 服务器 → 反馈与关于；宽屏时摊成左列导航）、
  // 宽屏的「总览」右栏，及从根页直达的账户、关于（iOS 外壳）。
  // 状态都在外壳创建的控制器里（./ctx.js 的 useSettings），这里只画页面；样式是同一套 kit.css。
  import { useSettings, svgOf, hasCjk } from './ctx.js';
  import ConnectQr from '../../pairing/ConnectQr.svelte';
  import Sym from '../../ios27/Sym.svelte';
  import TextField from '../../ios27/TextField.svelte';
  import Toggle from '../../ios27/Toggle.svelte';
  import { DISTRO } from '../../../lib/distro.js';
  import { accessDisclosure, accessItems, logLine } from '../../../lib/adminAccess.js';
  import { ags } from '../../../lib/agentSettings.svelte.js';
  import { canSwitchServers } from '../../../lib/serverProfiles.js';
  import { extAuth, startExtLogin } from '../../../lib/authProviders.svelte.js';
  import { isOffline } from '../../../lib/server.js';
  import { me, pluginOn, prefs, ui } from '../../../lib/state.svelte.js';
  import { openInstallPermission } from '../../../lib/appUpdate.js';
  import { panelTitle, pluginPanels } from '../../../lib/pluginPanels.svelte.js';
  import { openPagesSection } from '../../../lib/extensionsNav.svelte.js';
  import { t, tc, tr } from '../../../lib/i18n.js';
  import { updateInfo } from '../../../lib/updateStore.svelte.js';
  import { clSeen } from '../../../lib/changelog/seen.svelte.js';
  import { badgeOut } from '../../../lib/changelog/badgeOut.js';
  import { grow, swap } from '../../../lib/arrive.js';
  import { chooseShell, host as shellHost } from '../../../settings/index.js';
  import { hubSummaryText } from '../../../lib/modelHub.svelte.js';
  import { sa } from '../../../lib/serverAdmin.svelte.js';
  import { getContext, untrack } from 'svelte';
  import Meters from './Meters.svelte';
  import AccountPage from './AccountPage.svelte';
  import Avatar from '../../account/Avatar.svelte';
  import Num from './Num.svelte';
  import { splitMiddle } from './midText.js';
  import { collabOn, collabSpaceCount } from '../collab/store.svelte.js';

  let { pid } = $props();
  const S = useSettings();
  const ios = getContext('ios27');
  const { about, acc, ag, dev, fb, nav, phone, up, ov } = S;
  // 行尾放不下整条路径：留最后两级（D:\…\工作\项目），整条在「默认文件夹」页里
  const tailPath = (p) => {
    const s = String(p || ''), sep = s.includes('\\') ? '\\' : '/';
    const parts = s.split(/[\\/]/).filter(Boolean);
    return parts.length > 2 && s.length > 22 ? '…' + sep + parts.slice(-2).join(sep) : s;
  };

  // 宽屏左列的选中底：一块底色跟着滑到选中的那一行（不是每行各自亮灭）。行长出来 / 收起、列表变高时跟着量，不演
  let sideEl = $state();
  let hl = $state(null);
  let hlSnap = $state(true);
  function measure() {
    const el = sideEl?.querySelector('.r.on');
    if (!el) { hl = null; return; }
    const a = sideEl.getBoundingClientRect(), b = el.getBoundingClientRect();
    hl = { y: b.top - a.top, h: b.height };
  }
  $effect(() => {
    if (!sideEl) return;
    nav.cur; S.search.q;
    untrack(measure);
    const ro = new ResizeObserver(() => { hlSnap = true; measure(); requestAnimationFrame(() => { hlSnap = false; }); });
    ro.observe(sideEl);
    return () => ro.disconnect();
  });

  // 应用图标：满版方图（apple-touch-icon），iOS 图标形状由平滑圆角遮罩给
  const appIcon = import.meta.env.BASE_URL + 'icons/apple-touch-icon.png';
</script>
{#snippet chev()}<Sym name="chevron.right" weight={600} size={13} class="chev" />{/snippet}
{#snippet check()}<Sym name="checkmark" weight={600} size={15} class="ck" />{/snippet}
<!-- 行首图标：中性底方格里一枚线稿（不上色块）；agent 行放各自的真品牌标 -->
{#snippet ico(name)}<span class="ri" aria-hidden="true">{@html svgOf(name)}</span>{/snippet}
{#snippet agMark(id)}<span class="ri brand" aria-hidden="true">{#if ag.markSrc(id)}<img src={ag.markSrc(id)} alt="" draggable="false" />{:else}{@html svgOf('orb')}{/if}</span>{/snippet}
<!-- 地址：从中间省略。两段紧挨着写，中间不能有空白 -->
{#snippet mid(text)}{@const p = splitMiddle(text)}<span class="mid"><span class="mid-h">{p[0]}</span>{#if p[1]}<span class="mid-t">{p[1]}</span>{/if}</span>{/snippet}
{#snippet gfoot(text)}<p class="gfoot">{text}</p>{/snippet}
<!-- 这台设备上保存着登录的账号：点一下切换；当前这个打勾；别的号右边 × 从这台设备移除（顺手在服务端退出那张会话） -->
{#snippet acctRows()}
  {#each acc.accts as a (a.key)}
    <div class="r recent" class:sel={a.current}>
      <button class="rc-pick" type="button" onclick={() => acc.doSwitch(a)} disabled={a.current || !!acc.switching}>
        <span class="av sm" aria-hidden="true">{(a.user || '?').charAt(0).toUpperCase()}</span>
        <span class="r-main"><span class="r-tx">{a.user}<span class="r-sub">{a.kind === 'admin' ? t('管理员') : a.tier === 'pro' ? t('完全信任用户') : t('普通用户')}</span></span>
          {#if acc.switching === a.key}<span class="r-d">{t('正在切换…')}</span>{/if}</span>
      </button>
      {#if a.current}
        <span class="rc-x" aria-label={t('当前账号')}>{@render check()}</span>
      {:else}
        <button class="rc-x" type="button" onclick={() => acc.dropAcct(a)} disabled={!!acc.switching} aria-label={t('从此设备移除 {name}', { name: a.user })}><Sym name="xmark" weight={500} size={13} /></button>
      {/if}
    </div>
  {/each}
{/snippet}
{#snippet ghead(text, nvh = false)}<h2 class="ghead" class:nvh={nvh && nav.split}>{text}</h2>{/snippet}
<!-- 「更新日志」行（关于 › 更新组）：有这台设备没看过的版本时写「新 N 版」，看过之后返回时就地收掉 -->
{#snippet logRow()}
  <button class="r" type="button" onclick={() => nav.push('changelog')}>
    <span class="r-main"><span class="r-tx">{t('更新日志')}</span>{#if clSeen.newer}<span class="r-d accent" out:badgeOut><span class="new-dot" aria-hidden="true"></span>{t('新 {n} 版', { n: clSeen.newer })}</span>{/if}{@render chev()}</span>
  </button>
{/snippet}
<!-- 「软件更新」行：根页（带行首图标）与「关于 › 更新」组（组里其余行都没图标，这里也不带）共用一份，
     状态（检查中 / 下载进度环 / 一键更新）是同一个 up.upState，两处看到的永远一致 -->
{#snippet upRow(withIco)}
  <button class="r upr" type="button" onclick={up.onUpClick} disabled={up.upState === 'downloading' || up.upState === 'checking'}>
    {#if withIco}{@render ico('update')}{/if}
    <span class="r-main">
      <span class="r-tx">{t('软件更新')}</span>
      {#if up.upState === 'downloading'}
        <span class="r-d num">{Math.round(up.progress * 100)}%</span><span class="ring" style:--p="{Math.round(up.progress * 360)}deg"></span>
      {:else if up.upState === 'checking'}
        <span class="r-d">{up.upDetail}</span><span class="spin" aria-hidden="true"></span>
      {:else}
        <span class="r-d" class:accent={up.upState === 'installable'} class:err={up.upState === 'error'}>{#if up.upState === 'installable'}<span class="new-dot" aria-hidden="true"></span>{/if}{up.upDetail}</span>
        {@render chev()}
      {/if}
    </span>
  </button>
{/snippet}

{#snippet statusTail(ok)}
  {#if ok}<Sym name="checkmark.circle.fill" weight={400} size={20} class="okmark" />{:else}{@render chev()}{/if}
{/snippet}

<!-- ─────────────── 各页内容 ─────────────── -->
{#snippet avatar(big)}
  {#if me.kind === 'none'}
    <span class="av none" class:big aria-hidden="true">
      <svg viewBox="0 0 24 24"><circle cx="12" cy="9" r="4.2" fill="currentColor" /><path d="M3.8 21.2c.9-4 4.2-6.4 8.2-6.4s7.3 2.4 8.2 6.4" fill="currentColor" /></svg>
    </span>
  {:else}<Avatar name={acc.shownName} src={me.avatar} size={big ? 80 : 50} dark={!!ios?.dark} />{/if}
{/snippet}

{#snippet hit(text)}
  <!-- 搜索结果里把命中的那一段加粗 -->
  {@const q = S.search.q.trim()}
  {@const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1}
  {#if i < 0}{text}{:else}{text.slice(0, i)}<mark>{text.slice(i, i + q.length)}</mark>{text.slice(i + q.length)}{/if}
{/snippet}
<!-- 搜索框：手机在根页大标题下面（点进去大标题收起、出「取消」），宽屏在左列顶上 -->
{#snippet searchBox()}
  <div class="srch" class:on={S.search.active && !nav.split}>
    <label class="srch-box">
      {@html svgOf('search', 1.8)}
      <input type="search" bind:value={S.search.q} placeholder={t('搜索设置')} aria-label={t('搜索设置')} autocomplete="off" spellcheck="false"
        onfocus={() => { if (!nav.split) S.search.start(); }} onkeydown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); S.search.end(); e.currentTarget.blur(); } else if (e.key === 'Enter' && S.search.hits[0]) S.search.go(S.search.hits[0]); }} />
      {#if S.search.q}<button class="srch-x" type="button" aria-label={t('清除')} onclick={() => { S.search.q = ''; }}>{@html svgOf('x', 2.2)}</button>{/if}
    </label>
    <button class="srch-cancel" type="button" tabindex={S.search.active ? 0 : -1} onclick={() => S.search.end()}>{t('取消')}</button>
  </div>
{/snippet}
{#snippet results()}
  {#if S.search.q.trim() && S.search.hits.length}
    <div class="ig res">
      {#each S.search.hits as h, i (h.l + '|' + (h.stack || []).join('/') + '|' + h.k + '|' + i)}
        <button class="r res-in" type="button" style:animation-delay="{Math.min(i, 12) * 14}ms" onclick={() => S.search.go(h)}>
          <span class="r-main"><span class="r-tx"><span>{@render hit(h.l)}</span><span class="r-sub">{[t('设置'), ...h.path].join(' › ')}</span></span></span>
        </button>
      {/each}
    </div>
  {:else if S.search.q.trim()}
    <p class="res-empty">{t('未找到「{q}」', { q: S.search.q.trim() })}</p>
  {/if}
{/snippet}

<!-- 账户卡（手机根页顶上、宽屏左列顶上） -->
{#snippet acctCard()}
  <div class="ig">
    <button class="r acctcard" class:on={nav.cur === 'account'} type="button" data-k="account" onclick={() => nav.go('account')}>
      {@render avatar(false)}
      <span class="r-main">
        {#if me.kind === 'none'}
          <span class="r-tx"><span class="acct-title">{t('登录')}</span></span>
        {:else}
          <span class="r-tx"><span class="acct-title">{acc.shownName}</span><span class="r-sub">{acc.roleLabel}{ov.quotaText ? ' · ' + ov.quotaText : ''}</span></span>
        {/if}
        {@render chev()}
      </span>
    </button>
  </div>
{/snippet}

<!-- 我的设备：账号名下的所有电脑，跟着账号走，所以紧挨账户卡、不放进「此设备」 -->
{#snippet myDevices()}
  {#if dev.devRow}
    <div class="grp" transition:grow>
    <div class="ig">
      <button class="r" class:on={nav.cur === 'devices'} type="button" data-k="devices" onclick={dev.openDevices}>
        {@render ico('localpc')}
        <span class="r-main"><span class="r-tx">{t('我的设备')}</span>{#key dev.dvOnline}<span class="r-d" in:swap>{dev.dvOnline ? t('{n} 台在线', { n: dev.dvOnline }) : ''}</span>{/key}{@render chev()}</span>
      </button>
    </div>
    </div>
  {/if}
{/snippet}

<!-- 待办（只给管理员）：开着、装好了、还没登录 / 没接服务的分页；「继续设置」直接进第一个 -->
{#snippet rootTodo()}
  {#if ov.todo.length}
    <div class="todo" transition:grow>
      <span class="todo-mks">{#each ov.todo.slice(0, 4) as x (x.id)}{#if ag.markSrc(x.id)}<img src={ag.markSrc(x.id)} alt="" draggable="false" />{/if}{/each}</span>
      <span class="todo-t">
        <b>{ov.todo.length === 1 ? t('{name} 尚未完成设置', { name: ov.todo[0].name }) : t('{n} 个分页尚未完成设置', { n: ov.todo.length })}</b>
        <span>{ov.todo.length === 1 ? ov.todo[0].st.t : ov.todo.map((x) => x.name).join(t('、'))}</span>
      </span>
      <button class="pbtn pri" type="button" onclick={() => nav.goFrom(ov.todo[0].pid, null)}>{t('继续设置')}</button>
    </div>
  {/if}
{/snippet}

<!-- 分页卡片网格：真品牌标 + 一句状态；管理员最后多一张「添加分页」（去功能扩展装） -->
{#snippet tiles()}
  {@const n = ov.tiles.length + (me.kind === 'admin' && S.ext.ok ? 1 : 0)}
  {@render ghead(t('分页'))}
  <div class="tiles">
    {#each ov.tiles as x, i (x.id)}
      {@const span = !nav.split && n % 2 === 1 && i === ov.tiles.length - 1 && n === ov.tiles.length}
      <button class="tl {x.st.cls}" class:span type="button" data-k={'tile:' + x.id} onclick={(e) => nav.goFrom(x.pid, e.currentTarget.querySelector('.tl-mark'))} in:grow out:grow>
        {#if ag.markSrc(x.id)}<img class="tl-mark" src={ag.markSrc(x.id)} alt="" draggable="false" />{:else}<span class="tl-mark ico">{@html svgOf('orb')}</span>{/if}
        <span class="tl-tx">
          <span class="tl-name">{x.name}</span>
          <span class="tl-st">{#if x.st.ring != null}<i class="tl-ring" style:--p="{Math.round(x.st.ring * 3.6)}deg" aria-hidden="true"></i>{/if}{#key x.st.t}<span in:swap>{x.st.t}</span>{/key}</span>
        </span>
      </button>
    {/each}
    {#if me.kind === 'admin' && S.ext.ok}
      <button class="tl add" type="button" onclick={() => openPagesSection(nav.openExtType)}>
        <span class="tl-mark ico">{@html svgOf('plus', 1.8)}</span>
        <span class="tl-tx"><span class="tl-name">{t('添加分页')}</span></span>
      </button>
    {/if}
  </div>
{/snippet}

<!-- 根页下半截的各组（手机根页与宽屏左列共用；宽屏左列只是样子换成导航） -->
{#snippet groups()}
  <!-- 协作：协作空间的开关与设置（settings/collab/）。这套功能对当前身份开着（服务端有协作接口）才有这一行 -->
  {#if collabOn()}
    <div class="grp" transition:grow>
    {#if nav.split}{@render ghead('', true)}{/if}
    <div class="ig">
      <button class="r" class:on={nav.cur === 'collab'} type="button" data-k="collab" onclick={() => nav.go('collab')}>
        {@render ico('collab')}
        <span class="r-main"><span class="r-tx">{t('协作')}</span>{#if collabSpaceCount()}<span class="r-d">{t('{n} 个协作空间', { n: collabSpaceCount() })}</span>{/if}{@render chev()}</span>
      </button>
    </div>
    </div>
  {/if}

  {#if pluginPanels.list.length}
    <div class="grp" transition:grow>
    {@render ghead(t('插件'), true)}
    <div class="ig">
      {#each pluginPanels.list as pp (pp.id)}
        <button class="r" class:on={nav.cur === 'plg-' + pp.id} type="button" data-k={'plg-' + pp.id} onclick={() => nav.openPlg(pp)} in:grow out:grow>
          {@render ico('chats')}
          <span class="r-main"><span class="r-tx">{panelTitle(pp)}</span>{@render chev()}</span>
        </button>
      {/each}
    </div>
    </div>
  {/if}

  {#if S.hub.on || dev.apiRow}
    <div class="grp" transition:grow>
    {@render ghead(t('模型与接入'), true)}
    <div class="ig">
      {#if S.hub.on}
        <button class="r" class:on={nav.cur === 'model-hub'} type="button" onclick={() => nav.go('model-hub')} transition:grow>
          {@render ico('modelhub')}
          <span class="r-main"><span class="r-tx">{t('模型中心')}</span>{#if hubSummaryText()}<span class="r-d">{hubSummaryText()}</span>{/if}{@render chev()}</span>
        </button>
      {/if}
      {#if dev.apiRow}
        <button class="r" class:on={nav.cur === 'agentapi'} type="button" onclick={() => nav.go('agentapi')} transition:grow>
          {@render ico('agentapi')}
          <span class="r-main"><span class="r-tx">{t('Agent 接入')}</span>{@render chev()}</span>
        </button>
      {/if}
    </div>
    </div>
  {/if}

  {@render ghead(t('此设备'), true)}
  <div class="ig">
    <button class="r" class:on={nav.cur === 'general'} type="button" onclick={() => nav.go('general')}>
      {@render ico('general')}
      <span class="r-main"><span class="r-tx">{t('通用')}</span>{@render chev()}</span>
    </button>
    <button class="r" class:on={nav.cur === 'appearance'} type="button" onclick={() => nav.go('appearance')}>
      {@render ico('appearance')}
      <span class="r-main"><span class="r-tx">{t('外观')}</span>{#key S.dark}<span class="r-d" in:swap>{prefs.followSys ? t('自动') : S.dark ? t('深色') : t('浅色')}</span>{/key}{@render chev()}</span>
    </button>
    <!-- 主页上摆哪些入口、什么顺序（只存这台设备）。单页模式没有主页，不给这一行 -->
    {#if !S.single}
      <button class="r" class:on={nav.cur === 'home'} type="button" onclick={() => nav.go('home')}>
        {@render ico('home')}
        <span class="r-main"><span class="r-tx">{t('主页')}</span>{@render chev()}</span>
      </button>
    {/if}
    <!-- 壁纸、流体壁纸 12-04 并进了「外观」页（外观页下半截），这里不再单列 -->
    <!-- 插件页面拿到的权限（跟人走：主机、成员各管各的；单页模式也有） -->
    {#if me.kind !== 'none'}
      <button class="r" class:on={nav.cur === 'page-grants'} type="button" onclick={() => nav.go('page-grants')}>
        {@render ico('page-grants')}
        <span class="r-main"><span class="r-tx">{t('页面权限')}</span>{@render chev()}</span>
      </button>
    {/if}
    {#if dev.phoneRow}
      <button class="r" class:on={nav.cur === 'phone'} type="button" onclick={() => nav.go('phone')}>
        {@render ico('phone')}
        <span class="r-main"><span class="r-tx">{t('手机操控')}</span><span class="r-d">{phone.phoneCtrlOn ? tc('开关', '开启') : tc('开关', '关闭')}</span>{@render chev()}</span>
      </button>
    {/if}
  </div>

  <!-- 服务器（只给管理员）：原来盖在设置上的服务端控制台并进来；控制台里还没拆出来的细页从这几行直达 -->
  {#if S.srv.shown}
    <div class="grp" transition:grow>
    {@render ghead(t('服务器'), true)}
    <div class="ig">
      {#if S.srvAdmin.ok}
        <button class="r" type="button" onclick={() => S.srv.open('')}>
          {@render ico('server')}
          <span class="r-main"><span class="r-tx">{t('服务器管理')}</span>{#if S.srv.uptime}<span class="r-d">{t('运行中 · {t}', { t: S.srv.uptime })}</span>{/if}{@render chev()}</span>
        </button>
      {/if}
      {#if S.srv.membersShown}
        <button class="r" class:on={nav.cur === 'srv-members'} type="button" onclick={() => nav.go('srv-members')}>
          {@render ico('users')}
          <span class="r-main"><span class="r-tx">{t('成员与额度')}</span>{#if S.srv.membersLine}<span class="r-d">{S.srv.membersLine}</span>{/if}{@render chev()}</span>
        </button>
      {/if}
      {#if S.srv.vault}
        <button class="r" class:on={nav.cur === 'srv-folder'} type="button" onclick={() => nav.go('srv-folder')}>
          {@render ico('folder')}
          <span class="r-main"><span class="r-tx">{t('默认文件夹')}</span><span class="r-d mono">{tailPath(S.srv.vault.saved || S.srv.vault.active)}</span>{@render chev()}</span>
        </button>
      {/if}
      {#if S.ext.ok}
        <button class="r" class:on={nav.cur === 'extensions'} type="button" onclick={() => nav.go('extensions')}>
          {@render ico('extensions')}
          <span class="r-main"><span class="r-tx">{t('扩展')}</span>{#if me.pluginUpdates}<span class="r-d accent">{t('{n} 个插件有更新', { n: me.pluginUpdates })}</span>{/if}{@render chev()}</span>
        </button>
      {/if}
      {#if S.srvAdmin.ok}
        <button class="r" type="button" onclick={() => S.srv.open('control', 'public')}>
          {@render ico('connect')}
          <span class="r-main"><span class="r-tx">{t('公网访问')}</span>{#if S.srv.pubLine}<span class="r-d">{S.srv.pubLine}</span>{/if}{@render chev()}</span>
        </button>
      {/if}
    </div>
    </div>
  {:else if S.ext.ok && S.ext.member}
    <!-- 成员的扩展只有自己的技能：放在「个性化」 -->
    <div class="grp" transition:grow>
    {@render ghead(t('个性化'), true)}
    <div class="ig">
      <button class="r" class:on={nav.cur === 'extensions'} type="button" onclick={() => nav.go('extensions')}>
        {@render ico('extensions')}
        <span class="r-main"><span class="r-tx">{t('扩展')}</span>{@render chev()}</span>
      </button>
    </div>
    </div>
  {/if}

  {#if nav.split}{@render ghead('', true)}{/if}
  <div class="ig">
    <!-- 软件更新只给安卓壳：网页的界面就是服务器发的，刷新即最新（「关于」页里说明）；
         10-21 回归 FR7：以前网页上点这一行会把带令牌的 APK 下载地址交给浏览器 -->
    {#if S.plat !== 'web'}{@render upRow(true)}{/if}
    {#if pluginOn('feedback')}
    <button class="r" type="button" onclick={fb.openFeedback}>
      {@render ico('feedback')}
      <span class="r-main"><span class="r-tx">{t('提交反馈')}</span>{@render chev()}</span>
    </button>
    {/if}
    <button class="r" class:on={nav.cur === 'about'} type="button" onclick={() => nav.go('about')}>
      {@render ico('about')}
      <!-- 小点：更新日志里有这台设备没看过的版本（在 r-d 外面：宽屏左列只藏 r-d，点得留着） -->
      <span class="r-main"><span class="r-tx">{t('关于')}</span>{#if clSeen.newer}<span class="new-dot" aria-label={t('有未读的更新')} out:badgeOut></span>{/if}<span class="r-d num">{up.verShort}</span>{@render chev()}</span>
    </button>
  </div>
{/snippet}

{#snippet pRoot()}
  {#if nav.split}{@render pSide()}
  {:else}
    {@render searchBox()}
    {#if S.search.active}{@render results()}
    {:else}
      {@render acctCard()}
      {@render myDevices()}
      {@render rootTodo()}
      {#if ov.tiles.length}{@render tiles()}{/if}
      {@render groups()}
    {/if}
  {/if}
{/snippet}

<!-- 宽屏左列：根页的结构摊成导航——账户、我的设备、搜索、总览，下面是分页和各组；选中底是一块跟着滑过去的底色 -->
{#snippet pSide()}
  <div class="nv-list" bind:this={sideEl}>
    <span class="nv-hl" class:on={!!hl} class:snap={hlSnap} style:transform={hl ? `translateY(${hl.y}px)` : null} style:height={hl ? hl.h + 'px' : null} aria-hidden="true"></span>
    {@render acctCard()}
    {@render myDevices()}
    {@render searchBox()}
    {#if S.search.q.trim()}{@render results()}
    {:else}
      <div class="ig">
        <button class="r" class:on={nav.cur === 'overview'} type="button" onclick={() => nav.go('overview')}>
          {@render ico('tiles')}
          <span class="r-main"><span class="r-tx">{t('总览')}</span>{#if ov.todo.length}<span class="r-d st">{ov.todo.length}</span>{/if}</span>
        </button>
      </div>
      {#if ov.tiles.length}
        {@render ghead(t('分页'), true)}
        <div class="ig">
          {#each ov.tiles as x (x.id)}
            <button class="r" class:on={nav.cur === x.pid} class:dim={x.st.cls === 'off'} type="button" onclick={() => nav.go(x.pid)} in:grow out:grow>
              {@render agMark(x.id)}
              <span class="r-main"><span class="r-tx">{x.name}</span>{#if x.st.cls}{#key x.st.t}<span class="r-d st" in:swap>{x.st.t}</span>{/key}{/if}</span>
            </button>
          {/each}
        </div>
      {/if}
      {@render groups()}
    {/if}
  </div>
{/snippet}

<!-- 宽屏「总览」右栏：账户与搜索在左列，这里只放待办、自己的额度（成员）、分页卡片和服务器的几个数 -->
{#snippet pOverview()}
  {@render rootTodo()}
  {#if me.kind === 'user'}<Meters items={ov.memberMeters} />{/if}
  {#if ov.tiles.length}{@render tiles()}{/if}
  {#if me.kind === 'admin' && S.srvAdmin.ok}
    {@render ghead(t('服务器'))}
    <div class="dash">
      <div class="dash-c"><div class="k">{t('活跃 agent')}</div><div class="v"><Num value={S.srv.liveN} /></div><div class="s">{S.srv.liveN ? t('{n} 个会话运行中', { n: S.srv.liveN }) : t('暂无运行中的会话')}</div></div>
      <div class="dash-c"><div class="k">{t('成员')}</div><div class="v">{#if sa.usersAt}<Num value={sa.users.length || 1} />{:else}—{/if}</div><div class="s">&nbsp;</div></div>
      <div class="dash-c"><div class="k">{t('设备在线')}</div><div class="v"><Num value={dev.dvOnline} /></div><div class="s">&nbsp;</div></div>
      <div class="dash-c"><div class="k">{t('运行时长')}</div><div class="v">{S.srv.uptime || '—'}</div><div class="s">{S.srv.info?.server?.node ? 'Node ' + S.srv.info.server.node.replace(/^v/, '') : ''}</div></div>
    </div>
  {/if}
{/snippet}

{#snippet pAbout()}
  <div class="hero">
    <img class="about-icon" src={appIcon} alt="" draggable="false" />
    <div class="hero-name" class:cjk={hasCjk(DISTRO.brand)}>{DISTRO.brand}</div>
    <div class="hero-sub num">{up.verShort}</div>
  </div>
  <div class="ig">
    <button class="r" type="button" onclick={about.openAddr}>
      <span class="r-main"><span class="r-tx lbl">{t('服务器地址')}</span><span class="r-d val">{@render mid(about.serverHost)}</span>{@render chev()}</span>
    </button>
    {#if canSwitchServers()}
      <!-- 多服务器档案：在存过的几台服务器之间切换、添加新的（lib/serverProfiles.js） -->
      <button class="r" type="button" onclick={() => { ui.serverSwitcherOpen = true; }}>
        <span class="r-main"><span class="r-tx">{t('切换服务器')}</span><span class="r-d">{about.srvSummary}</span>{@render chev()}</span>
      </button>
    {/if}
    {#if isOffline()}
      <div class="r">
        <span class="r-main"><span class="r-tx lbl">{t('当前线路')}</span><span class="r-d val"><span class="conn-dot {ui.connMode}"></span>{@render mid(ui.connMode === 'lan' ? t('局域网直连') : about.lines.multi ? about.lines.currentHost : t('Cloudflare 隧道'))}</span></span>
      </div>
    {/if}
    {#if about.lines.multi}
      <!-- 多条公网线路（服务器配了备用线路）：每条的实测耗时；手机 App 自己选快的、断了自动换，这里只显示 -->
      {#each about.lines.list as l (l.origin)}
        <div class="r">
          <span class="r-main"><span class="r-tx">{@render mid(l.host)}</span><span class="r-d keep"><span class="conn-dot" class:lan={l.tone === 'ok'} class:bad={l.tone === 'bad'}></span>{l.text}</span></span>
        </div>
      {/each}
    {/if}
    {#if me.kind === 'admin' && S.srvAdmin.ok}
      <button class="r" type="button" onclick={() => S.srv.open('control', 'lines')}>
        <span class="r-main"><span class="r-tx">{t('线路管理')}</span>{@render chev()}</span>
      </button>
    {/if}
    {#if isOffline()}
      <!-- 扫另一台设备上的配对二维码：换到那台服务器、并以出码的身份登录。名称写明会切换，免得和「添加设备」「扫码登录网页版」混淆 -->
      <button class="r" type="button" onclick={() => { ui.pairScan = { mode: 'connect' }; }}>
        <span class="r-main"><span class="r-tx">{t('扫码切换服务器')}</span>{@render chev()}</span>
      </button>
    {/if}
    {#if me.kind !== 'none'}
      <!-- 出示配对码（S1-2）：让另一台手机 / 平板扫码连上这台服务器，并以你现在的身份登录。点开才出码 -->
      <button class="r" type="button" onclick={() => { about.connectOpen = !about.connectOpen; }}>
        <span class="r-main"><span class="r-tx">{t('添加设备')}</span><span class="r-d accent">{about.connectOpen ? t('收起') : t('显示二维码')}</span></span>
      </button>
    {/if}
  </div>
  {#if about.connectOpen && me.kind !== 'none'}
    <div class="ig"><ConnectQr compact via="settings" /></div>
    {@render gfoot(t('仅限本人设备扫描，扫码的设备将以你的身份登录。3 分钟内有效，仅可使用一次。'))}
  {/if}

  <!-- 服务器那头（要登录才拿得到）：出门在外用的公网地址、后端跑了多久 -->
  {#if about.srvInfo}
    {@render ghead(t('服务器'))}
    <div class="ig">
      {#if about.srvInfo.publicOrigin}
        <button class="r" type="button" onclick={about.copyPublic}>
          <span class="r-main"><span class="r-tx lbl">{t('公网地址')}</span><span class="r-d val">{@render mid(about.srvInfo.publicOrigin.replace(/^https?:\/\//, ''))}</span><span class="r-d accent">{about.pubCopied ? t('已复制') : t('复制')}</span></span>
        </button>
        {#if about.srvInfo.address?.kind}
          <div class="r">
            <span class="r-main"><span class="r-tx">{t('地址类型')}</span><span class="r-d">{about.srvInfo.address.kind === 'temporary' ? t('临时地址（重启后变更）') : t('固定地址')}</span></span>
          </div>
        {/if}
      {/if}
      <div class="r">
        <span class="r-main"><span class="r-tx">{t('运行时长')}{#if about.srvInfo.server?.node}<span class="r-sub">Node {about.srvInfo.server.node.replace(/^v/, '')}</span>{/if}</span><span class="r-d num">{about.fmtUptime(about.srvInfo.server?.uptimeSec)}</span></span>
      </div>
    </div>
  {/if}

  <!-- 服务器更新（管理员）：查 GitHub 发布仓库上的版本，按部署形态一键更新服务端（lib/serverUpdate.svelte.js）。
       整行就是动作：「一键更新」「检查更新」「检查并更新」；没有能做的动作时行不可点，脚注说怎么更新 -->
  {#if about.srvUpd.st && about.srvUpdView}
    {@render ghead(t('服务器更新'))}
    <div class="ig">
      {#snippet srvUpdMain()}
        <span class="r-main">
          <span class="r-tx">{t('服务器版本')}<span class="r-sub" class:warn={about.srvUpdView.tone === 'warn'}>{about.srvUpdView.sub}</span></span>
          {#if about.srvUpd.busy || about.srvUpd.loading}<span class="spin" aria-hidden="true"></span>
          {:else if about.srvUpdView.action}<span class="r-d accent">{#if about.srvUpdView.action === 'update'}<span class="new-dot" aria-hidden="true"></span>{/if}{about.srvUpdView.label}</span>{/if}
        </span>
      {/snippet}
      <!-- 没有能做的动作（正在装 / 等对话跑完 / 这种部署形态只能手动）时是纯状态行，不摆成一个点了没反应的按钮 -->
      {#if about.srvUpdView.action}
        <button class="r" type="button" disabled={about.srvUpd.busy || about.srvUpd.loading} onclick={() => about.srvUpd.act(about.srvUpdView.action)}>{@render srvUpdMain()}</button>
      {:else}
        <div class="r">{@render srvUpdMain()}</div>
      {/if}
      {#if about.srvUpd.st.newer && about.srvUpd.st.page}
        <a class="r" href={about.srvUpd.st.page} target="_blank" rel="noopener noreferrer">
          <span class="r-main"><span class="r-tx">{t('新版本说明')}</span>{@render chev()}</span>
        </a>
      {/if}
    </div>
    {#if about.srvUpd.err}{@render gfoot(about.srvUpd.err)}{:else if about.srvUpd.note}{@render gfoot(about.srvUpd.note)}{:else if about.srvUpdView.how}{@render gfoot(about.srvUpdView.how)}{/if}
  {/if}

  <!-- 下载 App（网页，已登录）：一键下载这台服务器发的桌面客户端与安卓 App。没有可发的包时给发布页（推得出来才有） -->
  {#if S.plat === 'web' && me.kind !== 'none' && about.deskDl}
    {@render ghead(t('下载 App'))}
    <div class="ig">
      {#if about.deskDl.loading}
        <div class="r"><span class="r-main"><span class="r-tx">{t('Windows 桌面客户端')}</span><span class="spin" aria-hidden="true"></span></span></div>
      {:else if about.deskDl.available}
        <a class="r" href={about.withTok(about.deskDl.url || '/download/windows')} download>
          <span class="r-main"><span class="r-tx">{t('Windows 桌面客户端')}<span class="r-sub">{'v' + about.deskDl.version + about.mb(about.deskDl.size)}</span></span><span class="r-d accent">{t('下载')}</span></span>
        </a>
      {:else}
        <svelte:element this={about.deskDl.page ? 'a' : 'div'} class="r" href={about.deskDl.page || undefined} target={about.deskDl.page ? '_blank' : undefined} rel={about.deskDl.page ? 'noopener noreferrer' : undefined}>
          <span class="r-main"><span class="r-tx">{t('Windows 桌面客户端')}<span class="r-sub">{about.deskDl.failed ? t('暂时无法获取') : t('此服务器暂无可用版本')}</span></span>{#if about.deskDl.page}<span class="r-d accent">{t('前往发布页')}</span>{/if}</span>
        </svelte:element>
      {/if}
      {#if about.upLatest && about.upLatest.available !== false}
        <a class="r" href={about.withTok(about.upLatest.pageUrl || '/download/android')} download>
          <span class="r-main"><span class="r-tx">{t('安卓 App')}<span class="r-sub">{'v' + t('{name}（{code}）', { name: about.upLatest.name, code: about.upLatest.code }) + about.mb(about.upLatest.size)}</span></span><span class="r-d accent">{t('下载')}</span></span>
        </a>
      {:else if about.upLatest}
        <svelte:element this={about.upLatest.releasePage ? 'a' : 'div'} class="r" href={about.upLatest.releasePage || undefined} target={about.upLatest.releasePage ? '_blank' : undefined} rel={about.upLatest.releasePage ? 'noopener noreferrer' : undefined}>
          <span class="r-main"><span class="r-tx">{t('安卓 App')}<span class="r-sub">{t('此服务器暂无可用版本')}</span></span>{#if about.upLatest.releasePage}<span class="r-d accent">{t('前往发布页')}</span>{/if}</span>
        </svelte:element>
      {/if}
    </div>
  {/if}

  <!-- 更新：安卓壳是装包；网页的界面就是服务器发的，刷新即最新。
       「软件更新」这一行与根页共用：侧栏「关于与更新」直达的是这一页，有新版时在这里就能下载、装上，不用退回根页找 -->
  {#if S.plat === 'android'}
    {@render ghead(tc('settings', '更新'))}
    <div class="ig">
      {@render upRow(false)}
      {@render logRow()}
      <div class="r">
        <span class="r-main"><span class="r-tx">{t('自动检查更新')}</span><Toggle checked={about.autoUp} onchange={about.toggleAutoUp} label={t('自动检查更新')} /></span>
      </div>
      {#if about.appInfo && typeof about.appInfo.canInstall === 'boolean'}
        <button class="r" type="button" onclick={() => { if (!about.appInfo.canInstall) openInstallPermission(); }}>
          <span class="r-main"><span class="r-tx">{t('安装权限')}</span>{#if !about.appInfo.canInstall}<span class="r-d warn">{t('未开启')}</span>{/if}{@render statusTail(about.appInfo.canInstall)}</span>
        </button>
      {/if}
      {#if up.upState === 'downloading' || up.upState === 'installable'}
        <button class="r" type="button" onclick={up.discardUpdate}>
          <span class="r-main center"><span class="r-tx red">{up.upState === 'downloading' ? t('取消下载') : t('丢弃已下载的新版本')}</span></span>
        </button>
      {/if}
      <!-- 服务器没有包：给发布页（服务器配了 / 推得出来才有）；App 只认所连这台服务器发的包，不自己去别处找 -->
      {#if updateInfo.noBuild && about.upLatest?.releasePage}
        <a class="r" href={about.upLatest.releasePage} target="_blank" rel="noopener noreferrer">
          <span class="r-main"><span class="r-tx">{t('前往发布页下载')}</span>{@render chev()}</span>
        </a>
      {/if}
    </div>
    {#if about.aboutFoot}{@render gfoot(about.aboutFoot)}{/if}
    {#if updateInfo.blocked && updateInfo.blockedReason === 'package'}
      {@render gfoot(t('服务器上的版本包名与当前 App 不同，安装后将新增一个 App，而不是更新当前 App。如需换用，请安装后卸载当前 App；本机缓存的对话将被清除，服务器上的数据不受影响。'))}
    {:else if updateInfo.blocked}
      {@render gfoot(t('服务器上的版本与当前 App 签名不同，无法覆盖安装。如需换用，请卸载当前 App 后再安装；本机缓存的对话将被清除，服务器上的数据不受影响。'))}
    {/if}
  {:else}
    <div class="ig">
      <div class="r"><span class="r-main"><span class="r-tx">{t('网页版始终为最新版本')}</span>{@render statusTail(true)}</span></div>
      {@render logRow()}
    </div>
  {/if}

  <!-- 这台手机（安卓壳才有）：系统、机型、首次安装与最近更新 -->
  {#if S.plat === 'android' && about.appInfo && about.appInfo.release}
    {@render ghead(t('设备'))}
    <div class="ig">
      <div class="r"><span class="r-main"><span class="r-tx">{t('系统')}</span><span class="r-d">{t('Android {release}（SDK {sdk}）', { release: about.appInfo.release, sdk: about.appInfo.sdk })}</span></span></div>
      {#if about.appInfo.model}<div class="r"><span class="r-main"><span class="r-tx">{t('机型')}</span><span class="r-d">{[about.appInfo.brand, about.appInfo.model].filter(Boolean).join(' ')}</span></span></div>{/if}
      {#if about.appInfo.firstInstall}<div class="r"><span class="r-main"><span class="r-tx">{t('首次安装')}</span><span class="r-d num">{about.fmtDay(about.appInfo.firstInstall)}</span></span></div>{/if}
      {#if about.appInfo.lastUpdate && about.appInfo.lastUpdate !== about.appInfo.firstInstall}<div class="r"><span class="r-main"><span class="r-tx">{t('最近更新')}</span><span class="r-d num">{about.fmtDay(about.appInfo.lastUpdate)}</span></span></div>{/if}
    </div>
  {/if}
  <!-- 新旧两套设置并存期的入口 -->
  {#if me.kind !== 'none'}
    <div class="ig"><button class="r" type="button" disabled={shellHost.fetching} onclick={() => chooseShell('new')}><span class="r-main"><span class="r-tx">{t('使用新版设置')}</span>{#if shellHost.fetching}<span class="r-d">{t('正在加载…')}</span>{:else}{@render chev()}{/if}</span></button></div>
  {/if}
{/snippet}

{#snippet pAccount()}
  {#if me.kind !== 'none'}
    <AccountPage />
  {:else}
    {@const lgTitle = acc.lgMode === 'register' ? t('注册新账号') : acc.lgMode === 'token' ? t('管理员令牌') : acc.lgMode === 'qr' ? t('扫码登录') : t('登录 The Bridge')}
    <div class="hero">
      {@render avatar(true)}
      <div class="hero-name" class:cjk={hasCjk(lgTitle)}>{lgTitle}</div>
      {#if acc.lgMode === 'qr'}<div class="hero-sub">{t('在手机上打开 The Bridge，然后在账户卡片或账户菜单中点击「扫码登录网页版」。')}</div>{/if}
    </div>

    {#if acc.lgMode === 'qr'}
      <div class="ig qr-card">
        <div class="qrbox" class:dim={acc.pair.status !== 'pending'}>
          {#if acc.pair.svg}{@html acc.pair.svg}{/if}
          {#if acc.pair.status !== 'pending'}
            <button class="qrov" type="button" onclick={() => acc.pairCtl?.refresh()}
              disabled={acc.pair.status === 'loading' || acc.pair.status === 'idle' || acc.pair.status === 'approved' || acc.pair.status === 'scanned'}>{acc.pairMsg}</button>
          {/if}
        </div>
      </div>
      <div class="ig">
        <button class="r" type="button" onclick={() => acc.lgSwitch('login')}><span class="r-main center"><span class="r-tx accent">{t('账号密码登录')}</span></span></button>
      </div>
    {:else}
      {#if acc.lgMode === 'login' && acc.accts.length}
        {@render ghead(t('此设备上的账号'))}
        <div class="ig">{@render acctRows()}</div>
        {#if acc.acctErr}{@render gfoot(acc.acctErr)}{/if}
      {/if}
      {#if acc.lgMode === 'login' && acc.recentsShown.length}
        {@render ghead(t('最近登录'))}
        <div class="ig">
          {#each acc.recentsShown as name (name)}
            <div class="r recent" class:sel={acc.lgUser === name}>
              <button class="rc-pick" type="button" onclick={() => acc.pickRecent(name)}>
                <span class="av sm" aria-hidden="true">{name.charAt(0).toUpperCase()}</span>
                <span class="r-main"><span class="r-tx">{name}</span>{#if acc.lgUser === name}{@render check()}{/if}</span>
              </button>
              <button class="rc-x" type="button" onclick={() => acc.dropRecent(name)} aria-label={t('从列表移除 {name}', { name })}><Sym name="xmark" weight={500} size={13} /></button>
            </div>
          {/each}
        </div>
      {/if}
      <form class="lg-form" onsubmit={acc.lgSubmit}>
        {#if acc.lgMode === 'token'}
          <TextField bind:value={acc.lgTok} type="password" placeholder={t('访问令牌')} autocomplete="off" autocapitalize="off" spellcheck="false" />
        {:else}
          <TextField bind:value={acc.lgUser} placeholder={acc.lgMode === 'register' ? t('账号（2–32 位字母/数字/_/-）') : tc('settings', '账号')} autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false" />
          <div class="lg-pass"><TextField bind:value={acc.lgPass} type="password" placeholder={acc.lgMode === 'register' ? t('密码（至少 8 位）') : t('密码')} autocomplete={acc.lgMode === 'register' ? 'new-password' : 'current-password'} /></div>
          {#if acc.lgMode === 'register'}
            <TextField bind:value={acc.lgPass2} type="password" placeholder={t('确认密码')} autocomplete="new-password" />
            <TextField bind:value={acc.lgInvite} placeholder={t('邀请码')} autocapitalize="off" autocorrect="off" spellcheck="false" />
          {/if}
        {/if}
        {#if acc.lgErr}<p class="lg-err">{acc.lgErr}</p>{/if}
        <button class="lg-go" type="submit" disabled={acc.lgBusy}>{acc.lgBusy ? t('请稍候…') : acc.lgMode === 'register' ? t('注册') : t('登录')}</button>
      </form>
      <div class="ig">
        {#if acc.lgMode === 'login'}
          {#each extAuth.list as p (p.key)}
            <button class="r" type="button" onclick={() => startExtLogin(p.key)}><span class="r-main"><span class="r-tx">{t('使用 {name} 登录', { name: p.label })}</span>{@render chev()}</span></button>
          {/each}
          {#if !acc.canScan}
            <button class="r" type="button" onclick={() => acc.lgSwitch('qr')}><span class="r-main"><span class="r-tx">{t('扫码登录')}</span>{@render chev()}</span></button>
          {/if}
          {#if me.features?.register !== false}
            <button class="r" type="button" onclick={() => acc.lgSwitch('register')}><span class="r-main"><span class="r-tx">{t('注册新账号')}</span>{@render chev()}</span></button>
          {/if}
          <button class="r" type="button" onclick={() => acc.lgSwitch('token')}><span class="r-main"><span class="r-tx">{t('使用访问令牌登录')}</span>{@render chev()}</span></button>
        {:else}
          <button class="r" type="button" onclick={() => acc.lgSwitch('login')}><span class="r-main center"><span class="r-tx accent">{t('返回登录')}</span></span></button>
        {/if}
      </div>
    {/if}
  {/if}
{/snippet}
{#if pid === 'root'}{@render pRoot()}
{:else if pid === 'account'}{@render pAccount()}
{:else if pid === 'overview'}{@render pOverview()}
{:else if pid === 'about'}{@render pAbout()}

{/if}

<style>
  @import './kit.css';
  /* 地址行：标签与状态不缩，只有地址让位（.r-d 自己是 flex，省略号要落在里面的文字上才出得来） */
  .r-tx.lbl { flex: 1 0 auto; }
  .r-d.val { flex: 0 1 auto; min-width: 0; max-width: none; }
  .r-d.keep { max-width: none; }
  .mid { display: flex; min-width: 0; max-width: 100%; white-space: nowrap; }
  .mid-h { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .mid-t { flex: none; }
</style>
