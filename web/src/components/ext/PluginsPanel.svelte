<script>
  // 扩展中心 ·「功能扩展」：bridge 的插件（服务端 src/plugins/，接口 /api/plugins*）。按使用频率从上往下：
  //   （提示）    改动待重启、插件可更新——有才出现。
  //   已安装的插件 装的 zip / 登记的本机目录 / 从市场装的：开关、点进详情；「添加」菜单在标题行右边（上传 zip、登记本机目录、从 GitHub 安装）。
  //   分页扩展    Media Studio / Codex / Antigravity / dimensio，装没装都在这一节（plugins/ModuleTiles）：装好的是开关，没装的是「+」。
  //   插件市场    官方 / 社区市场里还没装的插件；切换并进标题行。内置功能也可以换上市场版；装的插件可以「回退」到上一版。
  //              社区条目的卡片、详情、风险确认、发布面板在 ext/market/，这里只接线。
  //   bridge 自带 随 bridge 装好的内置功能，收在页底一个默认折起的抽屉里（plugins/BuiltinDrawer）；
  //              折着也会把失败、待重启、可更新的那几行露出来。
  // 列表里的东西换了位置（装上、卸掉、市场切换、提示出现）都走 FLIP：留下来的从旧位置滑到新位置，同一个插件从市场卡片飞进已安装。
  // 点卡片推入详情：状态、按插件 schema 自动生成的配置表单、来源信息与操作。热插件开关 / 改配置当场生效；
  // restart 插件只落盘，顶部出现「有改动等重启生效」。改动经总线 plugins.changed 推给所有在线页面（App 据此重拉 /api/auth，
  // 入口按开关显隐）——这里也听它，别的设备改了就重拉。
  // 插件的显示位：状态块、动作按钮、托管子进程（看日志）、入站回调地址；配置表单在 PluginForm（按 schema 自动生成）。
  // 插件页面：ui.settings 嵌在详情里（PluginFrame，不透明源 iframe），ui.panel 是设置里单独一页（lib/pluginPanels）；
  // 手机 App 一律交给原生另起的干净 WebView（App 的原生桥会注入所有帧，不能嵌在主页面里）。
  // 新设置外壳（skin='look'）：清单页分成几节，一节画一份（part 是哪一节），每个插件、每个市场条目、发布各是一页；数据共用一份（store），
  // 由适配层取、听总线；往里走、返回、确认、提示都交给外壳。标题、「添加」、「检查更新」是清单里的行，不在这里画。
  import { untrack, onDestroy } from 'svelte';
  import { api, authHeaders } from '../../lib/api.js';
  import { apiUrl } from '../../lib/server.js';
  import { busOn } from '../../lib/bus.js';
  import { pushBackLayer } from '../../lib/nav.js';
  import { t, tc, tr, isEn, locale } from '../../lib/i18n.js';
  import { ui, me } from '../../lib/state.svelte.js';
  import { extensionsNav } from '../../lib/extensionsNav.svelte.js';
  import { M } from '../../lib/files/wsMotion.js';
  import { flip } from './plugins/flip.js';
  import { glyph } from './plugins/cats.js';
  import { Modules } from './plugins/modules.svelte.js';
  import ModuleTiles from './plugins/ModuleTiles.svelte';
  import BuiltinDrawer from './plugins/BuiltinDrawer.svelte';
  import { openApp, appByKey, appIconUrl } from '../../lib/pluginApps.svelte.js';
  import { pluginUi } from '../../lib/pluginUi.svelte.js';
  import { pluginIcon } from '../../lib/pluginIcons.js';
  import { ic } from './icons.js';
  import CzModal from './CzModal.svelte';
  import { PluginStore } from '../../lib/pluginStore.svelte.js';
  import PluginForm from './PluginForm.svelte';
  import PluginFrame from './PluginFrame.svelte';
  import { openPluginStandalone, inAndroidApp, plText } from '../../lib/pluginPanels.svelte.js';
  import { openSettings } from '../../lib/settingsNav.svelte.js';
  import { relTime } from '../../lib/format.js';
  import CommunityDetail from './market/CommunityDetail.svelte';
  import PublishEntry from './market/PublishEntry.svelte';
  import PublishSheet from './market/PublishSheet.svelte';
  import { communityConfirm, ackConfirm, isCommunity, kindText, marketSource, revokedOf, canPublish } from './market/community.js';
  import { copyText as copyToClipboard } from '../../lib/clipboard.js';

  // skin='look' 时另收：part installed | market | builtin | detail | entry | publish；id 看哪一个插件或条目，ch 条目在哪个市场；
  // nav { open(插件), market(条目), publish(插件), panel(插件), leave(), back() }；kit 控件；onguard 登记表单里没保存的改动；ops 开关走设置唯一的写入口（settings/panels/ops.js）
  let { toast = () => {}, confirm = async () => true, skin = '', part = '', id = '', ch = '', store = null, kit: K = null, nav = null, onguard = null, ops = null } = $props();
  const look = untrack(() => skin) === 'look';
  const D = untrack(() => store) || new PluginStore();

  const errMsg = (e) => tr((e?.body && typeof e.body === 'object' ? e.body.error : typeof e?.body === 'string' ? e.body : '') || e?.message || String(e));

  // 分类与字形在 plugins/cats.js（和「bridge 自带」抽屉共用）
  const SOURCE = { builtin: t('内置'), module: t('agent 扩展'), installed: t('已安装'), local: t('本机目录') };
  // 插件的名称 / 说明 / 面板标题：英文界面优先用插件自带的英文词条（locales/en.json，lib/pluginPanels 的 plText），没有再 tr(中文)
  const pName = (p) => (p ? plText(p, 'name', p.name || p.id) : '');
  const pDesc = (p) => (p ? plText(p, 'description', p.description || '') : '');
  const pPanelTitle = (p) => plText(p, 'ui.panel.title', isEn() && p?.ui?.panel?.titleEn ? p.ui.panel.titleEn : p?.ui?.panel?.title || p?.name || '');

  // ═══ 列表的 FLIP ═══
  // 列表里带 data-fk 的叶子（标题行、说明、卡片、提示块、抽屉）：数据一变，留下来的从旧位置滑到新位置（plugins/flip.js，同 wsMotion 的 M.flip，只动 transform，跑在合成器上），
  // 新来的浮现，走掉的在原地淡出。市场卡片和已装卡片用同一个键（pl:<id>），装上 / 卸掉时就是同一张卡飞过去。
  // 列表藏着（在看详情）时不动画，直接换。
  let listEl = $state();
  const leaves = () => (listEl ? listEl.querySelectorAll('[data-fk]') : []);
  function enterFx(el, j) {
    M.play(el, [{ opacity: 0, transform: 'translateY(8px) scale(.985)' }, { opacity: 1, transform: 'none' }],
      { duration: 300, easing: M.EA.out, delay: 80 + Math.min(j, 8) * 32, fill: 'backwards' });
  }
  // 走掉的：克隆一份钉在原位淡出（脱离布局，不占位、不挡别人补位）
  function exitFx(el, r) {
    if (!listEl || !r.width) return;
    const box = listEl.getBoundingClientRect();
    const c = el.cloneNode(true);
    c.removeAttribute('data-fk');
    Object.assign(c.style, { position: 'absolute', left: r.left - box.left + 'px', top: r.top - box.top + 'px', width: r.width + 'px', height: r.height + 'px', margin: '0', pointerEvents: 'none', zIndex: '2' });
    listEl.appendChild(c);
    M.done(M.play(c, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.96)' }], { duration: 160, easing: M.EA.in, fill: 'forwards' })).then(() => c.remove());
  }
  function flipList(mutate, { lift = '' } = {}) {
    if (!listEl || listEl.offsetParent === null || M.reduced) { mutate(); return; }
    // 飞过去的那张（lift）：路上托起一点（放大 2.5%）、落位放下，压在别的卡片上面
    const res = flip(leaves, mutate, { spring: 'soft', enter: enterFx, exit: exitFx, lift });
    const f = lift && res.moved.find((el) => el.dataset.fk === lift);
    if (f) { f.classList.add('pp-flying'); setTimeout(() => f.classList.remove('pp-flying'), 760); }
  }

  // ═══ 数据 ═══
  // 第一次拉到直接摆上（进页不演入场），之后的变化才走 FLIP
  const load = () => D.load(flipList);
  if (!look) load();
  // 分页扩展：数据与动作在 plugins/modules.svelte.js，没装的出卡片、装好的进抽屉
  const mods = new Modules({ toast: (m, e) => toast(m, e), confirm: (o) => confirm(o) });
  mods.mutate = (fn) => flipList(fn);
  if (!look) {
  // agent 名单变了（别处拨了开关 / 别的设备改了，App 经总线 agents.changed 刷 me）就重拉，开关状态别停在旧值
  $effect(() => { JSON.stringify(me.agents); untrack(() => mods.load()); });
  onDestroy(() => mods.stop());
  $effect(() => busOn((ev) => {
    if (ev?.type === 'plugins.changed') untrack(() => { load(); loadMarket(); mods.load(); });
    else if (ev?.type === 'modules.job') untrack(() => mods.onJob(ev));
    else if (ev?.type === 'plugins.market') untrack(() => loadMarket());
    // 插件状态块 / 子进程状态实时更新（ctx.status.refresh、子进程起停）
    else if (ev?.type === 'plugins.status') untrack(() => D.onStatus(ev));
    // 页面权限授予 / 撤销（授权框、别的设备、这里的「撤销」）：正看着这个插件的详情就重拉
    else if (ev?.type === 'plugins.grants') untrack(() => { if (selId && ev.plugin === selId && pagePerms) loadGrants(selId); });
  }));
  } else $effect(() => busOn((ev) => { if (ev?.type === 'plugins.grants') untrack(() => { if (selId && ev.plugin === selId && pagePerms) loadGrants(selId); }); }));
  const apply = (r, o) => { if (r && Array.isArray(r.plugins)) flipList(() => { D.data = { plugins: r.plugins, restartPending: !!r.restartPending }; }, o); };

  const builtins = $derived((D.data?.plugins || []).filter((p) => p.source === 'builtin'));
  const thirdParty = $derived((D.data?.plugins || []).filter((p) => p.source === 'installed' || p.source === 'local'));
  // 已装的第三方插件里 category: 'app' 的单独归进「应用」一组，其余照旧一格格排
  const thirdApps = $derived(thirdParty.filter((p) => p.category === 'app'));
  const thirdRest = $derived(thirdParty.filter((p) => p.category !== 'app'));
  const nameOf = (id) => { const p = (D.data?.plugins || []).find((x) => x.id === id); return p ? pName(p) : id; };

  // 卡片 / 详情的状态：标签（只有它带颜色）+ 一句中性的说明。err / warn 给详情页的状态块用
  function footOf(p) {
    if (revokedOf(p)) return { tag: t('已下架'), tone: 'crit', text: t('社区市场已下架此版本'), err: true };
    if (p.status === 'error') return { tag: t('失败'), tone: 'crit', text: tr(p.error || ''), err: true };
    if (p.pendingRestart) return { tag: t('待重启'), tone: 'warn', text: p.enabled ? (p.active ? t('重启后生效') : t('重启后启用')) : t('重启后停用'), warn: true };
    if (p.status === 'blocked') return { tag: t('缺依赖'), tone: 'warn', text: p.blockedBy.map(nameOf).join('、'), warn: true };
    if (p.problems?.length) return { tag: t('配置无效'), tone: 'warn', text: t('{n} 项已用默认值', { n: p.problems.length }), warn: true };
    if (p.override?.pending) return { tag: t('待重启'), tone: 'warn', text: p.override.pending.restore ? t('重启后恢复内置版') : t('重启后改用市场版 v{v}', { v: p.override.pending.install }), warn: true };
    const bits = [];
    if (p.source === 'installed' || p.source === 'local') { if (p.version) bits.push('v' + p.version); bits.push(p.market ? marketSource(p) : SOURCE[p.source]); }
    else bits.push(p.active ? t('已启用') : t('已停用'));
    if (p.override?.active) bits.push(t('市场版 v{v}', { v: p.override.version }));
    const mx = mktOf(p.id);
    if (mx?.update) return { tag: t('可更新'), tone: 'upd', text: (p.version ? ['v' + p.version + ' → v' + mx.latest.version, ...bits.slice(1)] : bits.concat('v' + mx.latest.version)).join(' · ') };
    if (p.restart) bits.push(t('重启后生效'));
    return { text: bits.join(' · ') };
  }
  // 详情页状态块用的那一句：「标签：说明」
  const stateLine = (f) => (f.tag ? f.tag + '：' + f.text : f.text);

  async function toggle(p) {
    if (p.locked || D.busy[p.id] || (revokedOf(p) && !p.enabled)) return;
    if (look) { ops.set('enabled', p.id, !p.enabled); return; }
    D.busy[p.id] = true;
    try {
      const r = await api.post('/api/plugins/toggle', { id: p.id, enabled: !p.enabled });
      apply(r);
      const np = r.plugin;
      if (np?.status === 'error') toast(t('「{name}」启用失败：{reason}', { name: pName(np), reason: tr(np.error || '') }), true);
      else if (np?.pendingRestart) toast(t('已保存，重启 Bridge 后生效'));
    } catch (e) { toast(errMsg(e), true); }
    finally { D.busy[p.id] = false; }
  }

  /** 新外壳：此刻拨不动 */
  const stuck = (p, op) => op.disabled || !!D.busy[p.id] || (!!revokedOf(p) && !p.enabled);

  // ═══ 详情 ═══
  let selId = $state(untrack(() => (look && part === 'detail' ? id : null)));
  const sel = $derived(selId ? (D.data?.plugins || []).find((p) => p.id === selId) || null : null);
  $effect(() => { if (selId && D.data && !sel && !look) selId = null; });   // 卸载了：退回列表
  // 连设置一起直达进来的那个详情（extensionsNav.landing）：系统返回一步收起设置，回到发起的应用页 / 主页。
  // 直接置 false、不走设置外壳的逐级后退（同 nav.js 原生返回收设置层的做法）；人在详情里换了插件或退回过列表就不再算
  let landedId = null;
  $effect(() => {
    if (!selId || look) return;
    return pushBackLayer(() => {
      if (landedId && landedId === selId) { landedId = null; ui.settingsOpen = false; return; }
      back();
    });
  });

  // ═══ 已授予的页面权限（插件应用页面的 page.chat / page.files）═══
  // 清单声明了页面权限才出这一块；GET /api/plugins/grants 回的是当前使用者自己的授权（{ declared, granted: { 权限: iso } }）。
  // 「撤销」= POST { plugin, perm, allow: false }；授予 / 撤销都会推 plugins.grants，上面的总线分支跟着重拉。
  const pagePerms = $derived(!!sel?.permissions?.some((pm) => typeof pm?.id === 'string' && pm.id.startsWith('page.')));
  let grants = $state(null);   // { plugin, declared, granted, failed? } | null（拉取中）
  let grantsSeq = 0;
  async function loadGrants(id) {
    const my = ++grantsSeq;
    try {
      const g = await api.get('/api/plugins/grants?plugin=' + encodeURIComponent(id));
      if (my !== grantsSeq) return;
      grants = { plugin: id, declared: Array.isArray(g?.declared) ? g.declared : [], granted: g?.granted && typeof g.granted === 'object' ? g.granted : {} };
    } catch { if (my === grantsSeq) grants = { plugin: id, declared: [], granted: {}, failed: true }; }
  }
  // 只跟选中的插件与「声明了页面权限」走；清空、重拉都在 untrack 里（不读写同一个 state）
  $effect(() => {
    const id = selId, want = pagePerms;
    untrack(() => { grantsSeq++; grants = null; if (id && want) loadGrants(id); });
  });
  const grantRows = $derived(grants && grants.plugin === selId
    ? grants.declared.filter((d) => d && grants.granted[d.id]).map((d) => ({ id: d.id, label: d.label, at: Date.parse(grants.granted[d.id]) || 0 }))
    : []);
  async function revokeGrant(p, row) {
    const key = p.id + ':grant:' + row.id;
    if (D.busy[key]) return;
    // 与设置「页面权限」同一套确认（同样的串）：只有撤销文件权限有连带后果（交出去的文件随之失效）要确认；别的撤了只是下次再问
    if (row.id === 'page.files') {
      const ok = await confirm({
        title: t('撤销「{name}」的文件权限？', { name: pName(p) }),
        desc: t('已提供给页面的文件将随之失效：页面中已打开的文件将无法读写，再次使用需重新授权。'),
        yes: tc('权限', '撤销'), danger: true,
      });
      if (!ok) return;
    }
    D.busy[key] = true;
    try {
      await api.post('/api/plugins/grants', { plugin: p.id, perm: row.id, allow: false });
      toast(t('已撤销'));
      loadGrants(p.id);
    } catch (e) { toast(errMsg(e), true); }
    finally { D.busy[key] = false; }
  }
  let anchor = $state();
  // 进详情回到滚动区顶上（同扩展中心别的详情页的 toTop；scrollIntoView 会把返回按钮藏到吸顶的标题栏底下），
  // 返回列表时回到点进去之前的位置。
  // 滚动容器按「真能滚的那一层」找：手机设置页里离得最近的 .pg-body 本身不滚，按类名找会落空。
  function scroller() {
    for (let el = anchor?.parentElement; el && el !== document.body; el = el.parentElement) {
      if (/(auto|scroll)/.test(getComputedStyle(el).overflowY)) return el;
    }
    return document.scrollingElement;
  }
  let listScroll = 0;
  let listOpened = false;          // 进详情前列表是不是已经露着（直达进来的没露过，返回时要现摆位置）
  function open(p) {
    if (look) { nav?.open(p); return; }
    listOpened = !!listEl && listEl.offsetParent !== null;
    listScroll = scroller()?.scrollTop || 0;
    selId = p.id;
    queueMicrotask(() => { const sc = scroller(); if (sc) sc.scrollTop = 0; });
  }
  // 退回列表：回到点进去之前的位置；刚看的是「bridge 自带」里的一项、而抽屉折着（直达进来的）就当场拉开、把那一行摆进视野。
  // 那一行盖一层淡墨再退，告诉人刚才在哪。
  let ping = $state(null), pingT = 0;
  let drawer = $state(), drawerOpen = $state(false);
  function back() {
    if (look) { nav?.back(); return; }
    const was = sel;
    landedId = null;
    selId = null;
    requestAnimationFrame(() => {
      const sc = scroller();
      if (sc && listOpened) sc.scrollTop = listScroll;
      if (!was) return;
      const key = 'p:' + was.id;
      const builtin = was.source === 'builtin';
      const inPeek = listEl?.querySelector(`.bd-peek:not(.gone) [data-row="${key}"]`);
      if (builtin && !inPeek && !drawerOpen) drawer?.setOpen(true, { instant: true }).then(() => drawer?.focusRow(key));
      else if (!listOpened) (listEl?.querySelector(`[data-row="${key}"]`) || listEl?.querySelector(`[data-fk="pl:${was.id}"], [data-fk="mod:${was.id}"]`))?.scrollIntoView({ block: 'nearest' });
      if (builtin) { clearTimeout(pingT); ping = was.id; pingT = setTimeout(() => { ping = null; }, 1300); }
    });
  }

  // 直达某个插件的详情（lib/extensionsNav 的 openPluginDetail：应用页「⋯ › 插件详情」等）：挂载时和 id / seq 变化时消费。
  // 列表还没拉到先不动（拉到了 data 一变再跑）；拉到了找得到就选中、找不到也清掉，免得之后误选。
  // 只跟 id / seq / data 走，选中与清 id 都在 untrack 里（读写同一 state 的 effect 会自激）。
  // 消费推迟到这一轮更新跑完：人已经在「功能扩展」上时，两套设置外壳会跟着同一个 seq 换 key 重挂 Customize，
  // 这一份在同一轮里就被拆掉——要是它当场把 id 清了，新挂上的那份拿不到，人落在列表上。被拆掉（或 id / data 又变了）时 cleanup 把这次作废
  $effect(() => {
    if (look) return;
    const id = extensionsNav.id;
    extensionsNav.seq;   // 同一个 id 连点两次也要再跳一次（期间人可能已经退回列表）
    if (!id || !D.data?.plugins) return;
    let live = true;
    queueMicrotask(() => {
      if (!live) return;
      untrack(() => {
        const list = D.data?.plugins;
        if (extensionsNav.id !== id || !list) return;
        extensionsNav.id = null;
        const landing = extensionsNav.landing;
        extensionsNav.landing = false;
        const p = list.find((x) => x.id === id);
        if (!p) return;
        landedId = landing ? p.id : null;
        mkId = null; mkFrom = null;   // 正开着市场条目详情：直接换成插件详情
        if (!selId) open(p);
        else if (selId !== p.id) { selId = p.id; queueMicrotask(() => { const sc = scroller(); if (sc) sc.scrollTop = 0; }); }
      });
    });
    return () => { live = false; };
  });

  // 直达「分页扩展」一节（设置总览的「添加分页」、agent 页没装时的「去扩展」）：入口先写 extensionsNav.section = 'pages'
  // 再 openExtType('module')。这里等列表、分页数据、市场都到了——上面几节和页顶提示的高度定了——
  // 再消费一次：把这一节的标题摆到滚动区上沿，不演滚动（刚换上来的页面，没有「从哪来」）。没带的照旧落在页顶。
  $effect(() => {
    if (look || extensionsNav.section !== 'pages') return;
    extensionsNav.seq;
    if (!(D.data || D.loadErr) || !(mods.data || mods.loadErr) || !(D.mkt || D.mktErr)) return;
    let live = true;
    queueMicrotask(() => {
      if (!live) return;
      untrack(() => {
        if (extensionsNav.section !== 'pages') return;
        extensionsNav.section = null;
        requestAnimationFrame(() => {
          const sc = scroller(), el = listEl?.querySelector('[data-fk="ph:mods"]');
          if (!sc || !el) return;
          // 上内边距之外再空 24：手机设置页的顶栏和滚动边缘的渐隐盖在滚动区上沿，比内边距还往下伸一截
          const pad = parseFloat(getComputedStyle(sc).paddingTop) || 0;
          sc.scrollTop = Math.max(0, Math.round(el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop - pad - 24));
        });
      });
    });
    return () => { live = false; };
  });

  // ═══ 插件应用（主页图标 + 自己的全屏分页）═══
  // 两个来源：清单 ui.apps 随 /api/plugins 下发（插件关着也有；图标是插件目录里的相对路径 web/…，由 /plugins/<id>/ 提供）；
  // /api/plugins/ui 的 apps（pluginUi.apps）是服务端合并好的现行登记——只有开着的插件、同 id 的 ctx.ui.app 动态登记已盖住清单、
  // 标题按界面语言取好、图标已是 /plugins/<id>/… 的地址，主页图标也读它。所以清单里的每一项先找现行登记、有就用它的标题与图标
  // （插件运行时改了标题 / 图标，这里跟主页一致），找不到（插件关着、或登记还没拉到）才退回清单的静态值；只有动态登记的接在后面。
  const light = $derived(ui.theme === 'light');
  function appsOf(p) {
    if (!p) return [];
    const out = [];
    const seen = new Set();
    const live = new Map(pluginUi.apps.filter((a) => a.plugin === p.id).map((a) => [a.id, a]));
    const fromLive = (key, a) => ({ key, title: a.title || a.id, icon: a.icon || { name: 'plugin' } });
    // 已经是完整地址（/plugins/… 或 http）的原样用，免得拼成两层；相对路径逐段编码（同服务端 assetUrl）
    const abs = (v) => (typeof v !== 'string' || !v ? '' : /^(\/|https?:\/\/)/i.test(v) ? v : '/plugins/' + encodeURIComponent(p.id) + '/' + v.split('/').map(encodeURIComponent).join('/'));
    for (const a of Array.isArray(p.ui?.apps) ? p.ui.apps : []) {
      if (!a?.id || seen.has(a.id)) continue;
      seen.add(a.id);
      const key = 'app:' + p.id + ':' + a.id;
      const cur = live.get(a.id);
      if (cur) { out.push(fromLive(key, cur)); continue; }
      const icon = a.icon && typeof a.icon === 'object' && !a.icon.name ? { light: abs(a.icon.light), dark: abs(a.icon.dark) } : a.icon || { name: 'plugin' };
      // 英文界面：插件自带词条 locales/en.json 的 ui.app.<id>.title 优先，其次清单里的 titleEn
      out.push({ key, title: plText(p, ['ui', 'app', a.id, 'title'], isEn() && a.titleEn ? a.titleEn : a.title || a.id), icon });
    }
    for (const a of live.values()) {
      if (seen.has(a.id)) continue;
      seen.add(a.id);
      out.push(fromLive(a.key || 'app:' + a.plugin + ':' + a.id, a));
    }
    return out;
  }
  const appIcon = (a) => {
    const src = appIconUrl(a, light);
    return src ? { src } : { svg: pluginIcon(a.icon?.name || 'plugin') };
  };
  // 打开：手机 App 里交给原生干净页（设置留在底下）；其余关掉设置、在主界面里开全屏分页。
  // 刚开插件时应用登记要等总线推 plugins.ui 重拉才到：还没到就留在设置里提示一句，别先把设置关了
  async function launchApp(a) {
    if (!appByKey(a.key)) { toast(pluginUi.loaded ? t('应用尚未就绪，请稍后重试') : t('应用列表正在加载，请稍后重试'), true); return; }
    if (look && !inAndroidApp() && !(await nav.leave())) return;   // 表单里没保存的先问
    if (!inAndroidApp()) ui.settingsOpen = false;
    openApp(a.key);
  }
  async function reload(p) {
    D.busy[p.id] = true;
    try {
      const r = await api.post('/api/plugins/reload', { id: p.id });
      apply(r);
      if (r.plugin?.status === 'error') toast(t('重新加载失败：{reason}', { reason: tr(r.plugin.error || '') }), true);
      else toast(t('已重新加载「{name}」', { name: pName(p) }));
    } catch (e) { toast(errMsg(e), true); }
    finally { D.busy[p.id] = false; }
  }
  async function uninstall(p) {
    const local = p.source === 'local';
    const ok = await confirm(local
      ? { title: t('取消登记「{name}」？', { name: pName(p) }), desc: t('插件将停用并从列表中移除。目录中的文件不受影响，可随时重新登记。'), yes: t('取消登记'), danger: true }
      : { title: t('卸载「{name}」？', { name: pName(p) }), desc: t('插件将停用，程序文件将移至回收区，可恢复。插件数据（plugin-data）将保留。'), yes: t('卸载'), danger: true });
    if (!ok) return;
    // 从市场装的卸掉后，市场里那张卡要回来：插件列表和市场一起换
    try { const r = await api.post('/api/plugins/uninstall', { id: p.id }); if (!look) selId = null; await applyWithMarket(r); toast(local ? t('已取消登记') : t('已卸载')); }
    catch (e) { toast(errMsg(e), true); }
  }
  // 面板：网页 / 桌面在设置里单独一页（侧栏「插件」组）；手机 App 交给原生的干净页面。
  function openPanel(p) {
    if (inAndroidApp()) { standalone(p, 'panel'); return; }
    if (look) { nav.panel(p); return; }
    openSettings('plg-' + p.id);
  }
  async function standalone(p, which) {
    try { await openPluginStandalone(p.id, { which, title: pPanelTitle(p) }); }
    catch (e) { toast(errMsg(e), true); }
  }

  // 动作按钮（ctx.action）
  async function runAct(p, a) {
    if (D.busy[p.id + ':' + a.id]) return;
    if (a.confirm || a.danger) {
      const ok = await confirm({ title: tr(a.label) + '？', desc: tr(a.confirm || a.desc || ''), yes: tr(a.label), danger: !!a.danger });
      if (!ok) return;
    }
    D.busy[p.id + ':' + a.id] = true;
    try {
      const r = await api.post('/api/plugins/action', { id: p.id, action: a.id });
      if (r.plugin && D.data) { const i = D.data.plugins.findIndex((x) => x.id === p.id); if (i >= 0) D.data.plugins[i] = r.plugin; }
      toast(r.message ? tr(r.message) : t('已执行「{name}」', { name: tr(a.label) }));
    } catch (e) { toast(errMsg(e), true); }
    finally { D.busy[p.id + ':' + a.id] = false; }
  }

  // 日志查看层：子进程日志（name=子进程名）与插件自己的日志（name=plugin，ctx.log / warn / error）共用
  let logOf = $state(null);   // { name, lines, state, plugin?, level? }——plugin 有值 = 插件自己的日志
  let logBusy = $state(false);
  $effect(() => { if (!logOf || look) return; return pushBackLayer(() => { logOf = null; }); });
  async function showLog(p, proc) {
    try { const r = await api.get('/api/plugins/log?id=' + encodeURIComponent(p.id) + '&name=' + encodeURIComponent(proc.name) + '&lines=300'); logOf = { name: proc.name, lines: r.lines || [], state: r.state }; }
    catch (e) { toast(errMsg(e), true); }
  }
  // 插件日志：服务端给的 lines 是中文区域格式，这里按界面语言从 entries 重排一遍；level='warn' 只看警告和错误
  const logLine = (e) => {
    let at = '';
    try { at = new Date(e.t).toLocaleString(locale(), { hour12: false }); } catch {}
    return `${at} ${e.level && e.level !== 'info' ? String(e.level).toUpperCase() + ' ' : ''}${e.text}`;
  };
  async function showPluginLog(p, level = '') {
    if (logBusy) return;
    logBusy = true;
    try {
      const r = await api.get('/api/plugins/log?id=' + encodeURIComponent(p.id) + '&name=plugin&lines=300' + (level ? '&level=' + level : ''));
      const lines = Array.isArray(r.entries) ? r.entries.map(logLine) : r.lines || [];
      logOf = { name: 'plugin', plugin: p, level, lines };
    } catch (e) { toast(errMsg(e), true); }
    finally { logBusy = false; }
  }
  const PROC_STATE = { starting: t('启动中'), running: t('运行中'), backoff: t('等待重启'), stopped: t('已停止'), failed: t('失败'), unhealthy: t('健康检查未通过，已停止自动重启') };
  const procTone = (st) => (st === 'running' ? 'ok' : st === 'failed' || st === 'unhealthy' ? 'crit' : st === 'stopped' ? '' : 'warn');
  // 子进程健康检查（process 的 health 选项）：ok null = 还没查过（启动后宽限期内）
  const healthTag = (h) => (h.ok === true ? t('健康') : h.ok === false ? t('不健康') : t('待检查'));
  // 定时任务：下次运行（一小时内说「N 分钟后」，再远写本地时间）、上次结果
  const soon = (ms) => { const d = ms - Date.now(); return d < 60000 ? t('1 分钟内') : d < 3600000 ? t('{n} 分钟后', { n: Math.round(d / 60000) }) : when(ms); };
  const schTone = (s) => (!s.enabled ? '' : s.running ? 'warn' : s.lastOk === false ? 'crit' : s.lastOk ? 'ok' : '');
  const usd = (n) => '$' + (Number(n) || 0).toFixed(2);
  async function copyText(s) { toast((await copyToClipboard(s)) ? t('已复制') : s); }

  // ═══ 添加 ═══（「已安装的插件」标题行右边的菜单：上传 zip / 登记本机目录 / 从 GitHub 安装）
  const FOLDER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8A2 2 0 0 1 5.5 6h3.6l2 2h7.4a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></svg>';
  let addOpen = $state(false);
  $effect(() => { if (!addOpen) return; return pushBackLayer(() => { addOpen = false; }); });
  function onWinDown(e) { if (addOpen && !e.target.closest?.('.pp-addw')) addOpen = false; }
  function onWinKey(e) { if (addOpen && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); addOpen = false; } }
  // 菜单从按钮下沿长出来：进场略带回弹，退场短、直接走（只动 transform / opacity）
  function popIn(node, { duration = 200 } = {}) {
    return { duration, css: (k) => `opacity:${Math.min(1, k * 1.6)};transform:translateY(${(1 - k) * -5}px) scale(${0.97 + 0.03 * k})` };
  }
  let fileInput;
  let uploading = $state(false);
  async function upload(file) {
    if (!file) return;
    if (!/\.zip$/i.test(file.name)) { toast(t('插件包须为 .zip 文件'), true); return; }
    uploading = true;
    try {
      const res = await fetch(apiUrl('/api/plugins/install'), { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/zip' }, body: file });
      let r = null; try { r = await res.json(); } catch {}
      if (!res.ok) throw new Error(r?.error || 'HTTP ' + res.status);
      apply(r);
      const p = r.plugin;
      if (p?.status === 'error') toast(t('已安装「{name}」，但启用失败：{reason}', { name: pName(p), reason: tr(p.error || '') }), true);
      else toast(p?.pendingRestart ? t('已更新「{name}」，重启 Bridge 后生效', { name: pName(p) }) : t('已安装「{name}」', { name: pName(p) }));
    } catch (e) { toast(tr(e?.message || String(e)), true); }
    finally { uploading = false; }
  }
  let linkOpen = $state(false);
  let linkPath = $state('');
  let linkErr = $state('');
  let linking = $state(false);
  $effect(() => { if (!linkOpen) return; return pushBackLayer(() => { linkOpen = false; }); });
  async function link() {
    if (!linkPath.trim() || linking) return;
    linking = true; linkErr = '';
    try {
      const r = await api.post('/api/plugins/install', { path: linkPath.trim() });
      apply(r);
      linkOpen = false; linkPath = '';
      if (r.plugin?.status === 'error') toast(t('已登记「{name}」，但启用失败：{reason}', { name: pName(r.plugin), reason: tr(r.plugin.error || '') }), true);
      else toast(t('已登记「{name}」', { name: pName(r.plugin) }));
    } catch (e) { linkErr = errMsg(e); }
    finally { linking = false; }
  }

  // ═══ 从 GitHub 装 / 检查更新 ═══
  let ghOpen = $state(false);
  let ghRepo = $state('');
  let ghErr = $state('');
  let ghBusy = $state(false);
  $effect(() => { if (!ghOpen) return; return pushBackLayer(() => { ghOpen = false; }); });
  async function installGh(repo, { quiet = false } = {}) {
    if (!String(repo || '').trim() || ghBusy) return;
    ghBusy = true; ghErr = '';
    try {
      const r = await api.post('/api/plugins/install', { github: String(repo).trim() });
      apply(r);
      ghOpen = false; ghRepo = '';
      const p = r.plugin;
      if (p?.status === 'error') toast(t('已安装「{name}」，但启用失败：{reason}', { name: pName(p), reason: tr(p.error || '') }), true);
      else toast(p?.pendingRestart ? t('已更新「{name}」，重启 Bridge 后生效', { name: pName(p) }) : t('已安装「{name}」', { name: pName(p) }));
    } catch (e) { if (quiet) toast(errMsg(e), true); else ghErr = errMsg(e); }
    finally { ghBusy = false; }
  }
  async function checkUpd(p) {
    D.busy[p.id + ':upd'] = true;
    try {
      const r = await api.get('/api/plugins/update?id=' + encodeURIComponent(p.id));
      if (r.pinned) { toast(t('已固定为 {ref}，不随新版本更新', { ref: r.pinned })); return; }
      if (!r.newer) { toast(t('已是最新版本（v{v}）', { v: r.current || '?' })); return; }
      const ok = await confirm({ title: t('更新「{name}」到 v{v}？', { name: pName(p), v: r.latest || r.tag }), desc: t('将从 {repo} 下载最新 Release 并覆盖安装，旧版本将保留在回收区。', { repo: p.github.github }), yes: t('更新') });
      if (ok) await installGh(p.github.github, { quiet: true });
    } catch (e) { toast(errMsg(e), true); }
    finally { D.busy[p.id + ':upd'] = false; }
  }

  // ═══ 插件市场 ═══（plugins/market.mjs：官方签名索引；更新只提示，用户点了才装）
  const loadMarket = (refresh = false) => D.loadMarket(refresh, flipList);
  if (!look) loadMarket();
  // 装上 / 换版本之后：插件列表和市场一起换（同一次 FLIP），市场里那张卡和已装里新来的那张是同一个键，才飞得过去
  async function applyWithMarket(r, o) {
    let m = null;
    try { m = await api.get('/api/plugins/market'); } catch {}
    flipList(() => {
      if (r && Array.isArray(r.plugins)) D.data = { plugins: r.plugins, restartPending: !!r.restartPending };
      if (m) { D.mkt = m; D.mktErr = ''; }
    }, o);
  }
  // 社区一块：老服务端没有 community 字段，那就不出「官方 / 社区」切换
  const cmkt = $derived(D.mkt?.community || null);
  const mktAll = $derived([...(D.mkt?.plugins || []), ...(cmkt?.plugins || [])]);
  // 同 id 两边都有时（社区装的，官方后来也上了）取不是 taken 的那条——它才是这个已装插件所属的通道
  const mktOf = (id, ch = '') => {
    const xs = mktAll.filter((x) => x.id === id && (!ch || x.channel === ch));
    return xs.find((x) => x.state !== 'taken') || xs[0] || null;
  };
  const mktUpdates = $derived(mktAll.filter((x) => x.update));
  let mktTab = $state('official');
  const mktNew = $derived((mktTab === 'community' ? cmkt?.plugins || [] : D.mkt?.plugins || []).filter((x) => !x.builtin && x.state === 'none'));
  // 市场分类筛选：全部 / 应用 / 其它；索引里 category: 'app' 的算应用（服务端 normalizeIndex 保留 category）；官方、社区共用
  let mktCat = $state('all');
  // 分类筛选只在「应用」「其它」两类都有时才出（一两个条目时筛不出什么）
  const mktBoth = $derived(mktNew.some((x) => x.category === 'app') && mktNew.some((x) => x.category !== 'app'));
  const mktShown = $derived(!mktBoth || mktCat === 'all' ? mktNew : mktNew.filter((x) => (x.category === 'app') === (mktCat === 'app')));
  // 「检查更新」的悬停说明：索引第几版、上次什么时候查的（不单占一行）
  const mktIndexLine = $derived.by(() => {
    const m = mktTab === 'community' && cmkt ? cmkt.market : D.mkt?.market;
    if (!m?.ok) return '';
    return t('索引第 {n} 版', { n: m.seq }) + (m.checkedAt ? ' · ' + t('上次检查 {at}', { at: when(m.checkedAt) }) : '');
  });
  function setTab(k) { if (k !== mktTab) flipList(() => { mktTab = k; }); }
  // 应用类卡片的图标：索引只认 https 地址（服务端已滤，这里再挡一道）；加载失败的记下来退回分类字形
  let mkIconBad = $state({});
  // 社区条目不加载作者给的远程图标：没人审过，一张图就能拿到每个打开这页的人的 IP
  const mkIcon = (x) => (x && !isCommunity(x) && x.category === 'app' && typeof x.icon === 'string' && /^https:\/\//i.test(x.icon) && !mkIconBad[x.id] ? x.icon : '');
  const mkIconFail = (x) => { mkIconBad = { ...mkIconBad, [x.id]: true }; };
  const mName = (x) => (isEn() && x.nameEn ? x.nameEn : tr(x.name));
  const mDesc = (x) => (isEn() && x.descriptionEn ? x.descriptionEn : tr(x.description || ''));
  const kb = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
  const when = (ms) => { try { return new Date(ms).toLocaleString(locale(), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };
  // 更新说明当一句话用：没收尾标点就补一个，后面还要接别的句子
  const sentence = (s) => { const x = String(s || '').trim(); return /[。.!！?？]$/.test(x) ? x : x + (isEn() ? '.' : '。'); };
  const cmpVer = (a, b) => {
    const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
    for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0) ? -1 : 1;
    return 0;
  };

  // 装 / 更新 / 装指定版本：先确认（标题写清版本，说明里带更新内容）
  async function mktInstall(x, version = '') {
    const v = version || x.latest?.version;
    if (!v) return;
    const ve = x.versions.find((y) => y.version === v) || x.latest;
    const has = x.state === 'installed' || (x.builtin && !!x.current);
    const down = has && x.current && cmpVer(v, x.current) < 0;
    if (isCommunity(x)) {
      const ask = communityConfirm({ name: mName(x), v, publisher: x.publisher, kind: ve?.kind, caps: ve?.caps, notes: ve?.notes, restart: ve?.restart, has, down });
      if (await confirm(ask)) await mktPost(x, v, { has });
      return;
    }
    const title = x.builtin
      ? (has ? t('将「{name}」替换为市场版 v{v}？', { name: mName(x), v }) : t('「{name}」改用市场版 v{v}？', { name: mName(x), v }))
      : !has ? t('安装「{name}」v{v}？', { name: mName(x), v })
      : down ? t('将「{name}」降级到 v{v}？', { name: mName(x), v }) : t('将「{name}」更新到 v{v}？', { name: mName(x), v });
    const desc = [ve?.notes ? t('此版本：{notes}', { notes: sentence(tr(ve.notes)) }) : '',
      x.builtin ? t('市场版将替代 Bridge 内置版本；启动失败时将自动恢复内置版，也可随时手动恢复。') : has ? t('旧版本将保留在回收区，可随时回退。') : t('此插件由 Bridge 官方发布并已通过签名验证，将与 Bridge 在同一进程中运行。'),
      ve?.restart ? t('重启 Bridge 后生效。') : ''].filter(Boolean).join(' ');
    if (!(await confirm({ title, desc, yes: x.builtin || has ? (down ? t('降级') : t('更新')) : t('安装') }))) return;
    await mktPost(x, v, { has });
  }
  // 社区的在确认框里点过同意才走到这里，所以总带 ack；服务端仍回 428（索引中途换了）就照它给的风险信息再问一次
  async function mktPost(x, v, { has }) {
    D.busy['mk:' + x.id] = true;
    try {
      const body = isCommunity(x) ? { id: x.id, version: v, channel: 'community', ack: true } : { id: x.id, version: v };
      let r;
      try { r = await api.post('/api/plugins/market/install', body); }
      catch (e) {
        const need = e?.status === 428 && e.body && typeof e.body === 'object' ? e.body.needAck : null;
        if (!need) throw e;
        if (!(await confirm(ackConfirm(need, { has, down: has && x.current && cmpVer(need.version || v, x.current) < 0 })))) return;
        r = await api.post('/api/plugins/market/install', { ...body, version: need.version || v });
      }
      await applyWithMarket(r, { lift: has ? '' : 'pl:' + x.id });
      const p = r.plugin;
      if (p?.override?.error) toast(tr(p.override.error), true);
      else if (p?.status === 'error') toast(t('已安装「{name}」，但启用失败：{reason}', { name: mName(x), reason: tr(p.error || '') }), true);
      else if (p?.pendingRestart || p?.override?.pending) toast(t('已下载 v{v}，重启 Bridge 后生效', { v }));
      else if (x.builtin) toast(t('「{name}」已改用市场版 v{v}', { name: mName(x), v }));
      else if (has) toast(t('「{name}」已切换到 v{v}', { name: mName(x), v }));
      else toast(t('已安装「{name}」v{v}', { name: mName(x), v }));
    } catch (e) { toast(errMsg(e), true); }
    finally { D.busy['mk:' + x.id] = false; }
  }
  // 回收区里那一份可能比现在的新（回退过一次又想换回来）：那就叫「换回」
  const rbNewer = (p) => cmpVer(p.rollbackTo, p.override?.version || p.version || '0') > 0;
  const rbLabel = (p) => (rbNewer(p) ? t('切换回 v{v}', { v: p.rollbackTo }) : t('回退到 v{v}', { v: p.rollbackTo }));
  async function rollback(p) {
    if (!(await confirm({ title: rbNewer(p) ? t('将「{name}」切换回 v{v}？', { name: pName(p), v: p.rollbackTo }) : t('将「{name}」回退到 v{v}？', { name: pName(p), v: p.rollbackTo }), desc: t('将恢复回收区中的上一版本；当前版本将保留在回收区，可随时切换回来。'), yes: t('回退') }))) return;
    D.busy[p.id + ':rb'] = true;
    try {
      const r = await api.post('/api/plugins/rollback', { id: p.id });
      await applyWithMarket(r);
      toast(r.plugin?.pendingRestart || r.plugin?.override?.pending ? t('已切换，重启 Bridge 后生效') : t('已切换到 v{v}', { v: p.rollbackTo }));
    } catch (e) { toast(errMsg(e), true); }
    finally { D.busy[p.id + ':rb'] = false; }
  }
  async function restoreBuiltin(p) {
    if (!(await confirm({ title: t('将「{name}」恢复为内置版？', { name: pName(p) }), desc: t('市场版将移至回收区，插件恢复为 Bridge 内置版本；此后不再提示更新到该市场版本。'), yes: t('恢复内置版') }))) return;
    D.busy[p.id + ':rb'] = true;
    try {
      const r = await api.post('/api/plugins/restore-builtin', { id: p.id });
      await applyWithMarket(r);
      toast(r.plugin?.pendingRestart || r.plugin?.override?.pending ? t('重启 Bridge 后恢复内置版') : t('已恢复内置版'));
    } catch (e) { toast(errMsg(e), true); }
    finally { D.busy[p.id + ':rb'] = false; }
  }

  // 市场条目详情（和插件详情同一套推入 / 返回）
  let mkId = $state(untrack(() => (look && part === 'entry' ? id : null)));
  let mkCh = $state(untrack(() => (look ? ch : '')));
  const mkSel = $derived(mkId ? mktOf(mkId, mkCh) : null);
  $effect(() => { if (!mkId || look) return; return pushBackLayer(() => mkBack()); });
  let mkFrom = $state(null);   // 从插件详情点进来的：返回时回到那个详情
  function openMk(x) {
    if (look) { nav?.market(x); return; }
    if (selId) { mkFrom = selId; selId = null; } else { mkFrom = null; listScroll = scroller()?.scrollTop || 0; }
    mkId = x.id; mkCh = x.channel || '';
    queueMicrotask(() => { const sc = scroller(); if (sc) sc.scrollTop = 0; });
  }
  function mkBack() {
    if (look) { nav?.back(); return; }
    mkId = null;
    if (mkFrom) { selId = mkFrom; mkFrom = null; return; }
    requestAnimationFrame(() => { const sc = scroller(); if (sc) sc.scrollTop = listScroll; });
  }
  // 发布到社区（插件详情推入的一层；面板自己挂返回层，关掉后 pubSeq 变一下让详情里的投稿状态重查）
  let pubOpen = $state(false);
  let pubSeq = $state(0);
  let detailScroll = 0;
  // 换了插件（直达别的详情、退回列表、卸载）就收起，免得面板挂在别的插件上
  $effect(() => { selId; untrack(() => { pubOpen = false; }); });
  const pubSel = $derived(look && part === 'publish' ? (D.data?.plugins || []).find((p) => p.id === id) || null : null);
  function openPublish() {
    if (look) { nav?.publish(sel); return; }
    detailScroll = scroller()?.scrollTop || 0;
    pubOpen = true;
    queueMicrotask(() => { const sc = scroller(); if (sc) sc.scrollTop = 0; });
  }
  function closePublish() {
    pubOpen = false; pubSeq++;
    requestAnimationFrame(() => { const sc = scroller(); if (sc) sc.scrollTop = detailScroll; });
  }
  // 市场条目对应的已装插件 / 内置功能：进它的详情
  function openInstalled(x) {
    const p = (D.data?.plugins || []).find((y) => y.id === x.id);
    mkId = null; mkFrom = null;
    if (p) open(p);
  }

  // ═══ 重启 ═══（先交给守护进程空闲重启；没有守护进程时桌面壳退回重拉本地运行时）
  // 改动待重启：插件的开关 / 市场版替换，加上分页扩展的装卸，合成一条提示
  const pendingN = $derived((D.data?.plugins || []).filter((p) => p.pendingRestart || p.override?.pending).length + mods.pendingCount);
  const needRestart = $derived(!!D.data?.restartPending || mods.restartNeeded);
  let restarting = $state(false);
  async function restart() {
    restarting = true;
    const rt = typeof window !== 'undefined' ? window.BridgeDesktop?.runtime : null;
    try {
      try { await api.post('/api/admin/service/restart', { mode: 'idle' }); toast(t('将在无运行中的对话时重启')); return; }
      catch (e) { if (!rt?.restart) throw e; }
      await rt.restart();
    } catch (e) { toast(errMsg(e), true); }
    finally { restarting = false; }
  }
</script>

<svelte:window onpointerdown={onWinDown} onkeydowncapture={onWinKey} />
<span class="pp-anchor" bind:this={anchor} aria-hidden="true"></span>
<input bind:this={fileInput} type="file" accept=".zip" hidden onchange={(e) => { upload(e.currentTarget.files?.[0]); e.currentTarget.value = ''; }} />

{#snippet card(p)}
  {@const f = footOf(p)}
  {@const op = look ? ops.at('enabled', p.id) : null}
  <div class="cz-card" class:off={!p.active} data-fk={'pl:' + p.id} role="button" tabindex="0" onclick={() => open(p)} onkeydown={(ev) => { if (ev.key === 'Enter') open(p); }}>
    <span class="cz-tile">{@html glyph(p)}</span>
    <div class="cz-body">
      <b class="cz-name">{pName(p)}</b>
      <p class="cz-desc">{pDesc(p)}</p>
      {#snippet foot()}<span class="cz-foot">{#if f.tag}<i class="pp-tg {f.tone}">{f.tag}</i>{/if}{f.text}</span>{/snippet}
      {#if K}<K.Said state={op.state} error={op.error} onretry={op.onretry} onrecheck={op.onrecheck} children={foot} />{:else}{@render foot()}{/if}
    </div>
    {#if !p.locked && K}<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions --><span class="cz-stop" onclick={(e) => e.stopPropagation()}><K.Switch on={op.on} state={op.state} label={t('启用 {name}', { name: pName(p) })} disabled={stuck(p, op)} onchange={(v) => ops.set('enabled', p.id, v)} /></span>{:else if !p.locked}
      <button class="cz-sw" class:on={p.enabled} role="switch" aria-checked={p.enabled} disabled={D.busy[p.id] || (!!revokedOf(p) && !p.enabled)}
        onclick={(ev) => { ev.stopPropagation(); toggle(p); }} aria-label={t('启用 {name}', { name: pName(p) })}><span></span></button>
    {/if}
  </div>
{/snippet}

{#if sel}
  {@const f = footOf(sel)}
  {@const mx = mktOf(sel.id)}
  {@const runOn = sel.active && !!(sel.panelStatus || sel.processes?.length || sel.actions?.length || sel.hooks?.length)}
  <!-- 日志行：有记录就给；第三方插件开着时也给（hasLogs 是拉列表那一刻的，之后才记的看不到）。内置功能没记录就不占地方 -->
  {@const logOn = !!(sel.hasLogs || (sel.active && (sel.source === 'installed' || sel.source === 'local')))}
  {@const apps = appsOf(sel)}
  {@const rv = revokedOf(sel)}
  <div class="pp-detail" class:pp-hide={pubOpen}>
    {#if !look}<div class="cz-crumb"><button class="cz-back" onclick={back}>{@html ic('back', 2)}<span>{t('功能扩展')}</span></button></div>
    <div class="cz-dh">
      <span class="cz-tile lg">{@html glyph(sel)}</span>
      <div class="cz-dh-tx">
        <h2>{pName(sel)}</h2>
        <p>{sel.market ? marketSource(sel) : SOURCE[sel.source] || sel.source}{sel.override?.active ? ' · ' + t('市场版 v{v}', { v: sel.override.version }) : sel.version ? ' · v' + sel.version : ''}{sel.author ? ' · ' + sel.author : ''}</p>
      </div>
      {#if !sel.locked}
        <button class="cz-sw" class:on={sel.enabled} role="switch" aria-checked={sel.enabled} disabled={D.busy[sel.id] || (!!rv && !sel.enabled)} onclick={() => toggle(sel)} aria-label={t('启用 {name}', { name: pName(sel) })}><span></span></button>
      {/if}
    </div>{/if}
    {#if rv}<div class="cz-diag err">{t('已被社区市场下架：{reason}。插件已自动停用且无法再启用。请卸载，或从社区市场安装其他可用版本。', { reason: tr(rv.reason || t('未注明原因')).replace(/[。.]$/, '') })}</div>{/if}
    {#if sel.description}<p class="cz-lead">{pDesc(sel)}</p>{/if}
    {#if K && !sel.locked}{@const op = ops.at('enabled', sel.id)}<div class="cz-list cz-top"><K.ToggleRow label={t('启用')} on={op.on} state={op.state} error={op.error} onretry={op.onretry} onrecheck={op.onrecheck} disabled={stuck(sel, op)} stale={op.stale} onchange={(v) => ops.set('enabled', sel.id, v)} /></div>{/if}
    {#if (f.err || f.warn) && !rv}<div class="pp-state" class:err={f.err}>{stateLine(f)}</div>{/if}
    {#if sel.problems?.length}<div class="pp-state">{#each sel.problems as pr}<div>{tr(pr)}</div>{/each}</div>{/if}
    {#if sel.override?.error}<div class="pp-state">{tr(sel.override.error)}</div>{/if}
    <!-- 清单体检：不拒装，只提示（插件作者看的，低调些） -->
    {#if sel.lint?.length}
      <div class="pp-state pp-hint">
        <div class="pp-hint-h">{t('清单检查：{n} 条提示', { n: sel.lint.length })}</div>
        <ul>{#each sel.lint as l}<li>{tr(l)}</li>{/each}</ul>
      </div>
    {/if}

    {#if mx || sel.rollbackTo || sel.override}
      <div class="cz-sec">{t('版本')}</div>
      <div class="cz-list">
        {#if mx?.update && K}
          <K.Row label={mx.builtin && !mx.current ? t('改用市场版 v{v}', { v: mx.latest.version }) : t('更新到 v{v}', { v: mx.latest.version })} sub={mx.latest.notes ? tr(mx.latest.notes) : ''}>{#snippet trail()}<K.Act busy={!!D.busy['mk:' + mx.id]} busyText={t('正在更新…')} onclick={() => mktInstall(mx)}>{t('更新')}</K.Act>{/snippet}</K.Row>
        {:else if mx?.update}
          <button class="cz-li act" disabled={D.busy['mk:' + mx.id]} onclick={() => mktInstall(mx)}><span class="cz-li-tx"><span class="pp-updtx">{D.busy['mk:' + mx.id] ? t('正在更新…') : mx.builtin && !mx.current ? t('改用市场版 v{v}', { v: mx.latest.version }) : t('更新到 v{v}', { v: mx.latest.version })}</span>{#if mx.latest.notes}<small>{tr(mx.latest.notes)}</small>{/if}</span></button>
        {/if}
        {#if mx}<button class="cz-li act go" onclick={() => openMk(mx)}><span class="cz-li-tx"><span>{isCommunity(mx) ? t('社区市场版本') : t('插件市场版本')}</span><small>{t('{n} 个版本', { n: mx.versions.length })}</small></span></button>{/if}
        {#if sel.rollbackTo}<button class="cz-li act" disabled={D.busy[sel.id + ':rb']} onclick={() => rollback(sel)}><span class="cz-li-tx"><span>{rbLabel(sel)}</span></span></button>{/if}
        {#if sel.override && !sel.override.pending?.restore}<button class="cz-li act danger" disabled={D.busy[sel.id + ':rb']} onclick={() => restoreBuiltin(sel)}><span class="cz-li-tx"><span>{t('恢复内置版')}</span></span></button>{/if}
      </div>
    {/if}
    {#if sel.locked && sel.source === 'module'}<p class="cz-note">{look ? t('在对应分页的设置中开启或关闭。') : t('可在「功能扩展 › 分页扩展」或对应 agent 的设置页中开启或关闭此扩展。')}</p>{/if}

    <!-- 能力声明（清单 permissions）：展示用，不强制 -->
    {#if sel.permissions?.length}
      <div class="cz-sec">{t('所需权限')}</div>
      <div class="cz-list">
        {#each sel.permissions as pm (pm.id)}
          <div class="cz-kv pp-perm"><b>{tr(pm.label)}</b></div>
        {/each}
      </div>
    {/if}

    <!-- 已授予的页面权限：你在应用页面的授权框里点过「允许」的，随时可以撤销（授权按使用者各算各的） -->
    {#if pagePerms}
      <div class="cz-sec">{t('已授予的页面权限')}</div>
      <div class="cz-list">
        {#if !grants}
          <div class="cz-li"><span class="cz-li-tx"><small>{t('正在加载…')}</small></span></div>
        {:else if grants.failed}
          <div class="cz-li"><span class="cz-li-tx"><small>{t('授权记录加载失败')}</small></span><button class="cz-btn sm" onclick={() => loadGrants(sel.id)}>{t('重试')}</button></div>
        {:else if !grantRows.length}
          <div class="cz-li"><span class="cz-li-tx"><small>{t('暂无授权。应用页面需要时将先请求你的许可。')}</small></span></div>
        {:else}
          {#each grantRows as g (g.id)}
            <div class="cz-li">
              <span class="cz-li-tx"><span>{tr(g.label)}</span><small>{g.at ? t('{at}授予', { at: relTime(g.at) }) : t('已授予')}</small></span>
              <button class="cz-btn sm" disabled={D.busy[sel.id + ':grant:' + g.id]} onclick={() => revokeGrant(sel, g)}>{tc('权限', '撤销')}</button>
            </div>
          {/each}
        {/if}
      </div>
    {/if}

    {#if runOn || logOn}
      <div class="cz-sec">{t('运行状态')}</div>
      <div class="cz-list">
        {#if runOn && sel.panelStatus}
          {#if look}<K.Row label={tr(sel.panelStatus.text || '')} tone={{ ok: 'ok', warn: 'warn', crit: 'err', error: 'err' }[sel.panelStatus.tone] || ''} tallText />
          {:else}<div class="pp-st">
            <span class="pp-dot {sel.panelStatus.tone}"></span>
            <span class="pp-st-tx">{tr(sel.panelStatus.text || '')}</span>
          </div>{/if}
          {#each sel.panelStatus.items || [] as it}
            <div class="cz-kv"><span>{tr(it.label)}</span><b class:pp-tone-warn={it.tone === 'warn'} class:pp-tone-crit={it.tone === 'error'}>{tr(it.value)}</b></div>
          {/each}
        {/if}
        {#each runOn ? sel.processes || [] : [] as proc (proc.name)}
          <button class="cz-li act go" onclick={() => showLog(sel, proc)}>
            <span class="cz-li-tx"><span><span class="pp-dot {procTone(proc.state)}"></span>{t('子进程')} {proc.name}{#if proc.health}<span class="pp-tag" class:pp-tag-ok={proc.health.ok === true} class:pp-tag-bad={proc.health.ok === false}>{healthTag(proc.health)}</span>{/if}</span>
              <small>{PROC_STATE[proc.state] || proc.state}{proc.pid ? ' · pid ' + proc.pid : ''}{proc.restarts ? ' · ' + t('重启 {n} 次', { n: proc.restarts }) : ''}{proc.health?.restarts ? ' · ' + t('因健康检查未通过已重启 {n} 次', { n: proc.health.restarts }) : ''}{proc.lastExit != null && proc.state !== 'running' && proc.state !== 'unhealthy' ? ' · ' + t('上次退出码 {code}', { code: proc.lastExit }) : ''}</small>
              {#if proc.health && proc.health.ok === false && proc.health.lastError}<small class="pp-wrap pp-tone-crit">{t('健康检查：{reason}', { reason: tr(proc.health.lastError) })}{proc.health.fails ? ' · ' + t('连续 {n} 次未通过', { n: proc.health.fails }) : ''}</small>{/if}</span>
          </button>
        {/each}
        {#if logOn}
          <button class="cz-li act go" disabled={logBusy} onclick={() => showPluginLog(sel)}>
            <span class="cz-li-tx"><span>{t('插件日志')}</span>
              {#if !sel.hasLogs}<small>{t('暂无记录')}</small>{/if}</span>
          </button>
        {/if}
        {#each runOn ? sel.hooks || [] : [] as h (h.path)}
          <button class="cz-li act" onclick={() => copyText(h.path)}>
            <span class="cz-li-tx"><span>{tc('插件', '回调地址')} <span class="pp-mono">{h.methods.join('/')} {h.path}</span></span>
              <small>{h.verify.map((v) => ({ loopback: t('仅限本机直连'), secret: t('共享密钥'), hmac: t('HMAC 签名') }[v] || v)).join(' · ')}</small></span>
          </button>
        {/each}
      </div>
      {#if runOn && sel.actions?.length}
        <div class="pp-actbar">
          {#each sel.actions as a (a.id)}
            <button class="cz-btn" class:pp-danger={a.danger} disabled={D.busy[sel.id + ':' + a.id]} title={tr(a.desc || '')} onclick={() => runAct(sel, a)}>{tr(a.label)}</button>
          {/each}
        </div>
      {/if}
    {/if}

    <!-- 定时任务（ctx.schedule）：开发实例上默认不跑（enabled=false） -->
    {#if sel.active && sel.schedules?.length}
      <div class="cz-sec">{t('定时任务')}</div>
      <div class="cz-list">
        {#each sel.schedules as s (s.name)}
          <div class="cz-li">
            <span class="cz-li-tx"><span><span class="pp-dot {schTone(s)}"></span>{tr(s.label || s.name)}</span>
              <small>{tr(s.when || '')}{s.running ? ' · ' + t('正在运行') : !s.enabled ? ' · ' + t('开发实例中不运行') : s.next ? ' · ' + t('下次运行 {at}', { at: soon(s.next) }) : ''}</small>
              {#if s.lastRun}
                <small class="pp-wrap" class:pp-tone-crit={s.lastOk === false}>{t('上次运行 {at}', { at: relTime(s.lastRun) })}{s.lastOk === true ? ' · ' + t('成功') : s.lastOk === false ? ' · ' + (s.lastError ? t('失败：{reason}', { reason: tr(s.lastError) }) : t('失败')) : ''}</small>
              {/if}
            </span>
          </div>
        {/each}
      </div>
    {/if}

    <!-- 用量：用过 ctx.chat 的插件才有（核心记账） -->
    {#if sel.usage}
      <div class="cz-sec">{t('用量')}</div>
      <div class="cz-list">
        <div class="cz-kv"><span>{t('今天')}</span><b>{t('{n} 轮', { n: sel.usage.today?.turns || 0 })} · {usd(sel.usage.today?.costUsd)}</b></div>
        <div class="cz-kv"><span>{t('累计')}</span><b>{t('{n} 轮', { n: sel.usage.total?.turns || 0 })} · {usd(sel.usage.total?.costUsd)}</b></div>
      </div>
    {/if}

    <!-- 插件应用：主页上那枚图标的同一个应用，这里也能直接打开（插件关着时打不开：应用只在插件开着时登记） -->
    {#if apps.length}
      <div class="cz-sec">{tc('插件', '应用')}</div>
      <div class="cz-list">
        {#each apps as a (a.key)}
          {@const aic = appIcon(a)}
          <div class="cz-li">
            <span class="cz-tile sm pp-app-ic" aria-hidden="true">{#if aic.src}<img src={aic.src} alt="" draggable="false" />{:else}{@html aic.svg}{/if}</span>
            <span class="cz-li-tx"><span>{a.title}</span>{#if !sel.active}<small>{t('启用插件后可打开')}</small>{/if}</span>
            <button class="cz-btn sm" disabled={!sel.active} onclick={() => launchApp(a)}>{t('打开')}</button>
          </div>
        {/each}
      </div>
    {/if}

    {#if sel.ui?.panel && sel.active}
      <div class="cz-list pp-gap">
        <button class="cz-li act go" onclick={() => openPanel(sel)}><span class="cz-li-tx"><span>{t('打开「{name}」', { name: pPanelTitle(sel) })}</span></span></button>
        {#if look && !inAndroidApp()}{@render doing(t('在新窗口打开'), t('打开'), () => standalone(sel, 'panel'))}{:else if !inAndroidApp()}<button class="cz-li act" onclick={() => standalone(sel, 'panel')}><span class="cz-li-tx"><span>{t('在新窗口打开')}</span></span></button>{/if}
      </div>
    {/if}

    <PluginForm plugin={sel} {toast} {confirm} kit={K} {onguard} onSaved={(r) => apply(r)} />

    {#if sel.ui?.settings && sel.active}
      <div class="cz-sec">{t('更多设置')}</div>
      {#if inAndroidApp()}
        <div class="cz-list">{#if look}{@render doing(t('设置页'), t('打开'), () => standalone(sel, 'settings'))}{:else}<button class="cz-li act" onclick={() => standalone(sel, 'settings')}><span class="cz-li-tx"><span>{t('打开设置页')}</span></span></button>{/if}</div>
      {:else}
        {#key sel.id}<div class="pp-embed"><PluginFrame id={sel.id} page={sel.ui.settings} mode="embed" /></div>{/key}
      {/if}
    {/if}

    <div class="cz-sec">{t('信息')}</div>
    <div class="cz-list">
      <div class="cz-kv"><span>ID</span><b>{sel.id}</b></div>
      <div class="cz-kv"><span>{t('来源')}</span><b>{sel.market ? marketSource(sel) + ' · v' + sel.market.version : sel.override?.active ? t('内置 · 市场版 v{v}', { v: sel.override.version }) : SOURCE[sel.source] || sel.source}</b></div>
      {#if sel.dir}<div class="cz-kv"><span>{t('目录')}</span><b class="pp-mono">{sel.dir}</b></div>{/if}
      {#if sel.requires?.length}<div class="cz-kv"><span>{t('依赖')}</span><b>{sel.requires.map(nameOf).join('、')}</b></div>{/if}
      <div class="cz-kv"><span>{t('生效方式')}</span><b>{sel.restart ? t('重启 Bridge 后生效') : t('即时生效')}</b></div>
      {#if sel.homepage}<a class="cz-kv link" href={sel.homepage} target="_blank" rel="noopener"><span>{t('主页')}</span><b>{sel.homepage}</b>{@html ic('link')}</a>{/if}
    </div>

    {#if look && canPublish(sel)}<PublishEntry id={sel.id} seq={pubSeq} onOpen={openPublish} />{/if}
    {#if sel.source === 'installed' || sel.source === 'local'}
      <div class="cz-list pp-gap">
        {#if sel.github && look}{@render doing(t('检查更新'), t('检查'), () => checkUpd(sel), D.busy[sel.id + ':upd'], 'github.com/' + sel.github.github + (sel.github.ref ? '@' + sel.github.ref : ''))}{:else if sel.github}<button class="cz-li act" disabled={D.busy[sel.id + ':upd']} onclick={() => checkUpd(sel)}><span class="cz-li-tx"><span>{t('检查更新')}</span><small>github.com/{sel.github.github}{sel.github.ref ? '@' + sel.github.ref : ''}</small></span></button>{/if}
        {#if !sel.restart && look}{@render doing(t('重新加载'), t('加载'), () => reload(sel), D.busy[sel.id])}{:else if !sel.restart}<button class="cz-li act" disabled={D.busy[sel.id]} onclick={() => reload(sel)}><span class="cz-li-tx"><span>{t('重新加载')}</span></span></button>{/if}
        <button class="cz-li act danger" onclick={() => uninstall(sel)}><span class="cz-li-tx"><span>{sel.source === 'local' ? t('取消登记') : t('卸载')}</span></span></button>
      </div>
    {/if}
    {#if canPublish(sel) && !look}<PublishEntry id={sel.id} seq={pubSeq} onOpen={openPublish} />{/if}
  </div>
  {#if pubOpen && !look}<PublishSheet plugin={sel} name={pName(sel)} {toast} {confirm} onBack={closePublish} />{/if}
{/if}

{#if pubSel}<PublishSheet plugin={pubSel} name={pName(pubSel)} {toast} {confirm} {look} onBack={back} />{/if}
{#if look && !D.data && !D.loadErr && ['detail', 'publish'].includes(part)}{#each { length: 5 } as _, i (i)}<K.Row loading />{/each}{/if}
{#if look && part === 'entry' && !mkSel && !D.mkt && !D.mktErr}{#each { length: 5 } as _, i (i)}<K.Row loading />{/each}{/if}

{#snippet doing(label, word, go, busy = false, note = '')}
  <div class="cz-li"><span class="cz-li-tx"><span>{label}</span>{#if note}<small>{note}</small>{/if}</span><button class="cz-btn sm" disabled={busy} onclick={go}>{word}</button></div>
{/snippet}
{#snippet mkTile(x, lg = false)}
  <span class="cz-tile" class:lg class:pp-icon={!!mkIcon(x)}>{#if mkIcon(x)}<img src={mkIcon(x)} alt="" draggable="false" referrerpolicy="no-referrer" onerror={() => mkIconFail(x)} />{:else}{@html glyph(x)}{/if}</span>
{/snippet}

{#snippet mkCard(x)}
  {@const cm = isCommunity(x)}
  <div class="cz-card" class:pp-cmcard={cm} data-fk={'pl:' + x.id} role="button" tabindex="0" onclick={() => openMk(x)} onkeydown={(ev) => { if (ev.key === 'Enter') openMk(x); }}>
    {@render mkTile(x)}
    <div class="cz-body">
      <b class="cz-name">{mName(x)}</b>
      <p class="cz-desc">{mDesc(x)}</p>
      <span class="cz-foot">{#if !x.latest}<i class="pp-tg warn">{t('不可安装')}</i>{tr(x.blocked || t('与当前 Bridge 版本不兼容'))}
        {:else}{cm ? '@' + (x.publisher || '?') + ' · ' + kindText(x.latest.kind)
        : 'v' + x.latest.version + (x.author ? ' · ' + x.author : '')}{/if}</span>
    </div>
    {#if cm}<span class="pp-unrev">{t('未经人工审核')}</span>{/if}
    {#if x.latest}
      <!-- 装的时候「+」原地转圈，按钮大小不变 -->
      <button class="cz-add" disabled={D.busy['mk:' + x.id]} title={t('安装')} aria-label={t('安装 {name}', { name: mName(x) })}
        onclick={(ev) => { ev.stopPropagation(); mktInstall(x); }}>{#if D.busy['mk:' + x.id]}<span class="cz-spin" data-kit-live></span>{:else}{@html ic('plus', 2)}{/if}</button>
    {/if}
  </div>
{/snippet}

{#if mkSel && isCommunity(mkSel)}
  <CommunityDetail kit={K} x={mkSel} backLabel={mkFrom ? nameOf(mkFrom) : ''} busy={!!D.busy['mk:' + mkSel.id]} tile={mkTile}
    onBack={mkBack} onInstall={(x, v) => mktInstall(x, v)} onOpenInstalled={openInstalled} />
{:else if mkSel}
  <div class="pp-detail">
    {#if !look}<div class="cz-crumb"><button class="cz-back" onclick={mkBack}>{@html ic('back', 2)}<span>{mkFrom ? nameOf(mkFrom) : t('功能扩展')}</span></button></div>
    <div class="cz-dh">
      {@render mkTile(mkSel, true)}
      <div class="cz-dh-tx">
        <h2>{mName(mkSel)}</h2>
        <p>{t('插件市场')}{mkSel.latest ? ' · v' + mkSel.latest.version : ''}{mkSel.author ? ' · ' + mkSel.author : ''}</p>
      </div>
    </div>{/if}
    {#if mkSel.description}<p class="cz-lead">{mDesc(mkSel)}</p>{/if}
    {#if mkSel.blocked}<div class="pp-state">{tr(mkSel.blocked)}</div>{/if}
    {#if mkSel.state === 'taken'}<div class="pp-state">{t('此服务器上已有同 ID 的本机开发目录插件，请先取消登记，再从市场安装。')}</div>{/if}

    <div class="pp-actbar">
      {#if mkSel.latest && (mkSel.update || mkSel.state === 'none')}
        <button class="cz-btn pri" disabled={D.busy['mk:' + mkSel.id]} onclick={() => mktInstall(mkSel)}>{D.busy['mk:' + mkSel.id] ? t('正在安装…') : mkSel.state === 'none' ? t('安装 v{v}', { v: mkSel.latest.version }) : mkSel.builtin && !mkSel.current ? t('改用市场版 v{v}', { v: mkSel.latest.version }) : t('更新到 v{v}', { v: mkSel.latest.version })}</button>
      {/if}
      {#if mkSel.state !== 'none' && mkSel.state !== 'taken'}
        <button class="cz-btn" onclick={() => openInstalled(mkSel)}>{mkSel.builtin ? t('打开此功能') : t('打开已安装的插件')}</button>
      {/if}
    </div>
    {#if mkSel.current}<p class="cz-note">{mkSel.builtin ? (mkSel.state === 'override' ? t('当前使用市场版 v{v}。', { v: mkSel.current }) : t('已安装市场版 v{v}，当前使用内置版。', { v: mkSel.current })) : t('已安装 v{v}。', { v: mkSel.current })}</p>{/if}

    <div class="cz-sec">{t('版本历史')}</div>
    <div class="cz-list">
      {#each mkSel.versions as v (v.version)}
        <div class="cz-li pp-ver">
          <span class="cz-li-tx"><span>v{v.version}{#if v.version === mkSel.current}<span class="pp-tag">{t('当前')}</span>{/if}{#if v.date}<small class="pp-date">{v.date}</small>{/if}</span>
            <small>{v.notes ? tr(v.notes) : t('（无更新说明）')} · {kb(v.size)}</small>
            {#if v.problem}<small class="pp-warn">{tr(v.problem)}</small>{/if}</span>
          {#if !v.problem && v.version !== mkSel.current && mkSel.state !== 'taken'}
            <button class="cz-btn sm" disabled={D.busy['mk:' + mkSel.id]} onclick={() => mktInstall(mkSel, v.version)}>{t('安装此版本')}</button>
          {/if}
        </div>
      {/each}
    </div>

    <div class="cz-sec">{t('信息')}</div>
    <div class="cz-list">
      <div class="cz-kv"><span>ID</span><b>{mkSel.id}</b></div>
      {#if mkSel.author}<div class="cz-kv"><span>{t('作者')}</span><b>{mkSel.author}</b></div>{/if}
      {#if mkSel.homepage}<a class="cz-kv link" href={mkSel.homepage} target="_blank" rel="noopener"><span>{t('主页')}</span><b>{mkSel.homepage}</b>{@html ic('link')}</a>{/if}
    </div>
  </div>
{/if}

{#snippet mkGrid()}
  {#if mktBoth && !look}
    <div class="cz-chips pp-mkcats" role="tablist" aria-label={t('分类')} data-fk="mk:cats">
      {#each [['all', t('全部')], ['app', tc('插件', '应用')], ['other', t('其他')]] as [k, label] (k)}
        <button class="cz-chip" class:on={mktCat === k} role="tab" aria-selected={mktCat === k} onclick={() => flipList(() => { mktCat = k; })}>{label}</button>
      {/each}
    </div>
  {/if}
  {#if mktShown.length}
    <div class="cz-grid">{#each mktShown as x (x.channel + ':' + x.id)}{@render mkCard(x)}{/each}</div>
  {:else}
    <p class="pp-empty" data-fk="mk:state">{t('此类别暂无可安装的插件。')}</p>
  {/if}
{/snippet}
<!-- 市场里能装的：开着没有、读到没有、都装上了没有 -->
{#snippet mktBody()}
  {#if mktTab === 'community' && cmkt}
    {@const cm = cmkt.market || {}}
    {#if cm.off}
      <p class="pp-empty" data-fk="mk:state">{t('此服务器已关闭社区插件市场（config.json 中的 pluginMarket.community）。')}</p>
    {:else if D.mktErr || cm.error}
      <div class="cz-diag" data-fk="mk:state">{t('社区插件市场加载失败：{reason}', { reason: tr(D.mktErr || cm.error) })}</div>
    {:else if cm.empty}
      <p class="pp-empty" data-fk="mk:state">{t('社区插件市场暂无投稿。可在自行编写的插件详情中点击「发布到社区」。')}</p>
    {:else if mktNew.length}
      {@render mkGrid()}
    {:else if cm.ok}
      <p class="pp-empty" data-fk="mk:state">{(cmkt.plugins || []).length ? t('社区市场中的插件均已安装。') : t('社区市场暂无插件。')}</p>
    {/if}
  {:else if D.mkt?.market?.off}
    <p class="pp-empty" data-fk="mk:state">{t('此服务器已关闭插件市场（config.json 中的 pluginMarket）。')}</p>
  {:else}
    {#if D.mktErr || D.mkt?.market?.error}<div class="cz-diag" data-fk="mk:err">{t('插件市场加载失败：{reason}', { reason: tr(D.mktErr || D.mkt.market.error) })}</div>{/if}
    {#if mktNew.length}
      {@render mkGrid()}
    {:else if D.mkt?.market?.ok}
      <p class="pp-empty" data-fk="mk:state">{(D.mkt.plugins || []).length ? t('官方市场中的插件均已安装。') : t('官方市场暂无插件。')}</p>
    {:else if !D.mkt && !D.mktErr}
      {#if K}{#each { length: 3 } as _, i (i)}<K.Row loading />{/each}{:else}<p class="pp-empty" data-fk="mk:state">{t('正在加载…')}</p>{/if}
    {/if}
  {/if}
{/snippet}

{#if look}
  <div class="pp-list" bind:this={listEl}>
    {#if !D.data && ['installed', 'builtin'].includes(part)}
      {#if !D.loadErr}{#each { length: 3 } as _, i (i)}<K.Row loading />{/each}{/if}
    {:else if part === 'updates'}
      {#each mktUpdates as x (x.channel + ':' + x.id)}
        <K.Row label={mName(x)} sub={`${x.current ? 'v' + x.current : x.builtin ? t('内置版') : ''} → v${x.latest.version}${x.latest.notes ? ' · ' + tr(x.latest.notes) : ''}`} onclick={() => openMk(x)}>
          {#snippet trail()}<K.Act busy={!!D.busy['mk:' + x.id]} busyText={t('正在更新…')} onclick={() => mktInstall(x)}>{t('更新')}</K.Act>{/snippet}
        </K.Row>
      {/each}
    {:else if part === 'installed'}
      {#if thirdApps.length && thirdRest.length}
        <div class="cz-grid">{#each [...thirdApps, ...thirdRest] as p (p.id)}{@render card(p)}{/each}</div>
      {:else if thirdParty.length}<div class="cz-grid">{#each thirdParty as p (p.id)}{@render card(p)}{/each}</div>
      {:else}<K.Empty text={t('暂无已安装的插件')} />{/if}
    {:else if part === 'market'}
      {#if cmkt}<div class="cz-bar"><K.Seg options={[{ value: 'official', label: t('官方') }, { value: 'community', label: t('社区') }]} value={mktTab} tabs label={t('插件市场')} onchange={setTab} />{#if mktBoth}<K.Seg options={[{ value: 'all', label: t('全部') }, { value: 'app', label: tc('插件', '应用') }, { value: 'other', label: t('其他') }]} value={mktCat} label={t('分类')} onchange={(k) => flipList(() => { mktCat = k; })} />{/if}</div>{/if}
      {@render mktBody()}
    {:else if part === 'builtin'}
      <BuiltinDrawer kit={K} items={builtins} {mktOf} busy={D.busy} {ops} {nameOf} onopen={open} ontoggle={toggle} />
    {/if}
  </div>
{:else}
<!-- 列表在看详情时只藏不卸：抽屉开没开、分页扩展的数据都留着，返回时滚动位置也还原得回去。
     带 data-fk 的是 FLIP 的叶子（见 flipList）：卡片、标题行、说明、提示块、抽屉。 -->
<div class="pp-list" class:pp-hide={!!sel || !!mkSel} bind:this={listEl}>
  {#if D.loadErr}
    <div class="cz-empty">{D.loadErr}</div>
  {:else if !D.data}
    <div class="cz-empty">{t('正在加载…')}</div>
  {:else}
    {#if needRestart}
      <div class="pp-note" data-fk="note:restart" role="status">
        <i class="pp-tg warn">{t('待重启')}</i>
        <span class="pp-note-tx">{pendingN ? t('{n} 项更改将在重启 Bridge 后生效', { n: pendingN }) : t('更改将在重启 Bridge 后生效')}</span>
        <button class="cz-btn sm pri" class:pp-busy={restarting} disabled={restarting} onclick={restart}>{t('立即重启')}</button>
      </div>
    {/if}

    {#if mktUpdates.length}
      <div class="pp-upd" data-fk="note:upd" role="status">
        <div class="pp-upd-h"><b>{t('{n} 个插件可更新', { n: mktUpdates.length })}</b></div>
        {#each mktUpdates as x (x.channel + ':' + x.id)}
          <div class="pp-upd-row">
            <button class="pp-upd-tx" onclick={() => openMk(x)}>
              <span>{mName(x)}</span>
              <small>{isCommunity(x) ? t('社区') + ' · ' : ''}{x.current ? 'v' + x.current : x.builtin ? t('内置版') : ''} → v{x.latest.version}{x.latest.notes ? ' · ' + tr(x.latest.notes) : ''}</small>
            </button>
            <button class="cz-btn sm pri" class:pp-busy={D.busy['mk:' + x.id]} disabled={D.busy['mk:' + x.id]} onclick={() => mktInstall(x)}>{t('更新')}</button>
          </div>
        {/each}
      </div>
    {/if}

    <!-- ═══ 已安装的插件 ═══ -->
    <section class="pp-sec">
      <div class="ph" data-fk="ph:inst">
        <h3 class="cz-h">{t('已安装的插件')} {#if thirdParty.length}<span class="cz-n">{thirdParty.length}</span>{/if}</h3>
        <span class="grow"></span>
        <span class="pp-addw">
          <button class="cz-btn sm pp-addbtn" class:on={addOpen} aria-haspopup="menu" aria-expanded={addOpen} disabled={uploading || linking || ghBusy} onclick={() => (addOpen = !addOpen)}>
            {@html ic('plus', 2)}<span>{uploading || ghBusy ? t('安装中…') : t('添加')}</span><span class="pp-chev">{@html ic('chevDown', 2)}</span>
          </button>
          {#if addOpen}
            <div class="cz-pop pp-addpop" role="menu" transition:popIn>
              <button class="cz-mi" role="menuitem" onclick={() => { addOpen = false; fileInput?.click(); }}>{@html ic('upload')}<span class="pp-mi-tx">{t('上传 ZIP')}</span></button>
              <button class="cz-mi" role="menuitem" onclick={() => { addOpen = false; linkOpen = true; linkErr = ''; }}>{@html FOLDER}<span class="pp-mi-tx">{t('登记本机目录')}</span></button>
              <button class="cz-mi" role="menuitem" onclick={() => { addOpen = false; ghOpen = true; ghErr = ''; }}>{@html ic('link')}<span class="pp-mi-tx">{t('从 GitHub 安装')}</span></button>
            </div>
          {/if}
        </span>
      </div>
      {#if thirdParty.length}
        {#if thirdApps.length}
          <div class="cz-sec pp-subh" data-fk="sub:apps">{tc('插件', '应用')}</div>
          <div class="cz-grid">{#each thirdApps as p (p.id)}{@render card(p)}{/each}</div>
          {#if thirdRest.length}<div class="cz-sec pp-subh" data-fk="sub:rest">{t('其他')}</div>{/if}
        {/if}
        {#if thirdRest.length}<div class="cz-grid">{#each thirdRest as p (p.id)}{@render card(p)}{/each}</div>{/if}
      {:else}
        <p class="pp-empty" data-fk="empty:inst">{t('暂无已安装的插件。可从下方插件市场安装，或由 Claude 编写后登记。')}</p>
      {/if}
    </section>

    <!-- ═══ 分页扩展（装没装都在这一节）═══ -->
    {#if mods.data}
      <section class="pp-sec"><ModuleTiles {mods} /></section>
    {:else if mods.loadErr}
      <section class="pp-sec"><div class="cz-diag" data-fk="mods:err">{mods.loadErr}</div></section>
    {/if}

    <!-- ═══ 插件市场 ═══ -->
    <section class="pp-sec">
      <div class="ph" data-fk="ph:mkt">
        <h3 class="cz-h">{t('插件市场')} {#if mktNew.length}<span class="cz-n">{mktNew.length}</span>{/if}</h3>
        {#if cmkt}
          <!-- 官方 / 社区：选中的底块滑过去（两个钮等宽，只动 transform） -->
          <span class="pp-seg" role="tablist" aria-label={t('插件市场')}>
            <span class="pp-thumb" class:right={mktTab === 'community'} aria-hidden="true"></span>
            {#each [['official', t('官方')], ['community', t('社区')]] as [k, label] (k)}
              <button role="tab" class:on={mktTab === k} aria-selected={mktTab === k} onclick={() => setTab(k)}>{label}</button>
            {/each}
          </span>
        {/if}
        <span class="grow"></span>
        <button class="cz-btn sm pp-chk" class:pp-busy={D.mktBusy} disabled={D.mktBusy} title={mktIndexLine} onclick={() => loadMarket(true)}>{@html ic('refresh')}<span>{t('检查更新')}</span></button>
      </div>
      {@render mktBody()}
    </section>

    <!-- ═══ bridge 自带（默认折起）═══ -->
    <BuiltinDrawer bind:this={drawer} bind:open={drawerOpen} items={builtins} {mktOf} busy={D.busy} {nameOf} {ping} onopen={open} ontoggle={toggle} />
  {/if}
</div>
{/if}

<CzModal open={!!logOf} onclose={() => (logOf = null)} Pop={K?.Pop} cls="pp-logm" width={620} close={t('关闭')} label={t('日志')}>
    {#if logOf}
      {#if logOf.plugin}
        <h3>{t('「{name}」的日志', { name: pName(logOf.plugin) })}</h3>
        <div class="pp-logbar">
          <span>{t('仅显示警告和错误')}</span>
          <button class="cz-sw" class:on={logOf.level === 'warn'} role="switch" aria-checked={logOf.level === 'warn'} aria-label={t('仅显示警告和错误')} disabled={logBusy}
            onclick={() => showPluginLog(logOf.plugin, logOf.level === 'warn' ? '' : 'warn')}><span></span></button>
        </div>
        <pre class="pp-log">{logOf.lines.length ? logOf.lines.join('\n') : logOf.level ? t('（无警告或错误）') : t('（暂无记录）')}</pre>
        <div class="cz-acts">
          <button class="cz-btn" disabled={logBusy} onclick={() => showPluginLog(logOf.plugin, logOf.level)}>{t('刷新')}</button>
          <button class="cz-btn" onclick={() => (logOf = null)}>{t('关闭')}</button>
        </div>
      {:else}
        <h3>{t('子进程 {name} 的日志', { name: logOf.name })}</h3>
        <pre class="pp-log">{logOf.lines.length ? logOf.lines.join('\n') : t('（暂无输出）')}</pre>
        <div class="cz-acts"><button class="cz-btn" onclick={() => (logOf = null)}>{t('关闭')}</button></div>
      {/if}
    {/if}
</CzModal>

<CzModal open={ghOpen} onclose={() => (ghOpen = false)} close={t('关闭')}>
      <h3>{t('从 GitHub 安装插件')}</h3>
      <p class="cz-mdesc">{t('输入仓库地址：owner/repo、owner/repo@版本或仓库网址。未指定版本时安装最新 Release，无 Release 时使用默认分支。插件与 Bridge 在同一进程中运行、权限相同，请仅安装可信的插件。')}</p>
      <label class="cz-lab" for="pp-gh">{t('仓库')}</label>
      <input id="pp-gh" class="cz-in" bind:value={ghRepo} placeholder="someone/bridge-weather" onkeydown={(e) => { if (e.key === 'Enter') installGh(ghRepo); }} />
      {#if ghErr}<div class="cz-err">{ghErr}</div>{/if}
      <div class="cz-acts">
        <button class="cz-btn" onclick={() => (ghOpen = false)}>{t('取消')}</button>
        <button class="cz-btn pri" disabled={!ghRepo.trim() || ghBusy} onclick={() => installGh(ghRepo)}>{ghBusy ? t('正在安装…') : t('安装')}</button>
      </div>
</CzModal>

<CzModal open={linkOpen} onclose={() => (linkOpen = false)} close={t('关闭')}>
      <h3>{t('登记本机插件目录')}</h3>
      <p class="cz-mdesc">{t('输入服务器上插件目录的绝对路径，目录中需包含 bridge-plugin.json。代码从该目录加载，修改后点击「重新加载」即可生效，适用于插件开发。')}</p>
      <label class="cz-lab" for="pp-path">{t('目录')}</label>
      <input id="pp-path" class="cz-in" bind:value={linkPath} placeholder={t('例如：D:\\dev\\my-plugin')} onkeydown={(e) => { if (e.key === 'Enter') link(); }} />
      {#if linkErr}<div class="cz-err">{linkErr}</div>{/if}
      <div class="cz-acts">
        <button class="cz-btn" onclick={() => (linkOpen = false)}>{t('取消')}</button>
        <button class="cz-btn pri" disabled={!linkPath.trim() || linking} onclick={link}>{linking ? t('正在登记…') : t('登记')}</button>
      </div>
</CzModal>

<style>
  .pp-anchor { display: block; height: 0; }
  /* 应用类市场卡片的图片图标：铺满方块、圆角跟方块走；底色留着，透明图标不至于飘在卡片上 */
  .cz-tile.pp-icon { overflow: hidden; }
  .cz-tile.pp-icon img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .pp-mkcats { margin: 2px 0 12px; }
  /* 社区卡片角落那行「未经人工审核」：只是提醒，压到最淡，不用彩色 */
  .pp-cmcard { padding-bottom: 30px; }
  .pp-unrev { position: absolute; right: 18px; bottom: 12px; font-size: 11.5px; color: var(--cz-ink3); opacity: .75; pointer-events: none; }
  .pp-upd { padding: 12px 16px 4px; border-radius: 14px; background: var(--cz-card); box-shadow: inset 0 0 0 1px var(--cz-line2); }
  .pp-upd-h { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; margin-bottom: 6px; }
  .pp-upd-h b { font-size: 15px; }
  .pp-upd-row { display: flex; align-items: center; gap: 10px; padding: 9px 0; border-top: 1px solid var(--cz-line); }
  .pp-upd-h + .pp-upd-row { border-top: 0; }
  .pp-upd-tx { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; text-align: left; color: var(--cz-ink); font-size: 14.5px; }
  .pp-upd-tx small { color: var(--cz-ink2); font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pp-updtx { color: var(--cz-crit); font-weight: 600; }
  .pp-ver { display: flex; align-items: center; gap: 12px; }
  .pp-ver .cz-li-tx { flex: 1; min-width: 0; }
  .pp-tag { margin-left: 8px; padding: 1px 7px; border-radius: 6px; background: var(--cz-sel); color: var(--cz-ink2); font-size: 11.5px; font-weight: 500; vertical-align: 1px; }
  .pp-date { margin-left: 8px; color: var(--cz-ink3); font-size: 12px; }
  .pp-hide { display: none; }
  .pp-warn { color: var(--cz-warn); }
  .pp-state { margin: 4px 0 6px; padding: 10px 14px; border-radius: 10px; font-size: 13.5px; line-height: 1.55; color: var(--cz-warn);
    background: color-mix(in srgb, var(--cz-warn) 11%, transparent); overflow-wrap: anywhere; }
  .pp-state.err { color: var(--cz-crit); background: color-mix(in srgb, var(--cz-crit) 11%, transparent); }
  /* 清单体检：提示色（主题强调色淡底），比警告块低调 */
  .pp-state.pp-hint { color: var(--cz-ink2); background: color-mix(in srgb, var(--cz-accent) 8%, transparent); font-size: 13px; }
  .pp-hint-h { font-weight: 600; color: var(--cz-ink); margin-bottom: 2px; }
  .pp-hint ul { margin: 0; padding-left: 1.2em; }
  .pp-hint li { margin: 2px 0; }
  .pp-perm b { font-weight: 400; }
  /* .cz-li-tx small 默认单行截断；报错原因要能折行看全 */
  .cz-li-tx small.pp-wrap { white-space: normal; overflow-wrap: anywhere; line-height: 1.45; }
  .pp-tag.pp-tag-ok { color: var(--cz-ok, #5aa468); background: color-mix(in srgb, var(--cz-ok, #5aa468) 14%, transparent); }
  .pp-tag.pp-tag-bad { color: var(--cz-crit); background: color-mix(in srgb, var(--cz-crit) 12%, transparent); }
  .pp-logbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 6px; font-size: 13.5px; color: var(--cz-ink2); }
  .pp-gap { margin-top: 16px; }
  .pp-app-ic img { width: 22px; height: 22px; object-fit: contain; display: block; }
  .pp-mono { font-family: ui-monospace, "SF Mono", Consolas, monospace; font-size: 13px; }
  .pp-st { display: flex; align-items: center; gap: 10px; padding: 12px 16px; font-size: 15px; }
  .pp-st-tx { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .pp-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--cz-ink3); margin-right: 6px; flex: none; }
  .pp-st .pp-dot { margin-right: 0; }
  .pp-dot.ok { background: var(--cz-ok, #5aa468); } .pp-dot.warn { background: var(--cz-warn); } .pp-dot.crit, .pp-dot.error { background: var(--cz-crit); }
  .pp-tone-warn { color: var(--cz-warn); } .pp-tone-crit { color: var(--cz-crit); }
  .pp-actbar { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
  .pp-danger { color: var(--cz-crit); }
  .pp-embed { margin-top: 2px; }
  :global(.cz-modal.pp-logm) { width: min(760px, 94vw); }
  .pp-log { max-height: 60vh; overflow: auto; margin: 8px 0 0; padding: 10px 12px; border-radius: 8px; background: var(--cz-line);
    font: 12px/1.5 ui-monospace, "SF Mono", Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
  /* ═══ 2026-12 新排版 ═══ */
  .pp-list { position: relative; }   /* 走掉的卡片的克隆按它定位 */
  .pp-sec { margin-top: 34px; }
  .pp-list > .pp-sec:first-child { margin-top: 0; }
  .pp-note + .pp-sec, .pp-upd + .pp-sec { margin-top: 28px; }
  .pp-note + .pp-upd { margin-top: 12px; }
  .ph { display: flex; align-items: center; gap: 10px; min-height: 30px; margin: 0 0 14px; }
  .ph .grow { flex: 1; }
  .ph .cz-h { margin: 0; white-space: nowrap; }
  .pp-subh { margin: 6px 2px 10px; }
  .pp-empty { margin: 0 2px; font-size: 13.5px; line-height: 1.6; color: var(--cz-ink3); }
  .cz-grid + .pp-subh { margin-top: 22px; }
  /* 待重启：和卡片同一种面，状态只在标签上带颜色 */
  .pp-note { display: flex; align-items: center; gap: 12px; padding: 10px 10px 10px 14px; border-radius: 12px; background: var(--cz-card); box-shadow: inset 0 0 0 1px var(--cz-line2); }
  .pp-note-tx { flex: 1; min-width: 0; font-size: 14px; }
  /* 状态标签：整页只有它带颜色 */
  .pp-tg { display: inline-block; flex: none; padding: 0 6px; height: 18px; line-height: 18px; border-radius: 5px; font-style: normal; font-size: 11.5px; font-weight: 600; white-space: nowrap; }
  .pp-tg.crit { color: var(--cz-crit); background: color-mix(in srgb, var(--cz-crit) 13%, transparent); }
  .pp-tg.warn { color: var(--cz-warn); background: color-mix(in srgb, var(--cz-warn) 15%, transparent); }
  .pp-tg.upd { color: var(--cz-ink); background: var(--cz-sel); }
  .cz-foot .pp-tg { margin-right: 7px; vertical-align: 1px; }
  /* 添加菜单 */
  .pp-addw { position: relative; flex: none; }
  .pp-addbtn :global(svg) { width: 15px; height: 15px; }
  .pp-chev { display: inline-flex; margin: 0 -3px 0 -3px; opacity: .65; transition: transform .22s cubic-bezier(.3, .7, .2, 1.2); }
  .pp-chev :global(svg) { width: 13px; height: 13px; }
  .pp-addbtn.on { background: var(--cz-hover); }
  .pp-addbtn.on .pp-chev { transform: rotate(180deg); }
  .pp-addpop { min-width: 304px; transform-origin: top right; }
  .pp-mi-tx { display: flex; flex-direction: column; padding: 7px 0; line-height: 1.35; }
  /* 官方 / 社区：两个等宽的钮，选中的底块滑过去（只动 transform） */
  .pp-seg { position: relative; flex: none; display: inline-flex; padding: 3px; border-radius: 9px; background: var(--cz-field); box-shadow: inset 0 0 0 1px var(--cz-line); }
  .pp-seg button { position: relative; z-index: 1; width: 48px; height: 24px; border-radius: 6px; font-size: 13px; font-weight: 500; color: var(--cz-ink2); transition: color .16s ease; }
  .pp-seg button:hover, .pp-seg button.on { color: var(--cz-ink); }
  .pp-thumb { position: absolute; z-index: 0; top: 3px; left: 3px; width: 48px; height: 24px; border-radius: 6px; background: var(--cz-sel); box-shadow: inset 0 0 0 1px var(--cz-line2);
    transition: transform .34s cubic-bezier(.3, .8, .2, 1.08); }
  .pp-thumb.right { transform: translateX(48px); }
  .pp-chk :global(svg) { width: 14px; height: 14px; }
  /* 忙：字和图标留着占位、看不见，正中转圈（按钮宽度不跳） */
  .cz-btn.pp-busy { position: relative; color: transparent !important; }
  .cz-btn.pp-busy :global(svg) { opacity: 0; }
  .cz-btn.pp-busy::after { content: ''; position: absolute; left: 50%; top: 50%; width: 13px; height: 13px; margin: -6.5px 0 0 -6.5px; border-radius: 50%;
    border: 2px solid var(--cz-ink); border-right-color: transparent; opacity: .75; animation: cz-rot .8s linear infinite; }
  .cz-btn.pri.pp-busy::after { border-color: var(--cz-on-accent); border-right-color: transparent; }
  .cz-add :global(.cz-spin) { width: 15px; height: 15px; }
  :global(.cz-card.pp-flying) { z-index: 3; }
  @container (max-width: 420px) {
    .pp-chk > span { display: none; }
    .pp-chk { padding: 0 8px; }
    .pp-addpop { min-width: 272px; }
  }
</style>
