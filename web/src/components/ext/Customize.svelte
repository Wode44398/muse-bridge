<script>
  // 扩展（设置里的一个分区）—— 官方 Claude 桌面 App「自定义」页同款：
  //   顶部 = 类型标签（技能 / 连接器 / 插件 / 功能扩展）+「我的 / 发现」分段 + 搜索 / 筛选 / 排序 /「添加」菜单；
  //   发现 = 头图（From Anthropic）+「推荐给您」+ 全部，卡片两栏网格，右上「+」一键添加；
  //   我的 = 已装的同款卡片（右上是开关），点卡片在本页推入详情（生效 Agent / 文件 / 替换 / 下载 / 卸载）。
  // 2026-10-20 取代原 ExtensionsPage（盖在设置上的深色玻璃全屏层）：直接长在设置页里——
  //   桌面设置 = 「扩展」分区内容；手机设置 = 推入的子页；单 agent 设置 = 「自定义」分区。
  // 市场数据 = /api/extensions/market（服务端 ext-market.mjs：三个 Anthropic 官方公开市场 + 自加的 GitHub 市场）；
  // 已装数据 = /api/extensions*（admin 门，与以前同一套接口）。样式全在 ./cz.css（.cz 前缀），令牌按明暗就地定义。
  // 两个范围（标题旁的分段）：「我自用」= 只进管理员自己的会话；「全服统一」= 给服务器上所有成员加装（成员的 Claude
  // 会话与定时任务都加载，管理员自己也用得上）。列表、上传、市场「已添加」、包级批量都按当前范围走（?scope= / body.scope）。
  // 新设置外壳（skin='look'）：标题、类型标签归外壳；列表和每个详情各是一页（at 指着看哪一个），往里走、返回都交给 nav；
  // 几页共用一份数据（store），确认框、提示条用外壳那一套；控件换成 kit 里的，别的靠 ./look.css 换样子。
  import './cz.css';
  import { untrack } from 'svelte';
  import { ui, me, agentOn } from '../../lib/state.svelte.js';
  import { extensionsNav } from '../../lib/extensionsNav.svelte.js';
  import { pushBackLayer } from '../../lib/nav.js';
  import { api, authHeaders } from '../../lib/api.js';
  import { ExtStore, agentAllowed as allowed } from '../../lib/extStore.svelte.js';
  import { apiUrl } from '../../lib/server.js';
  import { renderMarkdown } from '../../lib/md.js';
  import { fileDrop } from '../../lib/dropPaste.js';
  import { t, tc, tr, locale, isEn } from '../../lib/i18n.js';
  import { ic, HERO_ART } from './icons.js';
  import CzModal from './CzModal.svelte';
  import PluginsPanel from './PluginsPanel.svelte';   // 功能扩展 = bridge 的插件（内含「分页扩展」一节）
  import ConnDetail from './ConnDetail.svelte';       // 连接器详情 = 官方同款控制面板（连接 / 断开 / 工具权限）
  import { mcpAuth, authFlow, connSid, reserveAuthWindow, startConnectorAuth, submitAuthUrl, confirmAuth, cancelAuth, openAuthPage } from '../../lib/mcpAuth.svelte.js';

  // title：自己画大标题（桌面 / 单 agent 设置）；手机设置页自带 iOS 大标题，传 false
  // skin='look' 时另收：type 哪一类；at 这一页看的是哪一个（{ k: 'item', id } | { k: 'pkg', pkg } | { k: 'mk', kind, key }，不给是列表）；
  // nav { open(at), tab(type), toast(话, 出错), confirm(问) }；live 这一页是不是看得见的那一页；
  // ops 开关、生效 agent、工具权限走设置唯一的写入口（settings/panels/ops.js），没写成、还没有结果的写在那一项上
  let { title = true, skin = '', type = '', at = null, store = null, kit: K = null, nav = null, live = true, ops = null } = $props();
  const look = untrack(() => skin) === 'look';
  const dark = $derived(ui.theme !== 'light');
  let rootEl = $state();

  // 成员登录时同一个面板走 /api/my-extensions*（routes/member-skills.mjs）：只有技能、只有「我的 / 发现」，生效 agent 只有
  // Claude 与 dimensio，不摆范围切换、不管市场源；管理员加装给全服的技能在「我的」下面只读列出。
  const member = me.kind === 'user';
  const B = member ? '/api/my-extensions' : '/api/extensions';
  const D = untrack(() => store) || new ExtStore(member);

  const errMsg = (e) => tr((e?.body && typeof e.body === 'object' ? e.body.error : typeof e?.body === 'string' ? e.body : '') || e?.message || String(e));

  // ═══ 范围 ═══
  const shared = $derived(D.scope === 'shared');
  // 没开多用户时「全服」只有管理员自己用得上，不摆这个切换（已经装过全服扩展的照样摆，免得找不着）
  const showScope = $derived(!member && (D.multiUser || D.counts.shared > 0 || shared));
  function setScope(v) {
    if (!D.switchScope(v)) return;
    stack = [];
    D.load();
    if (D.mk) D.loadMarket();
  }

  // ═══ 数据 ═══（lib/extStore；新外壳里由适配层在进页时取）
  const load = () => D.load(), loadMarket = (refresh = false) => D.loadMarket(refresh);
  if (!look) { load(); $effect(() => () => D.stop()); }

  // ═══ 类型 / 视图 ═══
  const TYPES = [
    { key: 'skill', label: t('技能'), glyph: 'skill' },
    { key: 'connector', label: t('连接器'), glyph: 'connector' },
    { key: 'plugin', label: look ? t('Claude 插件') : t('插件'), glyph: 'plugin' },
    { key: 'module', label: t('功能扩展'), glyph: 'box' },
  ].filter((x) => (!member || x.key === 'skill') && (!look || x.key !== 'module'));
  const glyphOf = (type) => TYPES.find((x) => x.key === type)?.glyph || 'box';
  let typeIn = $state(member ? 'skill' : extensionsNav.type || 'skill');
  const curType = $derived(look ? type || typeIn : typeIn);
  if (!look) extensionsNav.type = null;
  /** 换到某一类的「我的」：新外壳里类型是页上的标签 */
  function goMine(k) { view = 'mine'; if (look) nav?.tab(k); else typeIn = k; }
  const VIEW_KEY = 'bridge-ext-view';
  let view = $state((typeof localStorage !== 'undefined' && localStorage.getItem(VIEW_KEY)) || 'discover');
  $effect(() => { try { localStorage.setItem(VIEW_KEY, view); } catch {} });
  const isDiscover = $derived(view === 'discover' && curType !== 'module');
  $effect(() => { if ((look ? (at ? at.k === 'mk' : isDiscover) : isDiscover) && !D.mk) untrack(() => loadMarket()); });

  let query = $state('');
  let fMarket = $state('');      // 发现：来源市场
  let fCat = $state('');         // 发现：分类
  let fState = $state('');       // 我的：'' | on | off
  let sortBy = $state('rec');    // 发现：rec | name；我的：rec(=名称) | updated
  function setType(k) { typeIn = k; stack = []; fCat = ''; shown = PAGE; }

  // ═══ 文案 ═══
  const MARKET_LABEL = {
    'anthropics/claude-plugins-official': t('Anthropic 官方目录'),
    'anthropics/knowledge-work-plugins': t('Anthropic 知识工作'),
    'anthropics/skills': t('Anthropic Agent Skills'),
  };
  const mLabel = (repo) => MARKET_LABEL[repo] || repo;
  const CAT = {
    development: t('开发'), productivity: t('效率'), database: t('数据库'), monitoring: t('监控'), security: t('安全'),
    deployment: t('部署'), design: t('设计'), automation: t('自动化'), learning: t('学习'), testing: tc('扩展分类', '测试'),
    finance: t('金融'), location: t('位置'),
  };
  const catLabel = (c) => CAT[c] || c;
  const count = (type, n) => type === 'skill' ? t('{n} 个技能', { n }) : type === 'connector' ? t('{n} 个连接器', { n }) : t('{n} 个插件', { n });

  // ═══ 头图 / 推荐 ═══
  const HERO = {
    skill: { kind: 'skillpack', key: 'anthropics/knowledge-work-plugins::productivity', eyebrow: 'From Anthropic', title: 'Productivity',
      desc: t('用于管理任务、计划与跟进事项的日常工具集。'), art: 'checklist', tone: 'green' },
    connector: { kind: 'connector', key: 'anthropics/claude-plugins-official::context7::context7', eyebrow: 'Upstash', title: 'Context7',
      desc: t('将各类库最新版本的文档与代码示例实时引入对话，无需密钥。'), art: 'book', tone: 'blue' },
    plugin: { kind: 'plugin', key: 'anthropics/skills::document-skills', eyebrow: 'From Anthropic', title: 'Document Skills',
      desc: t('读取、编写与排版 Word、Excel、PowerPoint 和 PDF 文件。'), art: 'docs', tone: 'clay' },
  };
  const REC = {
    connector: ['context7', 'github', 'linear', 'notion', 'sentry', 'stripe', 'supabase', 'figma', 'atlassian', 'asana'],
    plugin: ['superpowers', 'frontend-design', 'code-review', 'feature-dev', 'pr-review-toolkit', 'commit-commands', 'security-guidance', 'skill-creator', 'claude-md-management', 'plugin-dev'],
  };
  const heroEntry = $derived.by(() => {
    const h = HERO[curType];
    if (!h || !D.mk) return null;
    const list = h.kind === 'connector' ? D.mk.connectors : D.mk.plugins;
    return list?.find((x) => x.key === h.key) || null;
  });

  // ═══ 发现：数据整形 ═══
  const marketList = $derived.by(() => {
    if (!D.mk) return [];
    if (curType === 'skill') return D.mk.skills || [];
    if (curType === 'connector') return D.mk.connectors || [];
    if (curType === 'plugin') {
      const seen = new Set();
      return (D.mk.plugins || []).filter((p) => (seen.has(p.name) ? false : (seen.add(p.name), true)));
    }
    return [];
  });
  const cats = $derived([...new Set(marketList.map((x) => x.category).filter(Boolean))].sort((a, b) => catLabel(a).localeCompare(catLabel(b))));
  const qlc = $derived(query.trim().toLowerCase());
  const hit = (s) => !qlc || s.toLowerCase().includes(qlc);
  const discFiltered = $derived(marketList.filter((x) => (!fMarket || x.market === fMarket) && (!fCat || x.category === fCat)
    && hit(`${x.name} ${x.title || ''} ${x.description || ''} ${x.pluginTitle || ''} ${x.host || ''}`)));
  const plainDiscover = $derived(!qlc && !fMarket && !fCat && sortBy === 'rec');
  const recList = $derived.by(() => {
    if (!plainDiscover) return [];
    if (curType === 'skill') return discFiltered.filter((x) => x.market === 'anthropics/skills');
    const names = REC[curType] || [];
    return names.map((n) => discFiltered.find((x) => x.name === n)).filter(Boolean);
  });
  const restList = $derived.by(() => {
    const rec = new Set(recList.map((x) => x.key));
    const arr = discFiltered.filter((x) => !rec.has(x.key));
    if (sortBy === 'name') return [...arr].sort((a, b) => (a.title || a.name).localeCompare(b.title || b.name));
    return arr;
  });
  const PAGE = 40;
  let shown = $state(PAGE);
  $effect(() => { qlc; fMarket; fCat; sortBy; curType; view; shown = PAGE; });
  function more(node) {
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) shown += PAGE; }, { rootMargin: '600px' });
    io.observe(node);
    return { destroy() { io.disconnect(); } };
  }

  // 已添加判定：服务端按来源给的 key + 同类型同名兜底
  const instSet = $derived(new Set(D.mk?.installed || []));
  function isInstalled(kind, e) {
    if (!e) return false;
    if (kind === 'skillpack') {
      const m = (D.mk?.skills || []).filter((s) => s.market === e.market && s.plugin === e.name);
      return m.length > 0 && m.every((s) => isInstalled('skill', s));
    }
    return instSet.has(`${kind}:${e.key}`) || D.items.some((x) => x.type === kind && x.name === e.name);
  }
  const srcKey = (it) => {
    const s = it?.source;
    if (!s?.market) return '';
    if (it.type === 'skill' && s.path) return `skill:${s.market}::${s.path}`;
    if (it.type === 'plugin' && s.plugin) return `plugin:${s.market}::${s.plugin}`;
    if (it.type === 'connector' && s.server) return `connector:${s.market}::${s.plugin}::${s.server}`;
    return '';
  };

  async function install(kind, e) {
    if (!e || D.busy[e.key] || isInstalled(kind, e)) return;
    // 远程连接器（不用填凭据的）：添加完直接去它的登录授权页——授权地址要等服务端几秒，先在这一下点击里占个标签
    const authNow = !member && kind === 'connector' && e.transport && e.transport !== 'stdio' && !needsCreds(e);
    let win = authNow ? reserveAuthWindow() : null;
    D.busy = { ...D.busy, [e.key]: true };
    try {
      const r = await api.post(B + '/market/install', { kind, key: e.key, scope: D.scope });
      const got = r.items || [];
      if (D.mk) D.mk = { ...D.mk, installed: [...(D.mk.installed || []), ...got.map(srcKey).filter(Boolean)] };
      await load();
      if (r.skipped?.length) showToast(t('已添加 {n} 项，跳过 {m} 项', { n: got.length, m: r.skipped.length }));
      else showToast(got.length > 1 ? t('已添加 {n} 项', { n: got.length }) : t('已添加「{name}」', { name: got[0]?.name || e.name }));
      // 连接器带 ${占位} 的凭据：直接打开编辑表单让人填
      const c = got.find((x) => x.type === 'connector');
      if (c && kind === 'connector' && needsCreds(e)) { const cur = D.items.find((x) => x.id === c.id); if (cur) openConnForm(cur); }
      else if (c && authNow) {
        // 落到它的控制面板（「我的」里），同时开始授权：不需要登录的服务端会直接回「已连接」并收掉占位标签
        showConn(c.id);
        startConnectorAuth(c.id, c.connector?.key, win);
        win = null;
      }
    } catch (err) { showToast(errMsg(err), true); }
    finally {
      if (win) { try { win.close(); } catch {} }
      const b = { ...D.busy }; delete b[e.key]; D.busy = b;
    }
  }

  // ═══ 连接器：状态 / 授权 / 工具权限 ═══
  // 状态与工具清单：服务端起短命 CLI 探（按身份缓存 1 分钟），只探远程连接器；授权完成的那一条直接用流程结局里的新状态
  const hasRemoteConn = $derived(D.items.some((x) => x.type === 'connector' && x.connector?.transport !== 'stdio'));
  async function loadConnSt(refresh = false) {
    if (member || D.connStBusy) return;
    D.connStBusy = true; D.connStAt = Date.now();
    try { const r = await api.get('/api/mcp-oauth/connectors' + (refresh ? '?refresh=1' : '')); D.connSt = { ...D.connSt, ...(r.statuses || {}) }; }
    catch (e) { if (refresh) showToast(errMsg(e), true); }
    finally { D.connStBusy = false; }
  }
  // 看到连接器（「我的」列表或某个连接器的面板）时取一次；30 秒内不重复取
  $effect(() => {
    if (member || !live || !D.loaded || !hasRemoteConn || curType !== 'connector') return;
    if (view !== 'mine' && selItem?.type !== 'connector') return;
    if (Date.now() - D.connStAt > 30_000) untrack(() => loadConnSt());
  });
  // 有连接失败的（多半是本机服务没开）：页面开着就每 15 秒复查一次，服务一起来状态自己变回已连接
  const anyConnFailed = $derived(Object.values(D.connSt).some((s) => s && s.status === 'failed'));
  $effect(() => {
    if (member || !live || !D.loaded || !anyConnFailed || curType !== 'connector') return;
    if (view !== 'mine' && selItem?.type !== 'connector') return;
    const tm = setInterval(() => { if (document.visibilityState === 'visible') loadConnSt(); }, 15_000);
    return () => clearInterval(tm);
  });
  // 扩展页发起的授权有了结局：把新状态写进来，再取一次服务端的（带「存没存令牌」）
  const seenFlows = new Set();
  $effect(() => {
    for (const [k, f] of Object.entries(mcpAuth.flows)) {
      if (!k.startsWith('ext:') || !['done', 'error', 'expired'].includes(f.status) || seenFlows.has(f.id + f.status)) continue;
      seenFlows.add(f.id + f.status);
      const id = k.slice(4, k.indexOf('|'));
      if (f.connector) D.connSt = { ...untrack(() => D.connSt), [id]: { ...(untrack(() => D.connSt[id]) || {}), ...f.connector } };
      if (f.status === 'done') { D.connStAt = 0; setTimeout(() => loadConnSt(), 300); }
    }
  });
  const connFlow = (it) => authFlow(connSid(it.id), it.connector?.key);
  // 列表里点「需要登录」时人不在控制面板上：授权没起来（如 Google 不支持动态注册）要用提示条说出来，别悄悄退回原状
  async function connect(it) {
    await startConnectorAuth(it.id, it.connector?.key, reserveAuthWindow());
    const f = connFlow(it);
    if (f && f.needsApp) openItem(it);   // 要先配 OAuth 应用：带到它的控制面板，配置那一节就在那里
    else if (f && f.status === 'error' && f.error) showToast(tr(f.error), true);
  }
  async function disconnect(it) {
    try {
      const r = await api.post('/api/mcp-oauth/disconnect', { connector: it.id });
      D.connSt = { ...D.connSt, [it.id]: r.status || { status: 'needs-auth' } };
      showToast(r.cleared ? t('已断开「{name}」', { name: it.name }) : t('未找到已保存的登录信息'), !r.cleared);
    } catch (e) { showToast(errMsg(e), true); }
  }
  async function setToolPolicy(it, map) {
    const prev = (look ? ops.at('policy', it.id).value : it.connector?.tools) || {};   // 前一次还没有结果时，在它上面接着改
    const next = { ...prev };
    for (const [k, v] of Object.entries(map)) { if (v === 'always_ask') delete next[k]; else next[k] = v; }
    if (look) { ops.set('policy', it.id, next); return; }
    patchItem({ ...it, connector: { ...it.connector, tools: next } });
    try { const r = await api.post(B + '/update', { id: it.id, toolPolicy: map }); patchItem(r.item); }
    catch (e) { patchItem({ ...it, connector: { ...it.connector, tools: prev } }); showToast(errMsg(e), true); }
  }
  // 「我的 › 连接器」表格的状态格
  function connCell(it) {
    if (!it.enabled) return { k: 'off', text: t('已停用') };
    if (it.connector?.transport === 'stdio') return { k: 'local', text: '—' };
    const f = connFlow(it);
    if (f && ['starting', 'waiting'].includes(f.status)) return { k: 'busy', text: t('等待授权') };
    if (f && f.status === 'error' && !f.needsApp) return { k: 'fail', text: t('授权失败'), tip: tr(f.error || '') };
    const s = D.connSt[it.id];
    if (s && s.status !== 'connected' && ((s.oauthApp && !s.oauthApp.configured) || f?.needsApp)) return { k: 'app', text: t('需要配置') };
    if (!s) return D.connStBusy ? { k: 'busy', text: '' } : { k: 'local', text: '—' };
    if (s.status === 'connected') return { k: 'ok', text: '' };
    if (s.status === 'needs-auth') return { k: 'auth', text: t('需要登录') };
    if (s.status === 'failed' && s.offline) return { k: 'local', text: t('未运行') };
    if (s.status === 'failed') return { k: 'fail', text: t('连接失败') };
    if (s.status === 'pending') return { k: 'busy', text: '' };
    return { k: 'local', text: '—' };
  }
  const mineConns = $derived(mineAll.filter((x) => (fState !== 'on' || x.enabled) && (fState !== 'off' || !x.enabled) && hit(`${x.name} ${x.description || ''} ${x.connector?.url || ''}`))
    .sort(sortBy === 'updated' ? (a, b) => (b.updated || 0) - (a.updated || 0) : (a, b) => a.name.localeCompare(b.name)));
  const needsCreds = (e) => Object.values({ ...(e.spec?.env || {}), ...(e.spec?.headers || {}) }).some((v) => /\$\{/.test(String(v)));

  // ═══ 我的：数据整形 ═══
  const mineAll = $derived(D.items.filter((x) => x.type === curType));
  const mineCards = $derived.by(() => {
    const groups = new Map();
    const loose = [];
    for (const x of mineAll) {
      if (fState === 'on' && !x.enabled) continue;
      if (fState === 'off' && x.enabled) continue;
      if (x.pkg) {
        if (!groups.has(x.pkg)) groups.set(x.pkg, []);
        groups.get(x.pkg).push(x);
      } else if (hit(`${x.name} ${x.description || ''}`)) loose.push({ k: 'item', id: x.id, name: x.name, updated: x.updated || 0, item: x });
    }
    const pk = [];
    for (const [pkg, members] of groups) {
      if (!hit(`${pkg} ${members.map((m) => m.name + ' ' + (m.description || '')).join(' ')}`)) continue;
      pk.push({ k: 'pkg', id: 'pkg:' + pkg, name: pkg, members, allOn: members.every((m) => m.enabled), updated: Math.max(0, ...members.map((m) => m.updated || 0)) });
    }
    const cmp = sortBy === 'updated' ? (a, b) => b.updated - a.updated : (a, b) => a.name.localeCompare(b.name);
    return [...pk.sort(cmp), ...loose.sort(cmp)];
  });
  const countOf = (k) => D.items.filter((x) => x.type === k).length;

  async function toggleEnabled(item, want) {
    const v = typeof want === 'boolean' ? want : !item.enabled;
    if (look) { ops.set('enabled', item.id, v); return; }
    D.items = D.items.map((x) => (x.id === item.id ? { ...x, enabled: v } : x));
    try { const r = await api.post(B + '/update', { id: item.id, enabled: v }); patchItem(r.item); }
    catch (e) { patchItem({ ...item, enabled: !v }); showToast(errMsg(e), true); }
  }
  function patchItem(item) { D.items = D.items.map((x) => (x.id === item.id ? item : x)); }
  const pkgMembers = (pkg) => D.items.filter((x) => x.pkg === pkg);
  async function togglePkg(pkg) {
    const ms = pkgMembers(pkg);
    const v = !ms.every((x) => x.enabled);
    if (look) { ops.set('pkg', pkg, v); return; }
    D.items = D.items.map((x) => (x.pkg === pkg ? { ...x, enabled: v } : x));
    try { await api.post(B + '/bulk', { pkg, scope: D.scope, action: v ? 'enable' : 'disable' }); }
    catch (e) { showToast(errMsg(e), true); }
    finally { await load(); }
  }

  // ═══ 生效 Agent ═══
  // 全服范围：成员的 Claude 与 dimensio 都加载；Codex 与 Antigravity 不支持多用户，勾选只影响管理员自己。成员面板：只有 Claude 与 dimensio
  const AGENTS = $derived([
    { key: 'claude', label: 'Claude Code' },
    { key: 'dimensio', label: 'dimensio' },
    { key: 'codex', label: 'Codex' },
    { key: 'agy', label: 'Antigravity' },
  ].filter((a) => (a.key === 'claude' || agentOn(a.key)) && (!member || (a.key !== 'codex' && a.key !== 'agy'))));
  const agentAllowed = (item, key) => allowed(D.support, item, key);
  function agentDeniedWhy(item, key) {
    if (item.type === 'plugin') return t('仅 Claude Code 支持插件');
    if (item.type === 'connector' && key === 'codex') return t('Codex 仅支持 stdio 连接器');
    if (item.type === 'connector' && key === 'agy') return t('Antigravity 仅支持 stdio 连接器');
    return t('不支持此类型');
  }
  async function toggleAgent(item, key) {
    if (!agentAllowed(item, key)) { showToast(agentDeniedWhy(item, key), true); return; }
    const v = !item.agents?.[key];
    try { const r = await api.post(B + '/update', { id: item.id, agents: { [key]: v } }); patchItem(r.item); }
    catch (e) { showToast(errMsg(e), true); }
  }
  function pkgAgentState(members, key) {
    const allowed = members.filter((x) => agentAllowed(x, key));
    if (!allowed.length) return 'na';
    const on = allowed.filter((x) => x.agents?.[key]).length;
    return on === 0 ? 'off' : on === allowed.length ? 'on' : 'mixed';
  }
  async function togglePkgAgent(pkg, key) {
    const st = pkgAgentState(pkgMembers(pkg), key);
    if (st === 'na') { showToast(t('包内无支持 {agent} 的扩展', { agent: AGENTS.find((a) => a.key === key)?.label ?? key }), true); return; }
    try { await api.post(B + '/bulk', { pkg, scope: D.scope, action: 'agents', agents: { [key]: st === 'off' } }); await load(); }
    catch (e) { showToast(errMsg(e), true); }
  }
  /** 新外壳：一项的状态摊给整行的开关 */
  const flat = (op) => ({ on: op.on, state: op.state, error: op.error, onretry: op.onretry, onrecheck: op.onrecheck, stale: op.stale });
  const agentTags = (it) => AGENTS.filter((a) => it.agents?.[a.key] && agentAllowed(it, a.key)).map((a) => a.label);

  // ═══ 详情栈（本页内推入）═══
  let stack = $state(untrack(() => (at ? [at] : [])));   // { k: 'item', id } | { k: 'pkg', pkg } | { k: 'mk', kind, key }
  const top = $derived(stack[stack.length - 1] || null);
  const selItem = $derived(top?.k === 'item' ? D.items.find((x) => x.id === top.id) || null : null);
  const selPkg = $derived(top?.k === 'pkg' ? top.pkg : null);
  const selPkgMembers = $derived(selPkg ? pkgMembers(selPkg) : []);
  const selMk = $derived.by(() => {
    if (top?.k !== 'mk' || !D.mk) return null;
    const list = top.kind === 'skill' ? D.mk.skills : top.kind === 'connector' ? D.mk.connectors : D.mk.plugins;
    return list?.find((x) => x.key === top.key) || null;
  });
  function toTop() {
    const sc = rootEl?.closest('.scroll, .pg-scroll, .main-scroll, .pg-body');
    if (sc) sc.scrollTop = 0;
  }
  function push(v) { if (look) { nav?.open(v); return; } stack = [...stack, v]; queueMicrotask(toTop); }
  /** 刚添加的连接器：打开它的控制面板 */
  function showConn(id) {
    if (look) { view = 'mine'; nav?.open({ k: 'item', id }); return; }
    typeIn = 'connector'; view = 'mine'; stack = [{ k: 'item', id }];
    queueMicrotask(toTop);
  }
  function pop() { stack = stack.slice(0, -1); }
  function openItem(it) { push({ k: 'item', id: it.id }); if (!look) loadFiles(it); }
  // 新外壳里详情单独一页：读到了是哪一个再取它的文件
  let filesOf = '';
  $effect(() => { const it = look ? selItem : null; if (it && it.id !== filesOf) untrack(() => { filesOf = it.id; loadFiles(it); }); });
  function openCard(c) { if (c.k === 'pkg') push({ k: 'pkg', pkg: c.name }); else openItem(c.item); }
  function openMk(kind, e) { push({ k: 'mk', kind, key: e.key }); }
  // 包被整包卸载 / 单项被卸载：栈里指向它的层自动退掉
  $effect(() => {
    if (!D.loaded || look) return;   // 新外壳里由适配层答「没有了」，外壳退回列表
    const ok = (v) => v.k === 'item' ? D.items.some((x) => x.id === v.id) : v.k === 'pkg' ? D.items.some((x) => x.pkg === v.pkg) : true;
    if (stack.some((v) => !ok(v))) stack = stack.filter(ok);
  });

  // 文件预览
  let files = $state([]);
  let fileSel = $state('');
  let fileText = $state('');
  let fileBusy = $state(false);
  const TEXT_RE = /\.(md|markdown|txt|json|jsonc|yaml|yml|toml|xml|csv|py|js|mjs|cjs|ts|tsx|jsx|sh|bash|ps1|bat|cmd|css|html|svelte|vue|sql|ini|cfg|conf|example)$/i;
  const isMd = (p) => /\.(md|markdown)$/i.test(p);
  // SKILL.md 开头的 YAML frontmatter 按 markdown 渲染会变成「横线 + 粗体大标题」，改成 yaml 代码块
  const fmBlock = (md) => String(md || '').replace(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/, (_, y) => '```yaml\n' + y + '\n```\n\n');
  async function loadFiles(item) {
    files = []; fileSel = ''; fileText = '';
    if (item.type === 'connector') return;
    try {
      const r = await api.get(B + '/files?id=' + encodeURIComponent(item.id));
      files = r.files || [];
      const first = files.find((f) => /(^|\/)SKILL\.md$/i.test(f.path)) || files.find((f) => /plugin\.json$/.test(f.path)) || files.find((f) => TEXT_RE.test(f.path));
      if (first) pickFile(item.id, first.path);
    } catch (e) { showToast(errMsg(e), true); }
  }
  async function pickFile(id, p) {
    fileSel = p; fileText = '';
    if (!TEXT_RE.test(p)) return;
    fileBusy = true;
    try { fileText = (await api.get(B + '/file?id=' + encodeURIComponent(id) + '&path=' + encodeURIComponent(p))).text || ''; }
    catch (e) { fileText = t('无法预览：{reason}', { reason: errMsg(e) }); }
    finally { fileBusy = false; }
  }

  // ═══ 上传 ═══
  let upOpen = $state(false), upBusy = $state(false), upErr = $state(''), upDrag = $state(false);
  let upType = $state('skill');
  let upReplace = $state(null);
  let upPkg = $state('');
  let upInput = $state();
  function openUpload(type, replaceItem = null) { upType = replaceItem ? replaceItem.type : type; upReplace = replaceItem; upPkg = ''; upErr = ''; upOpen = true; }
  async function doUpload(fs) {
    const f = fs && fs[0];
    if (!f || upBusy) return;
    const ok = upType === 'plugin' ? /\.zip$/i.test(f.name) : /\.(md|zip|skill)$/i.test(f.name);
    if (!ok) { upErr = upType === 'plugin' ? t('插件仅支持 .zip 文件') : t('技能仅支持 .md、.zip 或 .skill 文件'); return; }
    upBusy = true; upErr = '';
    try {
      const q = `${B}/upload?type=${upType}&name=${encodeURIComponent(f.name)}` + (upReplace ? `&replace=${encodeURIComponent(upReplace.id)}` : '') + (!upReplace && upPkg.trim() ? `&pkg=${encodeURIComponent(upPkg.trim())}` : '') + (!upReplace ? `&scope=${D.scope}` : '');
      const r = await api.post(q, f);
      upOpen = false;
      showToast(upReplace ? t('已替换「{name}」', { name: r.item.name }) : t('已添加「{name}」', { name: r.item.name }));
      await load();
      if (selItem && selItem.id === r.item.id) loadFiles(r.item);
      if (!upReplace) goMine(upType);
    } catch (e) { upErr = errMsg(e); }
    finally { upBusy = false; if (!upOpen) upReplace = null; }
  }

  // ═══ 连接器表单 ═══
  const emptyConn = () => ({ id: '', name: '', description: '', transport: 'stdio', command: '', argsText: '', envText: '', url: '', headersText: '' });
  let connOpen = $state(false), connBusy = $state(false), connErr = $state('');
  let conn = $state(emptyConn());
  const kvText = (o) => Object.entries(o || {}).map(([k, v]) => `${k}=${v}`).join('\n');
  const kvParse = (s) => {
    const o = {};
    for (const line of String(s || '').split('\n')) {
      const i = line.indexOf('=');
      if (i > 0) { const k = line.slice(0, i).trim(); if (k) o[k] = line.slice(i + 1).trim(); }
    }
    return o;
  };
  function openConnForm(item = null) {
    connErr = '';
    conn = item ? {
      id: item.id, name: item.name, description: item.description || '',
      transport: item.connector?.transport || 'stdio', command: item.connector?.command || '',
      argsText: (item.connector?.args || []).join('\n'), envText: kvText(item.connector?.env),
      url: item.connector?.url || '', headersText: kvText(item.connector?.headers),
    } : emptyConn();
    connOpen = true;
  }
  async function saveConn() {
    if (connBusy) return;
    connBusy = true; connErr = '';
    try {
      const body = {
        ...(conn.id ? { id: conn.id } : { scope: D.scope }),
        name: conn.name, description: conn.description, transport: conn.transport, command: conn.command,
        args: conn.argsText.split('\n').map((s) => s.trim()).filter(Boolean),
        env: kvParse(conn.envText), url: conn.url, headers: kvParse(conn.headersText),
      };
      const r = await api.post(B + '/connector', body);
      connOpen = false;
      showToast(conn.id ? t('已保存') : t('已添加「{name}」', { name: r.item.name }));
      await load();
      if (!conn.id) goMine('connector');
    } catch (e) { connErr = errMsg(e); }
    finally { connBusy = false; }
  }
  // 一键添加内置的本地连接器（现在只有 Figma 只读，用个人访问令牌；Muse 上令牌由平台保管，不用填）
  async function addPreset(preset) {
    try {
      const r = await api.post(B + '/connector-preset', { preset, scope: D.scope });
      await load();
      showConn(r.item.id);
      if (r.needsKey) {
        const cur = D.items.find((x) => x.id === r.item.id);
        if (cur) { openConnForm(cur); conn.envText = 'FIGMA_API_KEY='; }
      } else showToast(r.existed ? t('「{name}」已安装', { name: r.item.name }) : t('已添加「{name}」', { name: r.item.name }));
    } catch (e) { showToast(errMsg(e), true); }
  }
  const transLabel = { stdio: t('本地命令（stdio）'), http: t('远程 HTTP'), sse: t('远程 SSE') };

  // ═══ 市场源 ═══
  let srcOpen = $state(false), srcBusy = $state(false), srcErr = $state(''), srcRepo = $state('');
  async function addSource() {
    if (srcBusy || !srcRepo.trim()) return;
    srcBusy = true; srcErr = '';
    try {
      await api.post(B + '/market/sources', { action: 'add', repo: srcRepo.trim() });
      srcRepo = ''; showToast(t('已添加市场，正在获取内容…'));
      await loadMarket(true);
    } catch (e) { srcErr = errMsg(e); }
    finally { srcBusy = false; }
  }
  async function removeSource(repo) {
    if (look && !(await askConfirm({ title: t('移除市场「{name}」？', { name: mLabel(repo) }), desc: t('已添加的内容不受影响。'), yes: t('移除') }))) return;
    try { await api.post(B + '/market/sources', { action: 'remove', repo }); if (fMarket === repo) fMarket = ''; await loadMarket(true); }
    catch (e) { srcErr = errMsg(e); }
  }

  // ═══ 下载 / 卸载 ═══
  async function download(item) {
    try {
      const res = await fetch(apiUrl(B + '/download?id=' + encodeURIComponent(item.id)), { headers: authHeaders(), credentials: 'same-origin' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await res.blob());
      a.download = item.name + '.zip';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } catch (e) { showToast(t('下载失败：{reason}', { reason: errMsg(e) }), true); }
  }
  async function uninstall(item) {
    if (!(await askConfirm({ title: t('卸载「{name}」？', { name: item.name }), desc: shared ? t('将删除其全部文件，所有成员的会话将不再加载该扩展。此操作无法撤销。') : t('将删除其全部文件，并从所有 agent 中移除。此操作无法撤销。'), yes: t('卸载'), danger: true }))) return;
    try { await api.post(B + '/delete', { id: item.id }); showToast(t('已卸载')); await load(); if (D.mk) loadMarket(); }
    catch (e) { showToast(errMsg(e), true); }
  }
  async function pkgUninstall(pkg) {
    const n = pkgMembers(pkg).length;
    if (!(await askConfirm({ title: t('卸载整包「{name}」？', { name: pkg }), desc: shared ? t('将删除包内 {n} 个扩展的全部文件，所有成员的会话将不再加载这些扩展。此操作无法撤销。', { n }) : t('将删除包内 {n} 个扩展的全部文件，并从所有 agent 中移除。此操作无法撤销。', { n }), yes: t('卸载整包'), danger: true }))) return;
    try { await api.post(B + '/bulk', { pkg, scope: D.scope, action: 'delete' }); showToast(t('已卸载整包')); await load(); if (D.mk) loadMarket(); }
    catch (e) { showToast(errMsg(e), true); }
  }

  // ═══ toast / 确认 ═══
  let toast = $state({ on: false, msg: '', err: false });
  let toastTimer;
  function showToast(msg, err = false) {
    if (look) { nav?.toast(msg, err); return; }
    toast = { on: true, msg, err };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast = { ...toast, on: false }; }, 2800);
  }
  let confirmState = $state(null);
  const askConfirm = (opts) => (look ? nav.confirm(opts) : new Promise((resolve) => { confirmState = { ...opts, resolve }; }));
  function settleConfirm(v) { const r = confirmState?.resolve; confirmState = null; r && r(v); }

  // ═══ 弹出菜单（添加 / 筛选 / 排序）═══
  let pop_ = $state('');   // '' | add | filter | sort；新外壳里只有 add，是一个弹层
  let addEl = $state();
  function togglePop(k) { pop_ = pop_ === k ? '' : k; }
  function onWinDown(e) { if (pop_ && !look && !e.target.closest?.('.cz-pop, .cz-popbtn')) pop_ = ''; }

  // ═══ 返回：确认 → 弹窗 → 菜单 → 详情栈（设置页自己的返回在最后）═══
  // 新外壳里弹窗、菜单自己登记返回层，详情是单独的页
  const layerOpen = $derived(look ? false : !!confirmState || upOpen || connOpen || srcOpen || !!pop_ || stack.length > 0);
  const closeUp = () => { if (!upBusy) { upOpen = false; upReplace = null; } }, closeConn = () => { if (!connBusy) connOpen = false; }, closeSrc = () => { srcOpen = false; };
  function backOne() {
    if (confirmState) { settleConfirm(false); return; }
    if (upOpen) { if (!upBusy) { upOpen = false; upReplace = null; } return; }
    if (connOpen) { if (!connBusy) connOpen = false; return; }
    if (srcOpen) { srcOpen = false; return; }
    if (pop_) { pop_ = ''; return; }
    if (stack.length) pop();
  }
  $effect(() => { if (layerOpen) return pushBackLayer(backOne); });
  function onKey(e) {
    if (e.key !== 'Escape' || !layerOpen) return;
    e.preventDefault(); e.stopPropagation();
    backOne();
  }

  const fmtSize = (n) => !n ? '' : n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
  const fmtTime = (ts) => {
    if (!ts) return '';
    const d = new Date(ts);
    if (isNaN(d)) return '';
    if (!isEn()) return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
    return new Intl.DateTimeFormat(locale(), { year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric', month: 'short', day: 'numeric' }).format(d);
  };
  const typeLabel = (k) => TYPES.find((x) => x.key === k)?.label || '';
  const addLabel = $derived(curType === 'connector' ? t('添加连接器') : curType === 'plugin' ? t('上传插件') : t('上传技能'));
  function quickAdd() { if (curType === 'connector') openConnForm(); else openUpload(curType === 'plugin' ? 'plugin' : 'skill'); }
  const mkFoot = (kind, e) => kind === 'connector' ? (e.host || mLabel(e.market)) : kind === 'skill' ? `${e.pluginTitle} · ${mLabel(e.market)}` : (e.author || mLabel(e.market));
</script>

<!-- 捕获阶段先接 Esc：设置外壳在冒泡阶段听 Esc 关整页，面板里有层开着时先关面板自己的层 -->
<svelte:window onkeydowncapture={onKey} onpointerdown={onWinDown} />

<!-- ─────────── 片段 ─────────── -->
<!-- key、item：新外壳里它是适配层的哪一项（settings/adapters/skills） -->
{#snippet sw(on, onclick, label, key = '', item = '')}
  {#if K}{@const op = ops.at(key, item)}<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions --><span class="cz-stop" onclick={(e) => e.stopPropagation()}><K.Switch on={op.on} state={op.state} disabled={op.disabled} {label} onchange={(v) => ops.set(key, item, v)} /></span>{:else}<button class="cz-sw" class:on role="switch" aria-checked={on} aria-label={label} onclick={(e) => { e.stopPropagation(); onclick(); }}><span></span></button>{/if}
{/snippet}

<!-- 新外壳：详情顶上的总开关是一行；市场条目是一颗「添加」 -->
{#snippet topSwitch(key, item)}{@const op = ops.at(key, item)}<div class="cz-list cz-top"><K.ToggleRow label={t('启用')} {...flat(op)} onchange={(v) => ops.set(key, item, v)} /></div>{/snippet}

{#snippet mkCard(kind, e)}
  {@const inst = isInstalled(kind, e)}
  <div class="cz-card" role="button" tabindex="0" onclick={() => openMk(kind, e)} onkeydown={(ev) => { if (ev.key === 'Enter') openMk(kind, e); }}>
    <span class="cz-tile">{@html ic(glyphOf(kind))}</span>
    <div class="cz-body">
      <b class="cz-name">{e.title || e.name}</b>
      <p class="cz-desc">{e.description || (kind === 'connector' ? t('{plugin} 附带的 MCP 服务', { plugin: e.pluginTitle }) : '')}</p>
      <span class="cz-foot">{mkFoot(kind, e)}</span>
    </div>
    <button class="cz-add" class:done={inst} class:busy={D.busy[e.key]} disabled={inst || D.busy[e.key]}
      title={inst ? t('已添加') : t('添加')} aria-label={inst ? t('已添加') : t('添加 {name}', { name: e.title || e.name })}
      onclick={(ev) => { ev.stopPropagation(); install(kind, e); }}>
      {#if D.busy[e.key]}<span class="cz-spin"></span>{:else}{@html ic(inst ? 'check' : 'plus', 1.8)}{/if}
    </button>
  </div>
{/snippet}

{#snippet mineCard(c)}
  {@const on = c.k === 'pkg' ? c.allOn : c.item.enabled}
  {@const tags = c.k === 'pkg' ? AGENTS.filter((a) => ['on', 'mixed'].includes(pkgAgentState(c.members, a.key))).map((a) => a.label) : agentTags(c.item)}
  <div class="cz-card" class:off={!on} role="button" tabindex="0" onclick={() => openCard(c)} onkeydown={(ev) => { if (ev.key === 'Enter') openCard(c); }}>
    <span class="cz-tile">{@html ic(c.k === 'pkg' ? 'box' : glyphOf(curType))}</span>
    <div class="cz-body">
      <b class="cz-name">{c.name}</b>
      <p class="cz-desc">{c.k === 'pkg' ? count(curType, c.members.length) + (c.members.length ? ' · ' + c.members.slice(0, 4).map((m) => m.name).join(t('、')) + (c.members.length > 4 ? ' …' : '') : '') : (c.item.description || t('暂无描述'))}</p>
      {#snippet foot()}<span class="cz-foot">{on ? (tags.length ? tags.join(' · ') : t('未对任何 agent 生效')) : t('已停用')}</span>{/snippet}
      {#if K}{@const op = c.k === 'pkg' ? ops.at('pkg', c.name) : ops.at('enabled', c.item.id)}<K.Said state={op.state} error={op.error} onretry={op.onretry} onrecheck={op.onrecheck} children={foot} />{:else}{@render foot()}{/if}
    </div>
    {@render sw(on, () => (c.k === 'pkg' ? togglePkg(c.name) : toggleEnabled(c.item)), c.k === 'pkg' ? t('启用整包 {name}', { name: c.name }) : t('启用 {name}', { name: c.name }), c.k === 'pkg' ? 'pkg' : 'enabled', c.k === 'pkg' ? c.name : c.item.id)}
  </div>
{/snippet}

{#snippet agentRows(rows, key, of)}
  <div class="cz-list">
    {#if K}{#each rows as r (r.key)}{@const one = of + '\n' + r.key}{@const op = ops.at(key, one)}<K.ToggleRow mark={r.key} label={r.label} sub={r.sub} {...flat(op)} disabled={r.na || op.disabled} onchange={(v) => ops.set(key, one, v)} />{/each}{:else}
    {#each rows as r (r.key)}
      <button class="cz-li" class:dis={r.na} onclick={r.onclick}>
        <span class="cz-ck" class:on={r.state === 'on'} class:mixed={r.state === 'mixed'}>{#if r.state === 'on'}{@html ic('check', 2.4)}{:else if r.state === 'mixed'}<i></i>{/if}</span>
        <span class="cz-li-tx"><span>{r.label}</span>{#if r.sub}<small>{r.sub}</small>{/if}</span>
      </button>
    {/each}{/if}
  </div>
{/snippet}

<!-- ─────────── 主体 ─────────── -->
<div class="cz" class:light={!dark} class:czl={look} bind:this={rootEl}>
  {#if top}
    <!-- ═══ 详情 ═══ -->
    {#if !look}<div class="cz-crumb">
      <button class="cz-back" onclick={pop}>{@html ic('back', 2)}<span>{stack.length > 1 ? t('返回') : typeLabel(curType)}</span></button>
    </div>{/if}

    {#if selMk}
      {@const kind = top.kind}
      {@const inst = isInstalled(kind, selMk)}
      {#if !look}<div class="cz-dh">
        <span class="cz-tile lg">{@html ic(glyphOf(kind))}</span>
        <div class="cz-dh-tx">
          <h2>{selMk.title || selMk.name}</h2>
          <p>{mLabel(selMk.market)}{selMk.pluginTitle && kind !== 'plugin' ? ' · ' + selMk.pluginTitle : ''}</p>
        </div>
        <button class="cz-btn pri" disabled={inst || D.busy[selMk.key]} onclick={() => install(kind, selMk)}>
          {#if D.busy[selMk.key]}<span class="cz-spin"></span>{t('正在添加…')}{:else if inst}{@html ic('check', 2)}{t('已添加')}{:else}{t('添加')}{/if}
        </button>
      </div>{/if}
      {#if selMk.description}<p class="cz-lead sel-text">{selMk.description}</p>{/if}
      {#if K}<div class="cz-go"><K.Btn kind={inst ? 'plain' : 'main'} busy={!!D.busy[selMk.key]} busyText={t('正在添加…')} disabled={inst} onclick={() => install(kind, selMk)}>{inst ? t('已添加') : t('添加')}</K.Btn></div>{/if}
      <div class="cz-sec">{t('详情')}</div>
      <div class="cz-list">
        <div class="cz-kv"><span>{t('类型')}</span><b>{typeLabel(kind) || t('技能')}</b></div>
        <div class="cz-kv"><span>{t('来源')}</span><b>{mLabel(selMk.market)}</b></div>
        {#if kind !== 'plugin' && selMk.pluginTitle}<div class="cz-kv"><span>{t('所属插件')}</span><b>{selMk.pluginTitle}</b></div>{/if}
        {#if selMk.category}<div class="cz-kv"><span>{t('分类')}</span><b>{catLabel(selMk.category)}</b></div>{/if}
        {#if selMk.author}<div class="cz-kv"><span>{t('作者')}</span><b>{selMk.author}</b></div>{/if}
        {#if kind === 'connector'}
          <div class="cz-kv"><span>{tc('admin', '传输')}</span><b>{transLabel[selMk.transport] || selMk.transport}</b></div>
          <div class="cz-kv"><span>{selMk.transport === 'stdio' ? t('命令') : t('地址')}</span><b class="mono">{selMk.transport === 'stdio' ? `${selMk.spec?.command || ''} ${(selMk.spec?.args || []).join(' ')}` : selMk.spec?.url}</b></div>
        {/if}
        {#if kind === 'plugin'}
          {#if selMk.nSkills}<div class="cz-kv"><span>{t('包含技能')}</span><b>{selMk.nSkills}</b></div>{/if}
          {#if selMk.nConns}<div class="cz-kv"><span>{t('包含连接器')}</span><b>{selMk.nConns}</b></div>{/if}
          {#if selMk.srcKind === 'git'}<div class="cz-kv"><span>{t('代码位置')}</span><b>{t('外部仓库，添加时下载')}</b></div>{/if}
        {/if}
        {#if selMk.homepage}<a class="cz-kv link" href={selMk.homepage} target="_blank" rel="noopener noreferrer"><span>{t('主页')}</span><b>{selMk.homepage.replace(/^https?:\/\//, '')}</b>{@html ic('link')}</a>{/if}
      </div>
      {#if (kind === 'plugin' || kind === 'skillpack') && D.mk}
        {@const inner = (D.mk.skills || []).filter((s) => s.market === selMk.market && s.plugin === selMk.name)}
        {#if inner.length}
          <div class="cz-sec">{t('插件中的技能')}<span class="cz-n">{inner.length}</span></div>
          <div class="cz-chips">{#each inner as s (s.key)}<button class="cz-chip" onclick={() => openMk('skill', s)}>{s.name}</button>{/each}</div>
        {/if}
      {/if}
      {#if kind === 'plugin'}<p class="cz-note">{t('插件为 Claude Code 专属格式，仅对 Claude Code 生效。如需在 dimensio 或 Codex 中使用其中的技能，请在「技能」中单独添加。')}</p>{:else if kind === 'connector' && needsCreds(selMk)}<p class="cz-note">{t('此连接器需要填写凭据，添加后将打开编辑表单。')}</p>{/if}

    {:else if selPkg}
      {@const ms = selPkgMembers}
      {@const allOn = ms.every((x) => x.enabled)}
      {#if K}{@render topSwitch('pkg', selPkg)}{:else}<div class="cz-dh">
        <span class="cz-tile lg">{@html ic('box')}</span>
        <div class="cz-dh-tx">
          <h2>{selPkg}</h2>
          <p>{count(curType, ms.length)}{ms.reduce((s, x) => s + (x.size || 0), 0) ? ' · ' + fmtSize(ms.reduce((s, x) => s + (x.size || 0), 0)) : ''}</p>
        </div>
        {@render sw(allOn, () => togglePkg(selPkg), t('启用整包'))}
      </div>{/if}
      <div class="cz-sec">{t('生效 agent')}</div>
      {@render agentRows(AGENTS.map((a) => { const st = pkgAgentState(ms, a.key); return { key: a.key, label: a.label, state: st, na: st === 'na',
        sub: st === 'na' ? t('包内无支持此 agent 的扩展') : st === 'mixed' ? t('部分扩展已启用') : '', onclick: () => togglePkgAgent(selPkg, a.key) }; }), 'pkgAgent', selPkg)}
      <div class="cz-sec">{t('包内扩展')}<span class="cz-n">{ms.length}</span></div>
      <div class="cz-list">
        {#each ms as it (it.id)}
          <div class="cz-li row" role="button" tabindex="0" onclick={() => openItem(it)} onkeydown={(ev) => { if (ev.key === 'Enter') openItem(it); }}>
            <span class="cz-tile sm">{@html ic(glyphOf(it.type))}</span>
            <span class="cz-li-tx" class:dim={!it.enabled}><span>{it.name}</span><small>{it.description || t('暂无描述')}</small></span>
            {@render sw(it.enabled, () => toggleEnabled(it), t('启用 {name}', { name: it.name }), 'enabled', it.id)}
            <span class="cz-chev">{@html ic('chevRight')}</span>
          </div>
        {/each}
      </div>
      <div class="cz-sec">{t('管理')}</div>
      <div class="cz-list"><button class="cz-li act danger" onclick={() => pkgUninstall(selPkg)}><span class="cz-li-tx"><span>{t('卸载整包')}</span></span></button></div>

    {:else if selItem && selItem.type === 'connector'}
      {@const it = selItem}
      {@const fl = connFlow(it)}
      <ConnDetail {it} kit={K} op={look ? ops.at('enabled', it.id) : null} policy={look ? ops.at('policy', it.id) : null} st={D.connSt[it.id] || null} loading={D.connStBusy} flow={fl}
        onConnect={() => connect(it)} onDisconnect={() => disconnect(it)}
        onCancelAuth={() => cancelAuth(connSid(it.id), it.connector?.key)} onReopen={() => openAuthPage(fl?.authUrl)}
        onSubmitUrl={(u) => submitAuthUrl(connSid(it.id), it.connector?.key, u)} onConfirmWeb={() => confirmAuth(connSid(it.id), it.connector?.key)}
        onRefresh={() => loadConnSt(true)} onPolicy={(m) => setToolPolicy(it, m)}
        onEdit={() => openConnForm(it)} onToggle={(v) => toggleEnabled(it, v)} onUninstall={() => uninstall(it)}
        app={{ onSaved: () => { cancelAuth(connSid(it.id), it.connector?.key); loadConnSt(true); }, onToast: showToast, onConfirm: askConfirm }}>
        <div class="cz-sec">{t('生效 agent')}</div>
        {@render agentRows(AGENTS.map((a) => { const ok = agentAllowed(it, a.key); return { key: a.key, label: a.label, state: ok && it.agents?.[a.key] ? 'on' : 'off', na: !ok,
          sub: ok ? '' : agentDeniedWhy(it, a.key), onclick: () => toggleAgent(it, a.key) }; }), 'agent', it.id)}
        {#if !it.enabled && !look}<p class="cz-note">{t('此连接器当前已停用，对所有 agent 均不生效。')}</p>{/if}
        <div class="cz-sec">{t('连接配置')}<span class="cz-sp"></span><button class="cz-btn sm" onclick={() => openConnForm(it)}>{t('编辑')}</button></div>
        <div class="cz-list">
          <div class="cz-kv"><span>{tc('admin', '传输')}</span><b>{transLabel[it.connector?.transport] || it.connector?.transport}</b></div>
          {#if it.connector?.transport === 'stdio'}
            <div class="cz-kv"><span>{t('命令')}</span><b class="mono">{it.connector?.command} {(it.connector?.args || []).join(' ')}</b></div>
            {#if Object.keys(it.connector?.env || {}).length}<div class="cz-kv"><span>{t('环境变量')}</span><b class="mono">{Object.keys(it.connector.env).join(t('、'))}</b></div>{/if}
          {:else}
            <div class="cz-kv"><span>{t('地址')}</span><b class="mono">{it.connector?.url}</b></div>
            {#if Object.keys(it.connector?.headers || {}).length}<div class="cz-kv"><span>{t('请求头')}</span><b class="mono">{Object.keys(it.connector.headers).join(t('、'))}</b></div>{/if}
          {/if}
          {#if it.pkg}<div class="cz-kv"><span>{t('所属插件')}</span><b>{it.pkg}</b></div>{/if}
        </div>
        {#if look}<div class="cz-list pp-gap"><button class="cz-li act danger" onclick={() => uninstall(it)}><span class="cz-li-tx"><span>{t('卸载')}</span></span></button></div>{/if}
      </ConnDetail>

    {:else if selItem}
      {@const it = selItem}
      {#if K && it.description}<p class="cz-lead sel-text">{it.description}</p>{/if}
      {#if K}{@render topSwitch('enabled', it.id)}{:else}<div class="cz-dh">
        <span class="cz-tile lg">{@html ic(glyphOf(it.type))}</span>
        <div class="cz-dh-tx">
          <h2>{it.name}</h2>
          <p>
            {typeLabel(it.type)}{#if it.scope === 'shared'} · {t('全局')}{/if}{#if it.version} · v{it.version}{/if}{#if it.files} · {t('{n} 个文件', { n: it.files })}{/if}{#if it.size} · {fmtSize(it.size)}{/if}{#if it.updated} · {fmtTime(it.updated)}{/if}
            {#if it.pkg} · <button class="cz-inl" onclick={() => push({ k: 'pkg', pkg: it.pkg })}>{it.pkg}</button>{/if}
          </p>
        </div>
        {@render sw(it.enabled, () => toggleEnabled(it), t('启用'))}
      </div>{/if}
      {#if it.description && !look}<p class="cz-lead sel-text">{it.description}</p>{/if}
      <div class="cz-sec">{t('生效 agent')}</div>
      {@render agentRows(AGENTS.map((a) => { const ok = agentAllowed(it, a.key); return { key: a.key, label: a.label, state: ok && it.agents?.[a.key] ? 'on' : 'off', na: !ok,
        sub: ok ? '' : agentDeniedWhy(it, a.key), onclick: () => toggleAgent(it, a.key) }; }), 'agent', it.id)}
      {#if !it.enabled && !look}<p class="cz-note">{t('此扩展当前已停用，对所有 agent 均不生效。')}</p>{/if}
      {#if K && it.pkg}<div class="cz-list pp-gap"><K.Row label={t('所属包')} value={it.pkg} chev="go" onclick={() => push({ k: 'pkg', pkg: it.pkg })} /></div>{/if}

      {#if files.length}
        <div class="cz-sec">{tc('admin', '文件')}<span class="cz-n">{files.length}</span></div>
        <div class="cz-fchips">
          {#each files.slice(0, 60) as f (f.path)}<button class="cz-chip mono" class:on={fileSel === f.path} onclick={() => pickFile(it.id, f.path)}>{f.path}</button>{/each}
          {#if files.length > 60}<span class="cz-more">{t('… 共 {n} 个', { n: files.length })}</span>{/if}
        </div>
        <div class="cz-prev">
          {#if fileBusy}<div class="cz-empty">{t('正在读取…')}</div>
          {:else if !fileSel}<div class="cz-empty">{t('选择文件以预览')}</div>
          {:else if !TEXT_RE.test(fileSel)}<div class="cz-empty">{t('二进制文件 · {size}', { size: fmtSize(files.find((f) => f.path === fileSel)?.size || 0) })}</div>
          {:else if isMd(fileSel)}<div class="cz-md sel-text">{@html renderMarkdown(fmBlock(fileText))}</div>
          {:else}<pre class="cz-pre sel-text">{fileText}</pre>{/if}
        </div>
      {/if}

      <div class="cz-sec">{t('管理')}</div>
      <div class="cz-list">
        <button class="cz-li act" onclick={() => openUpload(it.type, it)}><span class="cz-li-tx"><span>{t('替换')}</span></span></button>
        <button class="cz-li act" onclick={() => download(it)}><span class="cz-li-tx"><span>{t('下载')}</span></span></button>
        <button class="cz-li act danger" onclick={() => uninstall(it)}><span class="cz-li-tx"><span>{t('卸载')}</span></span></button>
      </div>
    {:else if !look}
      <div class="cz-empty">{t('正在加载…')}</div>
    {:else if !(at?.k === 'mk' ? D.mkErr : D.loadErr)}{#each { length: 4 } as _, i (i)}<K.Row loading />{/each}
    {/if}

  {:else}
    <!-- ═══ 列表页 ═══ -->
    {#if !look && (title || showScope)}
      <div class="cz-head" class:notitle={!title}>
        {#if title}<h1 class="cz-title">{t('扩展')}</h1>{/if}
        {#if showScope}
          <div class="cz-seg cz-scope" role="tablist" aria-label={t('生效范围')}>
            <button role="tab" class:on={!shared} aria-selected={!shared} onclick={() => setScope('admin')}>{t('个人')}{#if D.counts.admin}<i>{D.counts.admin}</i>{/if}</button>
            <button role="tab" class:on={shared} aria-selected={shared} onclick={() => setScope('shared')}>{t('全局')}{#if D.counts.shared}<i>{D.counts.shared}</i>{/if}</button>
          </div>
        {/if}
      </div>
    {/if}
    {#if shared && curType !== 'module' && !D.multiUser}
      <p class="cz-scope-note">{@html ic('users', 1.6)}<span>{t('此服务器未启用多用户，全局扩展目前仅供你使用；启用多用户后，将加载到所有成员的 Claude 会话中。')}</span></p>
    {/if}

    <div class="cz-bar">
      {#if K}
        {#if showScope}<K.Seg options={[{ value: 'admin', label: t('个人') }, { value: 'shared', label: t('全局') }]} value={D.scope} label={t('生效范围')} onchange={setScope} />{/if}
        <K.Seg options={[{ value: 'mine', label: t('我的') }, { value: 'discover', label: t('发现') }]} value={view} tabs label={typeLabel(curType)} onchange={(v) => { view = v; sortBy = 'rec'; }} />
      {:else}
      <div class="cz-tabs" role="tablist">
        {#each TYPES as ty (ty.key)}
          <button role="tab" class="cz-tab" class:on={curType === ty.key} aria-selected={curType === ty.key} onclick={() => setType(ty.key)}>
            {ty.label}{#if ty.key !== 'module' && countOf(ty.key) && view === 'mine'}<i>{countOf(ty.key)}</i>{:else if ty.key === 'module' && me.pluginUpdates}<i class="cz-tab-upd" title={t('{n} 个插件有更新', { n: me.pluginUpdates })}>{me.pluginUpdates}</i>{/if}
          </button>
        {/each}
      </div>
      {/if}
      {#if curType !== 'module'}
        {#if !look}<span class="cz-vsep" aria-hidden="true"></span>
        <div class="cz-seg" role="tablist">
          <button role="tab" class:on={view === 'mine'} aria-selected={view === 'mine'} onclick={() => { view = 'mine'; sortBy = 'rec'; }}>{t('我的')}</button>
          <button role="tab" class:on={view === 'discover'} aria-selected={view === 'discover'} onclick={() => { view = 'discover'; sortBy = 'rec'; }}>{t('发现')}</button>
        </div>{/if}
        <span class="cz-grow"></span>
        {#if K}<span class="cz-addb" bind:this={addEl}><K.Btn kind="main" icon="plus" aria-haspopup="dialog" aria-expanded={pop_ === 'add'} onclick={() => togglePop('add')}>{t('添加')}</K.Btn></span>{/if}
        <div class="cz-tools" data-row={look ? 'skills.' + curType : null}>
          <label class="cz-search">
            {@html ic('search')}
            <input placeholder={t('搜索')} bind:value={query} spellcheck="false" autocomplete="off" />
            {#if query}<button class="cz-clr" aria-label={t('清除')} onclick={() => { query = ''; }}>{@html ic('x', 2)}</button>{/if}
          </label>
          {#if K}
            <!-- 新外壳：筛什么、怎么排直接写在外面，点开是多孔桥的下拉 -->
            <span class="cz-picks">
              {#if isDiscover}
                <K.Pick start label={t('来源')} options={[{ value: '', label: t('全部市场') }, ...(D.mk?.markets || []).filter((m) => m.ok).map((m) => ({ value: m.repo, label: mLabel(m.repo) }))]} value={fMarket} onchange={(v) => { fMarket = v; }} />
                {#if cats.length}<K.Pick start label={t('分类')} options={[{ value: '', label: t('全部分类') }, ...cats.map((c) => ({ value: c, label: catLabel(c) }))]} value={fCat} onchange={(v) => { fCat = v; }} />{/if}
              {:else}<K.Pick start label={t('状态')} options={[{ value: '', label: t('全部状态') }, { value: 'on', label: t('已启用') }, { value: 'off', label: t('已停用') }]} value={fState} onchange={(v) => { fState = v; }} />{/if}
              <K.Pick label={t('排序')} options={isDiscover ? [{ value: 'rec', label: t('推荐') }, { value: 'name', label: t('名称') }] : [{ value: 'rec', label: t('名称') }, { value: 'updated', label: t('最近更新') }]} value={sortBy} onchange={(v) => { sortBy = v; }} />
            </span>
          {:else}<button class="cz-ibtn cz-popbtn" class:on={pop_ === 'filter' || (isDiscover ? fMarket || fCat : fState)} title={t('筛选')} aria-label={t('筛选')} onclick={() => togglePop('filter')}>{@html ic('filter')}</button>
          <button class="cz-ibtn cz-popbtn" class:on={pop_ === 'sort' || sortBy !== 'rec'} title={t('排序')} aria-label={t('排序')} onclick={() => togglePop('sort')}>{@html ic('sort')}</button>
          <button class="cz-btn pri cz-popbtn" onclick={() => togglePop('add')}>{@html ic('plus', 2)}<span>{t('添加')}</span>{@html ic('chevDown', 2)}</button>{/if}

          {#if look}
          {:else if pop_ === 'filter'}
            <div class="cz-pop">
              {#if isDiscover}
                <div class="cz-pop-h">{t('来源')}</div>
                <button class="cz-mi" class:on={!fMarket} onclick={() => { fMarket = ''; }}>{t('全部市场')}{#if !fMarket}<span class="ck">{@html ic('check', 2)}</span>{/if}</button>
                {#each (D.mk?.markets || []).filter((m) => m.ok) as m (m.repo)}
                  <button class="cz-mi" class:on={fMarket === m.repo} onclick={() => { fMarket = m.repo; }}>{mLabel(m.repo)}{#if fMarket === m.repo}<span class="ck">{@html ic('check', 2)}</span>{/if}</button>
                {/each}
                {#if cats.length}
                  <div class="cz-pop-h">{t('分类')}</div>
                  <div class="cz-pop-chips">
                    <button class="cz-chip" class:on={!fCat} onclick={() => { fCat = ''; }}>{t('全部')}</button>
                    {#each cats as c (c)}<button class="cz-chip" class:on={fCat === c} onclick={() => { fCat = c; }}>{catLabel(c)}</button>{/each}
                  </div>
                {/if}
              {:else}
                <div class="cz-pop-h">{t('状态')}</div>
                {#each [['', t('全部')], ['on', t('已启用')], ['off', t('已停用')]] as [v, l] (v)}
                  <button class="cz-mi" class:on={fState === v} onclick={() => { fState = v; pop_ = ''; }}>{l}{#if fState === v}<span class="ck">{@html ic('check', 2)}</span>{/if}</button>
                {/each}
              {/if}
            </div>
          {:else if pop_ === 'sort'}
            <div class="cz-pop narrow">
              {#each (isDiscover ? [['rec', t('推荐')], ['name', t('名称')]] : [['rec', t('名称')], ['updated', t('最近更新')]]) as [v, l] (v)}
                <button class="cz-mi" class:on={sortBy === v} onclick={() => { sortBy = v; pop_ = ''; }}>{l}{#if sortBy === v}<span class="ck">{@html ic('check', 2)}</span>{/if}</button>
              {/each}
            </div>
          {:else if pop_ === 'add'}
            <div class="cz-pop">
              <button class="cz-mi" onclick={() => { pop_ = ''; openUpload('skill'); }}>{@html ic('skill')}{t('上传技能')}</button>
              {#if !member}
              <button class="cz-mi" onclick={() => { pop_ = ''; openConnForm(); }}>{@html ic('connector')}{t('添加连接器')}</button>
              <button class="cz-mi" onclick={() => { pop_ = ''; addPreset('figma-pat'); }}>{@html ic('connector')}{t('添加 Figma（个人访问令牌）')}</button>
              <button class="cz-mi" onclick={() => { pop_ = ''; openUpload('plugin'); }}>{@html ic('plugin')}{t('上传插件')}</button>
              <div class="cz-pop-sep"></div>
              <button class="cz-mi" onclick={() => { pop_ = ''; srcErr = ''; srcOpen = true; if (!D.mk) loadMarket(); }}>{@html ic('store')}{t('管理市场…')}</button>
              <button class="cz-mi" onclick={() => { pop_ = ''; view = 'discover'; loadMarket(true); }}>{@html ic('refresh')}{t('刷新市场')}</button>
              {/if}
            </div>
          {/if}
        </div>
      {/if}
    </div>

    {#if curType === 'module'}
      <PluginsPanel toast={showToast} confirm={askConfirm} />

    {:else if isDiscover}
      <!-- ═══ 发现 ═══ -->
      {#if !D.mk && D.mkErr}
        <div class="cz-empty">{D.mkErr}<br /><button class="cz-btn sm" onclick={() => loadMarket()}>{t('重试')}</button></div>
      {:else if !D.mk || (D.mk.building && !marketList.length)}
        {#if K}{#each { length: 6 } as _, i (i)}<K.Row loading />{/each}{:else}
        <div class="cz-loading"><span class="cz-spin"></span>{t('正在从 GitHub 获取官方市场…')}</div>
        <div class="cz-grid">{#each Array(6) as _, i (i)}<div class="cz-card skel"><span class="cz-tile"></span><div class="cz-body"><i></i><i></i><i></i></div></div>{/each}</div>{/if}
      {:else}
        {#if D.mk.error && !marketList.length}<div class="cz-diag">{tr(D.mk.error)}</div>{/if}
        {#each (D.mk.markets || []).filter((m) => !m.ok) as m (m.repo)}<div class="cz-diag">{t('「{name}」获取失败：{reason}', { name: mLabel(m.repo), reason: tr(m.error || '') })}</div>{/each}

        {#if look && plainDiscover && heroEntry && HERO[curType].kind === 'skillpack'}
          <h3 class="cz-h">{t('技能包')}</h3>
          <div class="cz-grid">{@render mkCard('skillpack', heroEntry)}</div>
        {:else if !look && plainDiscover && heroEntry}
          {@const h = HERO[curType]}
          {@const inst = isInstalled(h.kind, heroEntry)}
          <div class="cz-hero tone-{h.tone}">
            <div class="cz-hero-tx">
              <span class="cz-eyebrow">{h.eyebrow}</span>
              <h2>{h.title}</h2>
              <p>{h.desc}</p>
              <button class="cz-hero-btn" disabled={inst || D.busy[heroEntry.key]} onclick={() => install(h.kind, heroEntry)}>
                {#if D.busy[heroEntry.key]}<span class="cz-spin"></span>{t('正在添加…')}{:else if inst}{t('已添加')}{:else}{t('添加')}{/if}
              </button>
            </div>
            <div class="cz-hero-art">{@html HERO_ART[h.art]}</div>
          </div>
        {/if}

        {#if recList.length}
          <h3 class="cz-h">{t('为你推荐')}</h3>
          <div class="cz-grid">{#each recList as e (e.key)}{@render mkCard(curType, e)}{/each}</div>
        {/if}
        {#if !look || restList.length || !recList.length}
        <h3 class="cz-h">{plainDiscover ? (curType === 'skill' ? t('全部技能') : curType === 'connector' ? t('全部连接器') : t('全部插件')) : t('{n} 个结果', { n: restList.length })}{#if plainDiscover}<span class="cz-n">{restList.length}</span>{/if}</h3>
        {#if restList.length}
          <div class="cz-grid">{#each restList.slice(0, shown) as e (e.key)}{@render mkCard(curType, e)}{/each}</div>
          {#if shown < restList.length}<div class="cz-sentinel" use:more></div>{/if}
        {:else}
          <div class="cz-empty">{t('无匹配结果')}</div>
        {/if}
        {/if}
        {#if D.mk.building}<p class="cz-note">{t('正在更新…')}</p>{/if}
      {/if}

    {:else}
      <!-- ═══ 我的 ═══ -->
      {#each D.diagnostics.filter((d) => !d.id || D.items.find((x) => x.id === d.id)?.type === curType) as d, i (i)}
        <div class="cz-diag" class:err={d.level === 'error'}>{tr(d.msg)}</div>
      {/each}
      {#if !D.loaded}
        {#if K}{#each { length: 4 } as _, i (i)}<K.Row loading />{/each}{:else}<div class="cz-empty">{t('正在加载…')}</div>{/if}
      {:else if D.loadErr && !(look && D.items.length)}
        {#if !look}<div class="cz-empty">{D.loadErr}</div>{/if}
      {:else if !mineAll.length}
        <div class="cz-blank">
          <span class="cz-tile lg">{@html ic(glyphOf(curType))}</span>
          <b>{curType === 'skill' ? t('暂无技能') : curType === 'connector' ? t('暂无连接器') : t('暂无插件')}</b>
          <div class="cz-blank-acts">
            <button class="cz-btn pri" onclick={() => { view = 'discover'; }}>{t('浏览发现')}</button>
            <button class="cz-btn" onclick={quickAdd}>{addLabel}</button>
          </div>
        </div>
      {:else if curType === 'connector'}
        <!-- 官方「Connectors › Yours」同款：连接器 / 类型 / 状态 三列表格，点一行进它的控制面板 -->
        {#if !mineConns.length}
          <div class="cz-empty">{t('无匹配结果')}</div>
        {:else}
          <div class="cz-table" role="table">
            <div class="cz-tr th" role="row"><span role="columnheader">{t('连接器')}</span><span role="columnheader">{t('类型')}</span><span role="columnheader">{t('状态')}</span></div>
            {#each mineConns as it (it.id)}
              {@const cell = connCell(it)}
              <div class="cz-tr" class:off={!it.enabled} role="row" tabindex="0" onclick={() => openItem(it)} onkeydown={(ev) => { if (ev.key === 'Enter') openItem(it); }}>
                <span class="cz-td nm" role="cell"><span class="cz-tile xs">{@html ic('connector')}</span><b>{it.name}</b></span>
                <span class="cz-td" role="cell">{it.connector?.transport === 'stdio' ? t('本地') : t('远程')}</span>
                <span class="cz-td st k-{cell.k}" role="cell" title={cell.tip || undefined}>
                  {#if cell.k === 'ok'}{@html ic('check', 2)}
                  {:else if cell.k === 'busy'}<span class="cz-spin"></span>{cell.text}
                  {:else if cell.k === 'auth'}<button class="cz-link" onclick={(ev) => { ev.stopPropagation(); connect(it); }}>{cell.text}</button>
                  {:else if cell.k === 'app'}<button class="cz-link" onclick={(ev) => { ev.stopPropagation(); openItem(it); }}>{cell.text}</button>
                  {:else}{cell.text}{/if}
                </span>
              </div>
            {/each}
          </div>
        {/if}
      {:else if !mineCards.length}
        <div class="cz-empty">{t('无匹配结果')}</div>
      {:else}
        <div class="cz-grid">{#each mineCards as c (c.id)}{@render mineCard(c)}{/each}</div>
      {/if}
      {#if member && D.loaded && D.sharedSkills.length}
        {@const list = D.sharedSkills.filter((x) => hit(`${x.name} ${x.description}`))}
        <h3 class="cz-h">{t('服务器统一提供')}<span class="cz-n">{D.sharedSkills.length}</span></h3>
        {#if list.length}
          <div class="cz-grid">
            {#each list as x (x.name)}
              {@const tags = AGENTS.filter((a) => x.agents?.[a.key]).map((a) => a.label)}
              <div class="cz-card static">
                <span class="cz-tile">{@html ic('skill')}</span>
                <div class="cz-body">
                  <b class="cz-name">{x.name}</b>
                  <p class="cz-desc">{x.description || t('暂无描述')}</p>
                  <span class="cz-foot">{tags.length ? tags.join(' · ') : t('未对任何 agent 生效')}</span>
                </div>
              </div>
            {/each}
          </div>
        {/if}
      {/if}
    {/if}
  {/if}

  <!-- ═══ 弹窗 ═══ -->
  {#if look}
    {#snippet add(icon, label, run)}<button type="button" class="lk-mrow" onclick={() => { pop_ = ''; run(); }}><span class="cz-mico">{@html ic(icon)}</span>{label}</button>{/snippet}
    <CzModal open={pop_ === 'add'} onclose={() => { pop_ = ''; }} Pop={K.Pop} width={320} from={addEl} label={t('添加')}>
      <h3>{t('添加')}</h3>
      {@render add('skill', t('上传技能'), () => openUpload('skill'))}
      {#if !member}
        {@render add('connector', t('添加连接器'), () => openConnForm())}
        {@render add('connector', t('添加 Figma（个人访问令牌）'), () => addPreset('figma-pat'))}
        {@render add('plugin', t('上传插件'), () => openUpload('plugin'))}
        {@render add('store', t('管理 Claude 插件市场'), () => { srcErr = ''; srcOpen = true; if (!D.mk) loadMarket(); })}
        {@render add('refresh', t('刷新市场'), () => { view = 'discover'; loadMarket(true); })}
      {/if}
    </CzModal>
  {/if}
  <CzModal open={upOpen} onclose={closeUp} Pop={K?.Pop} close={t('取消')} label={upReplace ? t('替换「{name}」', { name: upReplace.name }) : addLabel}>
        <h3>{upReplace ? t('替换「{name}」', { name: upReplace.name }) : upType === 'plugin' ? t('上传插件') : t('上传技能')}{#if shared && !upReplace}<span class="cz-h3tag">{t('全局')}</span>{/if}</h3>
        <button class="cz-drop" class:drag={upDrag} class:busy={upBusy}
          use:fileDrop={{ onEnter: () => { upDrag = true; }, onLeave: () => { upDrag = false; }, onDrop: doUpload }}
          onclick={() => upInput && upInput.click()}>
          {#if upBusy}<span class="cz-spin lg"></span><span>{t('正在上传并解析…')}</span>
          {:else}{@html ic('upload', 1.5)}<span>{t('将文件拖放到此处，或点击选择')}</span>{/if}
        </button>
        <input bind:this={upInput} type="file" accept={upType === 'plugin' ? '.zip' : '.md,.zip,.skill'} hidden onchange={(e) => { const fs = [...(e.target.files || [])]; e.target.value = ''; doUpload(fs); }} />
        {#if !upReplace}
          <label class="cz-lab" for="cz-uppkg">{t('所属包（可选）')}</label>
          <input id="cz-uppkg" class="cz-in" placeholder={t('包名相同的扩展将归为一组管理；留空则单独管理')} bind:value={upPkg} />
        {/if}
        <p class="cz-req">{upType === 'plugin' ? t('文件要求：.zip 包内需含 .claude-plugin/plugin.json') : t('文件要求：.md 文件需含 YAML frontmatter 的 name 与 description；.zip / .skill 包内需含 SKILL.md')}</p>
        {#if upErr}<div class="cz-err">{upErr}</div>{/if}
        <div class="cz-acts"><button class="cz-btn" disabled={upBusy} onclick={() => { upOpen = false; upReplace = null; }}>{t('取消')}</button></div>
  </CzModal>

  <CzModal open={connOpen} onclose={closeConn} Pop={K?.Pop} cls="tall" close={t('取消')} label={conn.id ? t('编辑连接器') : t('添加连接器')}>
        <h3>{conn.id ? t('编辑连接器') : t('添加连接器')}{#if shared && !conn.id}<span class="cz-h3tag">{t('全局')}</span>{/if}</h3>
        <label class="cz-lab" for="cz-cn">{t('名称')}</label>
        <input id="cz-cn" class="cz-in" placeholder={t('例如：github-mcp')} bind:value={conn.name} />
        <label class="cz-lab" for="cz-cd">{t('描述（可选）')}</label>
        <input id="cz-cd" class="cz-in" placeholder={t('简要说明提供的工具')} bind:value={conn.description} />
        <span class="cz-lab">{tc('admin', '传输')}</span>
        <div class="cz-chips">
          {#if K}<K.Seg label={tc('admin', '传输')} options={['stdio', 'http', 'sse'].map((tp) => ({ value: tp, label: transLabel[tp] }))} value={conn.transport} onchange={(v) => { conn.transport = v; }} />{:else}{#each ['stdio', 'http', 'sse'] as tp (tp)}<button class="cz-chip" class:on={conn.transport === tp} onclick={() => { conn.transport = tp; }}>{transLabel[tp]}</button>{/each}{/if}
        </div>
        {#if conn.transport === 'stdio'}
          <label class="cz-lab" for="cz-cc">{t('启动命令')}</label>
          <input id="cz-cc" class="cz-in mono" placeholder={t('例如：npx、node 或绝对路径')} bind:value={conn.command} />
          <label class="cz-lab" for="cz-ca">{t('参数（每行一个，可选）')}</label>
          <textarea id="cz-ca" class="cz-in ta mono" rows="3" placeholder={'-y\n@modelcontextprotocol/server-github'} bind:value={conn.argsText}></textarea>
          <label class="cz-lab" for="cz-ce">{t('环境变量（每行 KEY=VALUE，可选）')}</label>
          <textarea id="cz-ce" class="cz-in ta mono" rows="2" placeholder="GITHUB_TOKEN=ghp_xxx" bind:value={conn.envText}></textarea>
          {#if conn.id && conn.envText}<p class="cz-req">{t('值已加密保存在服务器，此处显示为 ••••••••。保持不变则保留原值，修改该行即替换，删除该行即移除。')}</p>{/if}
        {:else}
          <label class="cz-lab" for="cz-cu">{t('服务地址')}</label>
          <input id="cz-cu" class="cz-in mono" placeholder="https://mcp.example.com/v1" bind:value={conn.url} />
          <label class="cz-lab" for="cz-ch">{t('请求头（每行 KEY=VALUE，可选）')}</label>
          <textarea id="cz-ch" class="cz-in ta mono" rows="2" placeholder="Authorization=Bearer xxx" bind:value={conn.headersText}></textarea>
          {#if conn.id && conn.headersText}<p class="cz-req">{t('值已加密保存在服务器，此处显示为 ••••••••。保持不变则保留原值，修改该行即替换，删除该行即移除。')}</p>{/if}
        {/if}
        {#if shared}<p class="cz-req">{t('全局连接器：所有成员调用时均使用此处填写的凭据；凭据加密保存在服务器，成员不可见。')}</p>{/if}
        {#if connErr}<div class="cz-err">{connErr}</div>{/if}
        <div class="cz-acts">
          <button class="cz-btn" disabled={connBusy} onclick={() => { connOpen = false; }}>{t('取消')}</button>
          <button class="cz-btn pri" disabled={connBusy} onclick={saveConn}>{connBusy ? t('保存中…') : t('保存')}</button>
        </div>
  </CzModal>

  <CzModal open={srcOpen} onclose={closeSrc} Pop={K?.Pop} close={t('关闭')} label={look ? t('Claude 插件市场') : t('市场')}>
        <h3>{look ? t('Claude 插件市场') : t('市场')}</h3>
        <div class="cz-list">
          {#each D.mk?.sources || [] as s (s.repo)}
            {@const st = (D.mk?.markets || []).find((m) => m.repo === s.repo)}
            <div class="cz-li row">
              <span class="cz-tile sm">{@html ic('store')}</span>
              <span class="cz-li-tx"><span>{mLabel(s.repo)}</span><small class="mono">{s.repo}{st?.ok ? ' · ' + t('插件 {a} · 技能 {b} · 连接器 {c}', { a: st.counts?.plugins || 0, b: st.counts?.skills || 0, c: st.counts?.connectors || 0 }) : st && !st.ok ? ' · ' + t('获取失败') : ''}</small></span>
              {#if s.builtin}<span class="cz-badge">{t('默认')}</span>{:else}<button class="cz-btn sm" onclick={() => removeSource(s.repo)}>{t('移除')}</button>{/if}
            </div>
          {/each}
        </div>
        <label class="cz-lab" for="cz-src">{t('添加 GitHub 市场')}</label>
        <div class="cz-inrow">
          <input id="cz-src" class="cz-in mono" placeholder="owner/repo" bind:value={srcRepo} onkeydown={(e) => { if (e.key === 'Enter') addSource(); }} />
          <button class="cz-btn pri" disabled={srcBusy || !srcRepo.trim()} onclick={addSource}>{srcBusy ? t('正在添加…') : t('添加')}</button>
        </div>
        <p class="cz-req">{t('仓库根目录需包含 .claude-plugin/marketplace.json（Claude Code 插件市场格式）。')}</p>
        {#if srcErr}<div class="cz-err">{srcErr}</div>{/if}
        <div class="cz-acts"><button class="cz-btn" onclick={() => { srcOpen = false; }}>{t('完成')}</button></div>
  </CzModal>

  {#if confirmState}
    <div class="cz-modal-wrap">
      <button class="cz-mask" aria-label={t('取消')} onclick={() => settleConfirm(false)}></button>
      <div class="cz-modal" role="alertdialog" aria-modal="true">
        <h3>{confirmState.title}</h3>
        {#if confirmState.desc}<p class="cz-mdesc">{confirmState.desc}</p>{/if}
        <div class="cz-acts">
          <button class="cz-btn" onclick={() => settleConfirm(false)}>{t('取消')}</button>
          <button class="cz-btn {confirmState.danger ? 'danger' : 'pri'}" onclick={() => settleConfirm(true)}>{confirmState.yes}</button>
        </div>
      </div>
    </div>
  {/if}

  <div class="cz-toast" class:on={toast.on} class:err={toast.err} role="status">{toast.msg}</div>
</div>
