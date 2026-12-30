<script>
  // 模型中心首页 = 设置里「模型中心」分区的正文（分区标题 / 头图归外壳，这里不画）。
  //   shell='desk'：桌面壳右侧内容区（约 720 宽），读 --dsk-* 令牌；shell='ios'：手机 / 网页壳的子页（窄），读 --i-* 令牌。
  //   两边要像各自外壳里别的分区，所以分组卡圆角、行高、分隔线起点、字号都照外壳现有的行（见 <style> 的 .desk / .ios 两块）；
  //   类名一律 hh- 开头：两套外壳都有带 :global 的 .grp / .gcard / .drow / .r 规则，撞名会把外壳样式串进来。
  // 管理员（hub.ok）：一张服务卡（模型中心服务 → Vertex → Claude 专用 → dimensio 自建 → Studio 非托管 → 插件），
  //   顶上按种类筛选 + 添加服务；下面「Claude 订阅账号」「dimensio 内置厂商」两组。
  //   连着老服务端（hubLegacy()：有总览、没有 v2 的接口）时只读 + 启停：顶上一行状态，添加服务与点开模型中心服务改成弹同一句。
  // 成员（hub.member）：同一张服务卡，列的是他自己那一份，加上他还没交给模型中心的 Claude / Studio 服务；下面是管理员共享的只读行。
  //   没有这一份（没启用成员沙箱，或连着老服务端：hub.ok 为假、cp.ok）：他自己的 Claude 服务 + 管理员共享的只读行 + 跳 dimensio 的一行。
  //   停用的那些列着、能删，别的都不给，顶上写明原因：服主停用了自带 Key，或只是缺沙箱（那时他自己的 Claude 服务照常，还能加）。
  //   shell='look'：新设置外壳。分区标签、添加服务、订阅账号、高级都是清单里的行，这里只画筛选和几组服务，一行一行用 kit 里的控件；
  //   给不给开 dimensio 看上次的快照：读它的接口会把没在运行的它拉起来。
  // 点行不在这里展开：都经 openHubSheet 交给挂在 App 根上的 HubOverlays（dimensio 自建服务例外：直接跳 dimensio 自己的编辑器）。
  import { onMount, tick, untrack } from 'svelte';
  import BrandLogo from './BrandLogo.svelte';
  import AgentStack from './AgentStack.svelte';
  import { KIND_ICON } from './kindIcons.js';
  import { isCg, accountsText, accountTags } from './chatgptKit.js';
  import DSwitch from '../../desktop/kit/DSwitch.svelte';
  import Toggle from '../ios27/Toggle.svelte';
  import Segmented from '../ios27/Segmented.svelte';
  import Sym from '../ios27/Sym.svelte';
  import HsSeg from './HsSeg.svelte';
  import HubSearch from './search/HubSearch.svelte';
  import { hub, loadHub, hubPost, dropStudioService, openHubSheet, hubLegacy, hubOpen, hubFull, kindTally, adoptReach, KINDS, coolingCount, setHubPrefs } from '../../lib/modelHub.svelte.js';
  import { loadHubSearch } from '../../lib/modelHubSearch.svelte.js';
  import { loadBalance, balanceBrief } from '../../lib/modelHubBalance.svelte.js';
  import { cp, loadProviders, updateProvider, deleteProvider, canUseCustomApi } from '../../lib/claudeProviders.svelte.js';
  import { ds, loadDimensio, dimReady, keyVendors, canSetKey, openInDimensio, customSummary } from '../../lib/dimensioSettings.svelte.js';
  import { adoptDimensioService } from '../../lib/modelHubAdopt.js';
  import { bareText, closedNote } from '../../lib/ownKeys.js';
  import { ags, loadPool, loadUsage, visibleClaudeAccounts } from '../../lib/agentSettings.svelte.js';
  import { openSettings } from '../../lib/settingsNav.svelte.js';
  import { pluginPanels, watchPluginPanels, openPluginStandalone, inAndroidApp, panelTitle } from '../../lib/pluginPanels.svelte.js';
  import { me } from '../../lib/state.svelte.js';
  import { api } from '../../lib/api.js';
  import { uiConfirm, uiAlert } from '../../lib/dialogs.js';
  import { showToast } from '../../lib/toast.svelte.js';
  import { DUR, EASE, reduced, stagger, animate, bezier } from '../../lib/motion.js';
  import { providerOf, providerInfo, vendorInfo } from '../../../../src/model-knowledge/brands.mjs';
  import { t, tc, tr } from '../../lib/i18n.js';

  // 其余几样只有 shell='look' 给：onplugin(id) 往里走到插件的面板；held 断线或只有旧数据；ops 开关走设置唯一的写入口（settings/panels/ops.js）
  let { shell = 'desk', kit: K = null, phone = false, confirm = null, onplugin = null, held = false, ops = null } = $props();
  const look = untrack(() => shell) === 'look';
  /** 没做成的说一句：新外壳用提示条，旧外壳照旧用对话框 */
  const tell = (msg, o) => { if (look) showToast([msg, o?.detail].filter(Boolean).join(' '), 'err'); else return uiAlert(msg, { type: 'error', ...o }); };
  const desk = $derived(shell !== 'ios');

  let settled = $state(false);      // 进来时那一轮拉取（总览 + Claude 服务）都有了结果，不论成败
  let retrying = $state(false);
  let now = $state(Date.now());     // 冷却是按时间过去的：每 30 秒重算一次「N 条线路冷却中」
  let hubTab = $state('models');    // 'models' | 'search'（模型服务 | 搜索资源）
  const HUB_TABS = $derived([
    { value: 'models', label: tc('model-hub', '模型服务') },
    { value: 'search', label: t('搜索资源') },
  ]);
  let kind = $state('all');
  let pend = $state({});            // 行 key → 开关的目标值：提交中先按目标值显示，失败删掉即回到真实值
  let busy = $state({});            // 行 key → true：「改为共用」进行中
  // 首屏的行用 stagger 错峰进场；之后单行的增删换成高度收放。不是响应式：只是给动效函数看的闸门
  let armed = false;
  // 切种类筛选的那一下：行与分组直接换（不收放高度——十来个元素同时动 layout 在手机上掉帧），只让服务卡的内容淡入。同样只是闸门
  let muteFx = false;
  let rowsEl = $state(null);        // 服务卡里装行的那一层：筛选换了内容时淡入的就是它

  onMount(() => {
    Promise.allSettled([loadHub(), canUseCustomApi() ? loadProviders(true) : null]).then(() => { settled = true; });
    if (me.kind === 'admin' && !look) loadPool().then(() => { if (ags.poolOk) loadUsage(); });
    if (!look) loadDimensio({ quiet: true });
    const iv = setInterval(() => { now = Date.now(); }, 30000);
    return () => clearInterval(iv);
  });

  // 身份与数据状态：
  //   admin  主机的总览；mine 成员自己那一份；member 没有总览但能用自定义 API（含老服务端上的管理员）；
  //   wait   总览还没回来 / 管理员的出错了（cp 可能早被 Claude 设置页拉过——别先闪一下另一种视图）；none 两边都拿不到
  const mode = $derived(
    hub.ok ? (hub.member ? 'mine' : 'admin')
    : me.kind === 'admin' && (!settled || hub.err) ? 'wait'
    : cp.ok && (hub.known || settled) ? 'member'
    : settled ? 'none' : 'wait');
  const central = $derived(mode === 'admin' || mode === 'mine');   // 有模型中心这一份（主机的，或成员自己的）
  const loadErr = $derived(hub.err || cp.err);
  // 成员：自己的 Key 被服务器停用了（两处都停），或模型中心这一份缺沙箱（只停这一份）
  const keysShut = $derived(cp.own?.ok === false), shut = $derived(mode === 'mine' && !hubOpen());
  const notice = $derived((mode === 'mine' || mode === 'member') && keysShut ? closedNote(cp.own)
    : shut || (mode === 'member' && hub.own?.ok === false) ? t('此处仅可添加供 Claude 使用的服务。多个 agent 共用的服务暂不可用：{why}。', { why: bareText(hub.own.text) }) : '');

  // 余额：能查的、启用着的服务各查一次（服务端 60 秒内走缓存，重开总览不会一直打上游）
  const balIds = $derived(hubOpen() ? hub.services.filter((s) => s.balance && s.enabled).map((s) => s.id).join(',') : '');
  $effect(() => { if (balIds) untrack(() => { for (const id of balIds.split(',')) loadBalance(id); }); });

  $effect(() => {
    if (!central && mode !== 'member') return;
    untrack(() => { if (!armed) requestAnimationFrame(() => requestAnimationFrame(() => { armed = true; })); });
  });

  async function retry() {
    if (retrying) return;
    retrying = true;
    await Promise.allSettled([loadHub(true), canUseCustomApi() ? loadProviders(true) : null]);
    retrying = false;
  }

  // —— 显示用的小工具 ——
  // 种类名必须是字面量 t('…')：i18n 检查按字面量收词
  const kindLabel = (k) => ({ text: t('文本'), image: t('图像'), video: t('视频'), voice: t('配音'), music: t('音乐') })[k] || k;
  function hostOf(u) {
    const s = String(u || '').trim();
    if (!s) return '';
    try { return new URL(s).host; } catch { return (s.match(/^(?:[a-z][\w+.-]*:\/\/)?([^/?#\s]+)/i) || [])[1] || s; }
  }
  // 品牌标：先按地址认（中转站 / 厂商域名），认不出再按预设 / 方言的 id 认；brands 表是共享模块，出错不该拖垮整页
  function logoByUrl(u) { if (!u) return ''; try { return providerOf(u)?.logo || ''; } catch { return ''; } }
  function logoByKey(k) { if (!k) return ''; try { return providerInfo(k)?.logo || vendorInfo(k)?.logo || ''; } catch { return ''; } }
  // dimensio 内置厂商的 id 是适配器 id，不是品牌名（openai 那一家其实是 DeepSeek）：按它实际接的厂取标
  const DIM_VENDOR = { anthropic: 'anthropic', openai: 'deepseek', gemini: 'google', qwen: 'qwen', zhipu: 'zhipu', kimi: 'moonshot', mimo: 'xiaomi' };
  function logoOfDimVendor(id) { try { return vendorInfo(DIM_VENDOR[id] || id)?.logo || ''; } catch { return ''; } }
  const ts = (v) => { const n = typeof v === 'number' ? v : Date.parse(v || ''); return Number.isFinite(n) ? n : Infinity; };
  function countsText(c, k) {
    if (!c) return '';
    return (k === 'all' ? KINDS : [k]).filter((x) => (c[x] || 0) > 0).map((x) => `${kindLabel(x)} ${c[x]}`).join(' · ');
  }
  // 副行的三段：域名（host，窄处让位给数量）· 别的说明（meta）· 各种类的数量。r.sub 给了就只显示它
  const metaText = (r) => (r.meta || []).filter(Boolean).join(' · ');
  const tag = (text, tone = 'mute') => ({ text, tone });
  const chatCount = (p) => (p.models || []).filter((m) => m.enabled && m.kind !== 'other').length;
  const fullClaude = (id) => cp.providers.find((x) => x.id === id) || null;

  const pct = (b) => (b && typeof b.pct === 'number' ? Math.round(b.pct) + '%' : '—');
  const PLAN = { pro: 'Pro', max5x: 'Max', max20x: 'Ultra', ultra: 'Ultra', max: 'Max' };
  function acctSub(a) {
    const u = ags.usage[a.id];
    if (!u) return a.hasToken ? '…' + (a.tokenTail || '') : t('使用本机登录信息');
    if (u.error && !u.five_hour && !u.seven_day) return t('无法获取用量');
    return [u.no_five_hour ? '' : `${t('5 小时')} ${pct(u.five_hour)}`, `${t('每周')} ${pct(u.seven_day)}`, u.fable ? `Fable ${pct(u.fable)}` : ''].filter(Boolean).join(' · ');
  }

  // —— 行 ——
  // 统一的行描述：{ key, from, id, name, logo, host?, meta[], counts, sub?, agents[], tags[{text,tone}], toggle?{on,label,fn}, open?, aria, adopt?, off,
  //                  go?{label,fn}（行尾的文字钮）, del?（停用时的删除钮）, whole?（点整行 = 改为共用）, match?(k)（筛选时算不算这一类；缺省按 counts） }
  // ① 模型中心服务：按创建时间排（老数据没有 createdAt 的按服务端给的顺序垫后）
  const svcRows = $derived(hub.services.map((s, i) => ({ s, i }))
    .sort((a, b) => (ts(a.s.createdAt) - ts(b.s.createdAt)) || (a.i - b.i))
    .map(({ s }) => {
      const lines = s.lines || [];
      const models = s.models || [];
      const name = s.name || t('未命名服务');
      // ChatGPT 订阅：线路是登录的账号（没有 Key），副行写账号邮箱而不是主机名，要重新登录的账号单独提醒
      const cg = isCg(s);
      const tags = [];
      if (!s.enabled) tags.push(tag(t('已停用')));
      else {
        if (lines.length && !lines.some((l) => l.enabled)) tags.push(tag(cg ? t('账号已全部停用') : t('线路已全部停用'), 'warn'));
        else if (cg) tags.push(...accountTags(s));
        else if (s.authStyle !== 'none' && !lines.some((l) => l.enabled && l.hasKey)) tags.push(tag(t('缺少 Key'), 'warn'));
        const cool = coolingCount(s, now);
        if (cool) tags.push(tag(cg ? t('{n} 个账号冷却中', { n: cool }) : t('{n} 条线路冷却中', { n: cool }), 'warn'));
        if (!models.length) tags.push(tag(t('未添加模型')));
        else if (!(s.agents || []).length) tags.push(tag(t('未添加到任何 agent')));
      }
      const bb = s.balance && s.enabled ? balanceBrief(s.id) : null;
      if (bb?.low) tags.push(tag(t('余额已用尽'), 'warn'));
      return {
        key: 'svc:' + s.id, from: 'service', id: s.id, name,
        logo: s.brand?.logo || (cg ? 'openai' : logoByUrl(s.baseUrl)), host: cg ? accountsText(s) : s.host || hostOf(s.baseUrl),
        meta: bb ? [bb.text] : [],
        // 老服务端的服务不带 counts，模型也不带 kind：kindTally 把它们按文本数
        counts: s.counts || kindTally(models), agents: s.agents || [], tags,
        toggle: shut ? null : { on: !!s.enabled, label: t('启用 {name}', { name }), fn: (v) => hubPost('update', { id: s.id, patch: { enabled: v } }) },
        open: shut ? null : () => openService({ id: s.id }), aria: t('编辑 {name}', { name }), adopt: null, off: shut || !s.enabled, ...(shut ? { del: true } : {}),
      };
    }));

  // ② Vertex：凭据在 Media Studio 配；没配好时也列着（点进去是「去 Media Studio 设置」），但不给开关
  const vxRow = $derived.by(() => {
    const v = hub.vertex;
    if (!v) return null;
    const models = v.models || [];
    const tags = !v.configured ? [tag(t('未配置'))] : !v.enabled ? [tag(t('已停用'))] : !models.length ? [tag(t('未添加模型'))] : [];
    // Vertex 的媒体模型（Media Studio 的 vertex 服务，同一份凭据）也记在这一行：点进去在 Vertex 面板里开关
    const counts = { text: models.length };
    const media = (hub.builtins || []).filter((b) => b.dialect === 'vertex');
    for (const b of media) for (const m of b.models || []) if (m.enabled !== false && m.kind) counts[m.kind] = (counts[m.kind] || 0) + 1;
    const agents = [...(v.configured ? v.agents || [] : []), ...(media.some((b) => b.enabled && (b.models || []).some((m) => m.enabled !== false)) ? ['studio'] : [])];
    return {
      key: 'vertex', from: 'vertex', id: 'vertex', name: 'Vertex AI', logo: logoByKey('vertex') || 'vertexai-color',
      meta: ['Google Cloud'], counts, agents, tags,
      toggle: v.configured ? { on: !!v.enabled, label: t('启用 Vertex'), fn: (x) => hubPost('vertex', { enabled: x }) } : null,
      open: () => openHubSheet({ type: 'vertex' }), aria: t('编辑 {name}', { name: 'Vertex AI' }), adopt: null, off: !v.configured || !v.enabled,
    };
  });

  // ③ Claude 专用服务：总览里是摘要，开关走 claudeProviders（它改完会重拉 cp），再重拉总览让这一行跟上
  /** 成员自己的一个 Claude 服务，两种视图共用：开关、点开编辑；停用了自带 Key 时只剩删除 */
  const ownClaude = ({ key, id, name, enabled }) => ({
    key, from: 'claude', id, name, agents: ['claude'], adopt: null, off: keysShut || !enabled, aria: t('编辑 {name}', { name }),
    ...(keysShut ? { toggle: null, open: null, del: true }
      : { toggle: { on: !!enabled, label: t('启用 {name}', { name }), fn: (v) => updateProvider(id, { enabled: v }).then(() => (hub.member ? loadHub(true) : null)) }, open: () => openHubSheet({ type: 'claude', id }) }),
  });
  const claudeRows = $derived(hub.claude.map((p) => {
    const full = fullClaude(p.id);
    const tags = [];
    if (!p.enabled) tags.push(tag(t('已停用')));
    else if (!p.hasKey && full?.authStyle !== 'none') tags.push(tag(t('缺少 Key'), 'warn'));
    if (!p.shown) tags.push(tag(t('已隐藏')));
    if (p.shared && cp.canShare) tags.push(tag(t('已与成员共享'), 'on'));
    // 成员的不自动并：没有沙箱的那天，只有 Claude 这一份还能用。照旧在 Claude 的编辑器里改，想共用时自己点
    if (hub.member) {
      return {
        ...ownClaude({ key: 'claude:' + p.id, id: p.id, name: p.name, enabled: p.enabled }), adopt: shut || keysShut ? null : 'claude',
        logo: logoByUrl(p.host) || logoByKey(p.preset), host: p.host, counts: p.kinds || { text: p.models || 0 }, tags,
      };
    }
    // 主机的在服务端启动时自动并进模型中心；还列在这里的是那次没并成的：点它就交给模型中心（不再有 Claude 自己的编辑器）
    tags.push(tag(t('未接入模型中心'), 'warn'));
    const r = {
      key: 'claude:' + p.id, from: 'claude', id: p.id, name: p.name,
      logo: logoByUrl(p.host) || logoByKey(p.preset), host: p.host, counts: p.kinds || { text: p.models || 0 }, agents: ['claude'], tags,
      toggle: null, aria: t('将 {name} 交由模型中心管理', { name: p.name }), adopt: 'claude', whole: true, off: !p.enabled,
    };
    r.open = () => adopt(r);
    return r;
  }));

  // ④ dimensio 自建的老服务：模型中心是唯一的配置入口，dimensio 里不再有编辑器——点这一行就是交给模型中心
  //   （确认后照抄成模型中心服务、删掉 dimensio 里那份，然后打开新服务）
  const dimRows = $derived((hub.dimensio || []).map((p) => {
    const r = {
      key: 'dim:' + p.id, from: 'dimensio', id: p.id, name: p.name, proto: p.protocol || '',
      logo: logoByUrl(p.host), host: p.host, counts: p.kinds || { text: p.models || 0 }, agents: ['dimensio'],
      tags: p.shared ? [tag(t('已与成员共享'), 'on')] : [], toggle: null,
      aria: t('将 {name} 交由模型中心管理', { name: p.name }),
      adopt: 'dimensio', whole: true, off: false,
    };
    r.open = () => adopt(r);
    return r;
  }));

  // ⑤ Media Studio 自己的服务（托管的属于某个模型中心服务，不单列）；老字段 speech = 配音
  //   内置的（Vertex / 本机，s.builtin）不在这里：Vertex 的并进上面 Vertex 那一行，本机的是下面单独一行（HubBuiltin）。
  //   「地址 + Key」的服务启动时会自动收编；还列着的是没收编成的，点它就收编（不再有 Studio 自己的服务管理器）
  //   老服务端的总览没有 builtins：Vertex / 本机照旧一行、点开 Studio 自己的面板（新服务端才有模型中心里的那两张卡）
  const isBuiltin = (s) => !!s.builtin || s.dialect === 'vertex' || s.dialect === 'local';
  const studioRows = $derived((hub.studio || []).filter((s) => !s.managed && !(hub.builtins && isBuiltin(s))).map((s) => {
    const k = s.kinds || {};
    const counts = { image: k.image || 0, video: k.video || 0, voice: k.voice ?? k.speech ?? 0, music: k.music || 0 };
    const tags = [];
    if (!s.enabled) tags.push(tag(t('已停用')));
    else if (!s.hasKey && s.dialect !== 'vertex' && s.dialect !== 'local') tags.push(tag(t('缺少 Key'), 'warn'));
    if (s.enabled && !s.models) tags.push(tag(t('未添加模型')));
    if (s.shared) tags.push(tag(t('已与成员共享'), 'on'));
    const r = {
      key: 'studio:' + s.id, from: 'studio', id: s.id, name: s.name,
      logo: logoByUrl(s.host) || logoByKey(s.preset) || logoByKey(s.dialect), host: s.host, counts, agents: ['studio'], tags, toggle: null,
      open: () => openHubSheet({ type: 'studio', initial: { view: 'edit', id: s.id } }), aria: t('编辑 {name}', { name: s.name }), adopt: null, off: !s.enabled,
    };
    // 成员的同他的 Claude 服务：点开在 Media Studio 的编辑器里改，想共用时自己点；停用了自带 Key 就只剩删除。Vertex 不是「地址 + Key」，不能交过来
    if (hub.member) return { ...r, adopt: shut || keysShut || isBuiltin(s) ? null : 'studio', ...(keysShut ? { open: null, off: true, del: true } : {}) };
    if (isBuiltin(s)) return r;
    tags.push(tag(t('未接入模型中心'), 'warn'));
    return Object.assign(r, { aria: t('将 {name} 交由模型中心管理', { name: s.name }), adopt: 'studio', whole: true, open: () => adopt(r) });
  }));
  // Studio 的本机图像模型：不用地址和 Key，单独一行，点开是模型中心同款的面板
  const localRows = $derived((hub.builtins || []).filter((b) => b.dialect === 'local').map((b) => {
    const counts = {};
    for (const m of b.models || []) if (m.enabled !== false && m.kind) counts[m.kind] = (counts[m.kind] || 0) + 1;
    const tags = [];
    if (!b.enabled) tags.push(tag(t('已停用')));
    if (b.shared && cp.canShare) tags.push(tag(t('已与成员共享'), 'on'));
    // 被「本机模型」插件接管（12-04 第二轮）：加载与启动参数归插件，点开的面板里有去插件的那一行
    if (b.managedBy) tags.push(tag(t('插件管理')));
    return {
      key: 'builtin:' + b.id, from: 'builtin', id: b.id, name: b.name, logo: '', meta: [t('本机')], counts,
      agents: b.enabled && Object.keys(counts).length ? ['studio'] : [], tags, toggle: null,
      open: () => openHubSheet({ type: 'builtin', id: b.id }), aria: t('编辑 {name}', { name: b.name }), adopt: null, off: !b.enabled,
    };
  }));
  // Studio 的服务列表读不出（服务端给 studio: [] + studioErr）：在那几行的位置如实说一句，别让人以为一个都没有。
  // 这句是服务端写的运行时文案，走 tr()；它管的是媒体服务，所以筛「文本」时不出
  const studioErrRow = $derived(hub.studioErr ? {
    key: 'studio-err', from: 'studio', id: '', name: 'Media Studio', logo: '', sub: tr(hub.studioErr), subWarn: true, agents: [], tags: [],
    toggle: null, open: null, aria: '', adopt: null, off: false, go: { label: t('重试'), fn: retry }, match: (k) => k !== 'text',
  } : null);

  // ⑥ 插件提供的：地址和账号在插件自己的面板里管，这里只读。插件有控制面板（清单 ui.panel）就整行可点、打开那个面板：
  // 网页 / 桌面推入设置里的插件页（plg-<id>，两套设置外壳都认）；手机 App 交给原生另起的干净 WebView（同设置根页的 openPlg）
  watchPluginPanels();
  function openPluginPanel(pp) {
    if (inAndroidApp()) { openPluginStandalone(pp.id, { title: panelTitle(pp) }).catch((e) => tell(tr(e?.body?.error || e?.message || String(e)))); return; }
    if (look) { onplugin?.(pp.id); return; }
    openSettings('plg-' + pp.id);
  }
  const pluginRows = $derived(hub.plugins.map((p) => {
    const pp = p.pluginId ? pluginPanels.list.find((x) => x.id === p.pluginId) : null;
    return {
      key: 'plugin:' + p.id, from: 'plugin', id: p.id, name: p.name, logo: '',
      meta: [t('插件'), p.plugin], counts: p.kinds || { text: p.models || 0 }, agents: p.agents || [], tags: [],
      toggle: null, open: pp ? () => openPluginPanel(pp) : null, aria: pp ? t('打开 {name}', { name: panelTitle(pp) || p.plugin }) : '', adopt: null, off: false,
    };
  }));

  const adminRows = $derived([...svcRows, vxRow, ...localRows, ...claudeRows, ...dimRows, ...studioRows, studioErrRow, ...pluginRows].filter(Boolean));
  // 只剩一行「未配置」的 Vertex 也算空：那一行不是用户接的服务
  const adminEmpty = $derived(!adminRows.some((r) => r.from !== 'vertex' || hub.vertex?.configured));
  // 筛选只在有服务卡时生效（全删光后筛选条收起，别让下面两组被一个看不见的筛选藏掉）
  const fk = $derived(central && !adminEmpty ? kind : 'all');
  const shown = $derived(fk === 'all' ? adminRows : adminRows.filter((r) => (r.match ? r.match(fk) : (r.counts?.[fk] || 0) > 0)));
  // 订阅号与内置厂商都是文本模型：筛别的种类时这两组一并收起
  const textish = $derived(fk === 'all' || fk === 'text');

  const acctRows = $derived(mode === 'admin' && ags.poolOk ? visibleClaudeAccounts().map((a) => {
    const name = a.label || t('默认账号');
    const plan = PLAN[ags.usage[a.id]?.plan];
    return {
      key: 'acct:' + a.id, id: a.id, name, logo: vendorInfo('anthropic')?.logo || 'claude-color', sub: acctSub(a), num: true, agents: [],
      tags: [plan && tag(plan), a.active && tag(t('使用中'), 'on')].filter(Boolean), toggle: null,
      // 加号、排序、自动换号都在 设置 › Claude 的账号一栏：点行直达那一页
      open: () => openSettings('agents/claude/accounts'), aria: t('管理 {name}', { name }), adopt: null, off: false,
    };
  }) : []);

  const vendorRows = $derived(mode === 'admin' && dimReady() ? keyVendors().map((v) => ({
    key: 'vendor:' + v.id, id: v.id, name: v.name, logo: logoOfDimVendor(v.id),
    // 没填 Key 的厂商是常态（只用其中一两家），只有当前默认那家缺 Key 才标成警示色
    sub: v.hasKey ? t('已配置 Key') : t('未配置 Key'), subWarn: !v.hasKey && v.current, agents: [],
    tags: v.current ? [tag(t('默认'), 'on')] : [], toggle: null,
    open: canSetKey(v.id) ? () => openHubSheet({ type: 'dkey', vendor: { id: v.id, name: v.name, hasKey: v.hasKey } }) : null,
    aria: t('{name} 的 API Key', { name: v.name }), adopt: null, off: false,
  })) : []);

  // —— 成员 ——
  const ownRows = $derived(mode === 'member' ? cp.providers.map((p) => {
    const tags = [];
    if (!p.enabled) tags.push(tag(t('已停用')));
    else if (!p.hasKey && p.authStyle !== 'none') tags.push(tag(t('缺少 Key'), 'warn'));
    if (p.showInPicker === false) tags.push(tag(t('已隐藏')));
    return {
      ...ownClaude({ key: 'own:' + p.id, id: p.id, name: p.name, enabled: p.enabled }),
      logo: logoByUrl(p.baseUrl) || logoByKey(p.preset), host: hostOf(p.baseUrl), counts: { text: chatCount(p) }, tags,
    };
  }) : []);
  const sharedRows = $derived(mode === 'member' || (mode === 'mine' && textish) ? cp.shared.map((p) => ({
    key: 'shared:' + p.id, id: p.id, name: p.name, logo: logoByKey(p.preset), meta: [p.note], counts: { text: (p.models || []).length },
    agents: ['claude'], tags: [tag(t('管理员共享'))], toggle: null, open: null, aria: '', adopt: null, off: !p.enabled,
  })) : []);
  const dimLink = $derived(mode === 'member' && dimReady() ? {
    key: 'dimlink', name: t('dimensio 模型服务'), logo: '', sub: customSummary(), agents: ['dimensio'], tags: [], toggle: null,
    open: () => openInDimensio('vendors'), aria: t('打开 dimensio 模型服务'), adopt: null, off: false,
  } : null);
  const maxN = $derived(toHub ? hub.max : cp.maxProviders);
  const toHub = $derived(central && !shut);   // 「添加」建在模型中心里；不然建他自己的 Claude 服务
  const atMax = $derived(toHub ? hubFull() : cp.member && cp.maxProviders > 0 && cp.providers.length >= cp.maxProviders);
  const canAdd = $derived(toHub || !keysShut);

  // 「AI 接入」一组：模型中心的开关（老服务端没有 prefs 就不出）。只和媒体有关，筛文本时收起
  // 线稿：一对花括号（配置）夹一颗四角星（AI），同品牌标的方块底
  const AI_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
    + '<path d="M8 5.5c-1.6 0-2 .9-2 2.2v1.9c0 1.2-.6 2-1.8 2.4 1.2.4 1.8 1.2 1.8 2.4v1.9c0 1.3.4 2.2 2 2.2M16 5.5c1.6 0 2 .9 2 2.2v1.9c0 1.2.6 2 1.8 2.4-1.2.4-1.8 1.2-1.8 2.4v1.9c0 1.3-.4 2.2-2 2.2"/>'
    + '<path d="M12 8.6c.3 1.6 1 2.3 2.6 2.6-1.6.3-2.3 1-2.6 2.6-.3-1.6-1-2.3-2.6-2.6 1.6-.3 2.3-1 2.6-2.6z"/></svg>';
  const prefRows = $derived(mode === 'admin' && hub.prefs && !legacy && fk !== 'text' ? [{
    key: 'pref:agentMediaConfig', name: t('允许 AI 配置媒体接口'), icon: AI_ICON, sub: '',
    agents: [], tags: [], open: null, aria: '', adopt: null, off: false,
    toggle: { on: !!hub.prefs.agentMediaConfig, label: t('允许 AI 配置媒体接口'), fn: (v) => setHubPrefs({ agentMediaConfig: v }) },
  }] : []);

  // 错峰的总数（总时长封顶，行再多也不拖）
  const totalN = $derived(central ? shown.length + acctRows.length + vendorRows.length + prefRows.length + sharedRows.length : ownRows.length + sharedRows.length + (dimLink ? 1 : 0));

  // —— 操作 ——
  // 连着老服务端：它没有识别、目录、按模型分去向这些接口，服务浮层开了也是一屏报错——顶上常驻这一句，点到要进浮层的地方也弹这一句
  const legacy = $derived(mode === 'admin' && hubLegacy());
  const oldServerText = () => t('服务器版本较旧，请更新后再添加服务或修改模型');
  // 模型中心服务的浮层（添加 / 详情）：sheet 是 { add: true } 或 { id }
  function openService(sheet) {
    if (hubLegacy()) { if (look) tell(oldServerText()); else uiAlert(oldServerText()); return; }
    openHubSheet({ type: 'service', ...sheet });
  }
  function add() {
    if (atMax) return;
    if (toHub) openService({ add: true });
    else openHubSheet({ type: 'claude', presets: true });
  }

  /** 停用期间唯一还能做的：把存在服务器上的服务与 Key 删掉 */
  async function drop(r) {
    if (busy[r.key]) return;
    const q = t('删除「{name}」？', { name: r.name }), detail = t('已保存的 API Key 将一并删除。此操作无法撤销。');
    if (!(await (confirm ? confirm({ title: q, desc: detail, yes: t('删除'), danger: true }) : uiConfirm(q, { detail, okLabel: t('删除'), danger: true })))) return;
    busy[r.key] = true;
    try {
      if (r.from === 'service') await hubPost('delete', { id: r.id });
      else if (r.from === 'studio') await dropStudioService(r.id);
      else { await deleteProvider(r.id); if (hub.ok) await loadHub(true); }
    } catch (e) { tell(e?.message || t('删除失败')); }
    finally { delete busy[r.key]; }
  }
  async function flip(r, v) {
    if (!r.toggle || r.key in pend) return;
    pend[r.key] = v;
    try {
      await r.toggle.fn(v);
      loadHubSearch(true);
    }
    catch (e) { uiAlert(e?.message || t('更新失败'), { type: 'error' }); }
    finally { delete pend[r.key]; }
  }
  /** 新外壳：这一行的开关在适配层里是哪一项（settings/adapters/models） */
  const opKey = (r) => ({ service: 'service', vertex: 'vertex', claude: 'mine' })[r.from];
  // 桌面开关是自己翻面的（DSwitch 点了先改自己再回调）：提交中在捕获阶段截住点击，免得它翻过去又被弹回
  const guardSw = (r) => (e) => { if (r.key in pend) { e.stopPropagation(); e.preventDefault(); } };
  // DSwitch 没有 aria-label 参数：给里面那颗 role=switch 补上，读屏才知道是哪一行的开关
  function swLabel(node, label) {
    const set = (l) => node.querySelector('[role="switch"]')?.setAttribute('aria-label', l || '');
    set(label);
    return { update: set };
  }

  // 「改为共用」的确认框：问句（message）+ 后果（detail）两级，别把整段都塞进粗体的问句里。
  // 文案按 adoptReach() 给的结果措辞，它和后端 adopt 实际做的一致（src/routes/model-hub.mjs）：
  //   both   → 照抄成模型中心服务，Claude 和 dimensio 两边都能选；
  //   origin → 照抄过去仍只有原来那一边能选（Gemini 接口给不了 Claude、这台服务器没开 dimensio）：问句与确认钮换成「交给模型中心」，不许诺另一边；
  //   studio → 原地托管（服务 id、地址、Key、媒体模型都不动）。
  function adoptAsk(r) {
    const name = r.name;
    const reach = adoptReach(r.adopt, r.proto);
    const head = reach === 'both'
      ? { message: t('将「{name}」改为 Claude 与 dimensio 共用？', { name }), okLabel: t('改为共用') }
      : { message: t('将「{name}」交由模型中心管理？', { name }), okLabel: t('交由模型中心管理') };
    const detail = reach === 'studio'
      ? (hub.member && !hub.dimensio ? t('地址、Key 与现有媒体模型保持不变，之后可将其文本模型添加到 Claude。') : t('地址、Key 与现有媒体模型保持不变，之后可将其文本模型添加到 Claude 和 dimensio。'))
      : r.adopt === 'claude'
        ? (reach === 'both'
          ? t('将按原地址、型号与 Key 创建一个共用服务，dimensio 中也可选用。原服务将从 Claude 的模型菜单中隐藏，正在使用它的会话不受影响。')
          : t('将按原地址、型号与 Key 创建一个模型中心服务。原服务将从 Claude 的模型菜单中隐藏，正在使用它的会话不受影响。'))
        : (reach === 'both'
          ? t('将按原地址、型号与 Key 创建一个共用服务，Claude 中也可选用。原服务将从 dimensio 中删除，正在使用它的对话需重新选择模型。')
          : t('将按原地址、型号与 Key 创建一个模型中心服务；由于 Claude 不支持 Gemini 接口，模型仍仅供 dimensio 使用。原服务将从 dimensio 中删除，正在使用它的对话需重新选择模型。'));
    return { ...head, detail };
  }

  async function adopt(r) {
    if (!r.adopt || busy[r.key]) return;
    busy[r.key] = true;
    try {
      if (r.adopt === 'dimensio') {
        // dimensio 的老服务：和 dimensio「模型服务」面板卡片上的铅笔同一条路（lib/modelHubAdopt.js，自带确认与报错）
        const moved = await adoptDimensioService({ id: r.id, name: r.name, proto: r.proto, ...(confirm ? { confirm: (q, o) => confirm({ title: q, desc: o.detail, yes: o.okLabel }), alert: tell } : {}) });
        if (moved?.service?.id) openHubSheet({ type: 'service', id: moved.service.id });
        return;
      }
      const { message, detail, okLabel } = adoptAsk(r);
      if (!(await (confirm ? confirm({ title: message, desc: detail, yes: okLabel }) : uiConfirm(message, { detail, okLabel })))) return;
      const res = await hubPost('adopt', { from: r.adopt, id: r.id });
      if (r.adopt === 'claude') loadProviders(true);
      if (r.adopt === 'dimensio') {
        // 原来那份经 dimensio 自己的接口删（它的注册表在 harness 进程里）；删不掉不算失败，模型中心的那份已经建好
        try { await api.post('/api/harness/api/custom-providers/' + encodeURIComponent(r.id) + '/delete', {}); }
        catch {
          await uiAlert(t('模型中心服务已创建，但 dimensio 中的原服务删除失败'),
            { type: 'warning', detail: t('请在 dimensio 的「模型服务」中手动删除，以免出现重复的服务。') });
        }
        ds.rev++;
        loadDimensio({ quiet: true });
        await loadHub(true);
      }
      // 搬好了直接打开它的详情（每个模型给了谁当场看得见）；连着老服务端时 openHubSheet 不开服务浮层，留在首页
      if (res?.service?.id) openHubSheet({ type: 'service', id: res.service.id });
    } catch (e) {
      tell(e?.message || t('更新失败'));
    } finally {
      delete busy[r.key];
    }
  }

  // —— 种类筛选条：一块浅底滑块在选项间滑动（墨色实心只留给「添加服务」） ——
  const FILTERS = ['all', ...KINDS];
  const shownSig = () => shown.map((r) => r.key).join('|');
  let rowsAnim = null;
  // 点击与方向键都走这里。切筛选那一下行与分组直接换（muteFx 让收放高度的过渡让路，见 fx），只有服务卡的内容淡入——只动 opacity
  function setKind(k) {
    if (k === kind) return;
    const before = shownSig();
    muteFx = true;
    kind = k;
    tick().then(() => {
      // 行真的换了才淡入：从「全部」切到「文本」而每个服务都有文本模型时，卡里还是那几行，不闪这一下
      if (armed && !reduced() && rowsEl && shownSig() !== before) {
        rowsAnim?.cancel();
        rowsAnim = animate(rowsEl, [{ opacity: 0 }, { opacity: 1 }], { d: DUR.quick, e: EASE.decel, fill: 'none' });
      }
      // 这一轮的进出场都已经按「静音」取过参数了；下一帧放开，之后单行的增删照旧收放
      requestAnimationFrame(() => { muteFx = false; });
    });
  }
  const ALL_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><rect x="4" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.6"/></svg>';
  const fname = (k) => (k === 'all' ? t('全部') : kindLabel(k));
  let strip = $state(null);
  let tx = $state(0);
  let tw = $state(0);
  let tOn = $state(false);          // 首次量好位置之后才开过渡：不然滑块会从最左边滑进来
  let fl = $state(0);
  let fr = $state(0);
  const chipOf = (k) => strip?.querySelector(`[data-k="${k}"]`) || null;
  function measure() {
    const el = chipOf(kind);
    if (!el) return;
    tx = el.offsetLeft;
    tw = el.offsetWidth;
    if (!tOn) requestAnimationFrame(() => requestAnimationFrame(() => { tOn = true; }));
  }
  // 两端渐隐随滚动位置连续变化（离边越近遮得越少），不用开关式的跳变
  function edges() {
    if (!strip) return;
    const max = strip.scrollWidth - strip.clientWidth;
    fl = Math.max(0, Math.min(20, strip.scrollLeft));
    fr = Math.max(0, Math.min(20, max - strip.scrollLeft));
  }
  // 窄屏一行放不下时，选中的那个滚进可见区（两边留出渐隐的宽度）
  function reveal(smooth) {
    const el = chipOf(kind);
    if (!el || !strip || strip.scrollWidth <= strip.clientWidth) return;
    const pad = 28;
    const a = el.offsetLeft - pad, b = el.offsetLeft + el.offsetWidth + pad - strip.clientWidth;
    const x = strip.scrollLeft > a ? a : strip.scrollLeft < b ? b : null;
    if (x == null) return;
    strip.scrollTo({ left: Math.max(0, x), behavior: smooth && !reduced() ? 'smooth' : 'auto' });
  }
  $effect(() => {
    kind;
    if (!strip) return;
    untrack(() => { measure(); reveal(tOn); edges(); });
  });
  // 字体晚到、窗口改宽、语言切换都会改选项宽度：量一次不够
  $effect(() => {
    const el = strip;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => { measure(); edges(); });
    ro.observe(el);
    for (const c of el.children) ro.observe(c);
    return () => ro.disconnect();
  });
  function onKey(e) {
    const i = FILTERS.indexOf(kind);
    let j = -1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') j = (i + 1) % FILTERS.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') j = (i - 1 + FILTERS.length) % FILTERS.length;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = FILTERS.length - 1;
    if (j < 0) return;
    e.preventDefault();
    setKind(FILTERS[j]);
    tick().then(() => chipOf(kind)?.focus({ preventScroll: true }));
  }

  // —— 动效 ——
  const STD = bezier(0.2, 0, 0, 1);
  const DECEL = bezier(0.05, 0.7, 0.1, 1);
  // 数据晚到时的首屏：自下而上 6px 淡入，按行错峰（stagger 把总时长封在 220ms 内）。
  // 跟着页面一起挂出来的行（总览早就在手里：上次的快照、或这次会话里拉过）不再单独进场——
  // 页面推进来的同时每行再淡一遍，看着就是「每次进来列表都闪一下」
  const born = performance.now();
  function enter(node, i) {
    if (armed || reduced() || performance.now() - born < 120) return;
    animate(node, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }],
      { d: DUR.base, e: EASE.decel, delay: stagger(i, untrack(() => totalN), 220, 30), fill: 'backwards' });
  }
  // 之后单行的增删（加了 / 删了一个服务、整组因为数据晚到而出现）：高度与内边距一起收放 + 淡入淡出。
  // 切筛选不走它（muteFx）：那是一次换一屏，十来个元素同时收放高度会掉帧，改成直接换 + 内容淡入（setKind）。
  // 本地过渡：外壳切走分区时整页卸载，不会被它拖住
  function fx(node) {
    if (!armed || muteFx || reduced()) return { duration: 0 };
    const cs = getComputedStyle(node);
    const h = node.offsetHeight;
    const pt = parseFloat(cs.paddingTop) || 0, pb = parseFloat(cs.paddingBottom) || 0, mb = parseFloat(cs.marginBottom) || 0;
    return {
      duration: DUR.base, easing: STD,
      css: (k) => `height:${k * h}px;min-height:0;padding-top:${k * pt}px;padding-bottom:${k * pb}px;margin-bottom:${k * mb}px;opacity:${k * k};overflow:hidden`,
    };
  }
  // 只动 opacity 的淡入
  function fade(node) {
    if (!armed || reduced()) return { duration: 0 };
    return { duration: DUR.quick, easing: DECEL, css: (k) => `opacity:${k}` };
  }
  // 「没有这一类的服务」这一行：切筛选时跟着整卡内容一起淡入（不叠第二层）；别的时候（删到一行不剩）自己淡入
  const noneIn = (node) => (muteFx ? { duration: 0 } : fade(node));
  // 下面两组（订阅账号、内置厂商）的出现：切筛选切回来时只淡入；数据晚到时照旧展开
  const grpIn = (node) => (muteFx ? fade(node) : fx(node));
</script>

{#snippet chev()}
  {#if desk}
    <svg class="hh-chev" viewBox="0 0 6 10" width="6" height="10" aria-hidden="true"><path d="M1 1l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
  {:else}
    <span class="hh-chev" aria-hidden="true"><Sym name="chevron.right" weight={600} size={13} /></span>
  {/if}
{/snippet}

{#snippet addBtn()}
  <button type="button" class="hh-add" disabled={atMax} aria-label={t('添加服务')}
    title={atMax ? t('最多 {n} 个服务', { n: maxN }) : undefined} onclick={add}>
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M10 4.5v11M4.5 10h11" /></svg>
    <span class="hh-addt">{t('添加服务')}</span>
  </button>
{/snippet}

<!-- 空态：一张接好的服务卡 + 一张虚线的「待添加」卡，线稿；不配解释句 -->
{#snippet empty()}
  <div class="hh-grp">
    <div class="hh-card hh-empty" use:enter={0}>
      <svg class="hh-art" viewBox="0 0 120 84" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="6" y="8" width="74" height="30" rx="8" />
        <circle cx="21" cy="23" r="6.5" />
        <path d="M34 19h30M34 27.5h19" />
        <rect x="40" y="46" width="74" height="30" rx="8" stroke-dasharray="3 3.5" />
        <path d="M77 54.5v13M70.5 61h13" />
      </svg>
      {#if canAdd}{@render addBtn()}{/if}
    </div>
  </div>
{/snippet}

{#snippet inner(r)}
  <!-- 副行：r.sub 给了就只显示它；否则「域名 · 说明 · 数量」。域名单独包一层：窄处行尾的图标、开关、箭头占掉一大半，
       这时只留数量（数量才是这一行要说的），域名让位；没有数量可说时域名留着，免得副行空掉 -->
  {@const rest = r.sub != null ? r.sub : [metaText(r), countsText(r.counts, fk)].filter(Boolean).join(' · ')}
  {@const host = r.sub == null ? r.host || '' : ''}
  {#if r.open}<button type="button" class="hh-hit" aria-label={r.aria} onclick={r.open}></button>{/if}
  <!-- 手机 / 网页设置里服务行不放图标：没有可靠品牌标的服务只能拿首字母凑一个，一列里真标和凑的混着反而更乱；电脑端照旧 -->
  {#if !desk}
  {:else if r.icon}<span class="hh-lead hh-ico" aria-hidden="true">{@html r.icon}</span>
  {:else}<span class="hh-lead" class:off={r.off}><BrandLogo logo={r.logo || ''} name={r.name} size={36} /></span>{/if}
  <span class="hh-main">
    <span class="hh-name">{r.name}</span>
    {#if host || rest || r.tags.length}
      <span class="hh-sub">
        {#each r.tags as g (g.text)}<span class="hh-tag hh-tin {g.tone}">{g.text}</span>{/each}
        {#if host || rest}
          <span class="hh-subt" class:warn={r.subWarn} class:num={r.num} class:wrap={r.wrap}>{#if host}<span class="hh-host" class:solo={!rest}>{host}{rest ? ' · ' : ''}</span>{/if}{rest}</span>
        {/if}
      </span>
    {/if}
  </span>
  <span class="hh-end">
    {#if r.agents?.length}<span class="hh-ag" class:off={r.off}><AgentStack agents={r.agents} size={18} /></span>{/if}
    {#each r.tags as g (g.text)}<span class="hh-tag hh-tout {g.tone}">{g.text}</span>{/each}
    {#if r.go}
      <button type="button" class="hh-go" disabled={retrying} onclick={r.go.fn}>{r.go.label}</button>
    {/if}
    {#if r.del}
      <button type="button" class="hh-go" disabled={!!busy[r.key]} aria-label={t('删除 {name}', { name: r.name })} onclick={() => drop(r)}>{t('删除')}</button>
    {/if}
    {#if r.adopt}
      <button type="button" class="hh-adopt" disabled={!!busy[r.key]} onclick={() => adopt(r)}>{t('改为共用')}</button>
    {/if}
    {#if r.toggle}
      {@const on = pend[r.key] ?? r.toggle.on}
      {#if desk}
        <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
        <span class="hh-sw" onclickcapture={guardSw(r)} use:swLabel={r.toggle.label}><DSwitch checked={on} onchange={(v) => flip(r, v)} /></span>
      {:else}
        <span class="hh-sw"><Toggle checked={on} label={r.toggle.label} onchange={() => flip(r, !on)} /></span>
      {/if}
    {/if}
    {#if r.open}{@render chev()}{/if}
  </span>
{/snippet}

<!-- 新外壳的一行：状态写在值的位置，手机上让到第二行 -->
{#snippet lookRow(r)}
  {@const warn = r.tags.some((g) => g.tone === 'warn') || r.subWarn}
  {@const said = r.key.startsWith('shared:') ? '' : r.tags.map((g) => g.text).join(' · ')}
  {@const rest = r.sub != null ? r.sub : [phone && countsText(r.counts, fk) ? '' : r.host, metaText(r), countsText(r.counts, fk)].filter(Boolean).join(' · ')}
  {@const op = r.toggle ? ops.at(opKey(r), r.id) : null}
  <!-- 手机上能编辑、又能改为共用的行放不下开关：开关在点开的编辑器里。整行点下去就是改为共用的（whole）不另出那颗按钮 -->
  {@const tight = phone && !!r.adopt && !r.whole}
  <K.Row label={r.name} sub={phone ? [said, rest].filter(Boolean).join(' · ') : rest} value={phone ? '' : said} tone={warn ? 'warn' : ''} off={r.off} stale={op ? op.stale : held}
    state={op?.state || ''} error={op?.error || ''} onretry={op?.onretry} onrecheck={op?.onrecheck}
    icon={r.logo ? '' : r.from === 'plugin' ? 'extensions' : r.from === 'builtin' ? 'localpc' : 'server'} lead={r.logo ? lookLogo : null} name={r.aria || r.name} chev={r.open ? 'go' : ''} onclick={r.open || null}>
    {#snippet trail()}
      {#if r.agents?.length && !tight}<span class="hh-lkag" class:off={r.off}><AgentStack agents={r.agents} size={phone ? 16 : 15} mono /></span>{/if}
      {#if r.go}<K.Act disabled={retrying} onclick={r.go.fn}>{r.go.label}</K.Act>{/if}
      {#if r.del}<K.Act busy={!!busy[r.key]} busyText={t('正在删除…')} aria-label={busy[r.key] ? undefined : t('删除 {name}', { name: r.name })} onclick={() => drop(r)}>{t('删除')}</K.Act>{/if}
      {#if r.adopt && (!phone || tight)}<K.Act busy={!!busy[r.key]} busyText={t('处理中…')} onclick={() => adopt(r)}>{t('改为共用')}</K.Act>{/if}
      {#if r.toggle && !tight}<K.Switch on={op.on} state={op.state} disabled={op.disabled} label={r.toggle.label} onchange={(v) => ops.set(opKey(r), r.id, v)} />{/if}
    {/snippet}
  </K.Row>
  {#snippet lookLogo()}<BrandLogo plain logo={r.logo} name={r.name} size={20} />{/snippet}
{/snippet}

<!-- 成员的两种视图下面都有的：个数到顶了、管理员共享的 -->
{#snippet lookRest()}
  {#if atMax}<p class="lk-hint hh-lkmax">{t('最多 {n} 个服务', { n: maxN })}</p>{/if}
  {#if sharedRows.length}<K.Section title={t('管理员共享的服务')}>{#each sharedRows as r (r.key)}{@render lookRow(r)}{/each}</K.Section>{/if}
{/snippet}
{#snippet oldShared()}
  {#if sharedRows.length}
    <section class="hh-grp" transition:fx>
      <h3 class="hh-glabel">{t('管理员共享的服务')}</h3>
      <div class="hh-card">
        {#each sharedRows as r, i (r.key)}
          <div class="hh-row ro" class:off={r.off} use:enter={(central ? shown.length : ownRows.length) + i} transition:fx>{@render inner(r)}</div>
        {/each}
      </div>
    </section>
  {/if}
{/snippet}

{#if look}
<div class="hh hhl">
  {#if mode === 'admin' && legacy}<p class="lk-hint">{oldServerText()}</p>{/if}
  {#if notice}<p class="lk-hint">{notice}</p>{/if}
  {#if central}
    {#if adminEmpty}<K.Empty text={t('暂无模型服务')} />
    {:else}
      <div class="hh-lkbar"><K.Seg options={FILTERS.map((k) => ({ value: k, label: fname(k) }))} value={kind} label={t('按类型筛选')} onchange={(k) => { kind = k; }} /></div>
      {#each shown as r (r.key)}{@render lookRow(r)}{:else}<K.Empty text={t('暂无此类服务')} />{/each}
    {/if}
    {#if textish && vendorRows.length}<K.Section title={t('dimensio 内置厂商')}>{#each vendorRows as r (r.key)}{@render lookRow(r)}{/each}</K.Section>{/if}
    {@render lookRest()}
  {:else if mode === 'member'}
    {#each ownRows as r (r.key)}{@render lookRow(r)}{:else}<K.Empty text={t('暂无模型服务')} />{/each}
    {@render lookRest()}
    {#if dimLink}<K.Section title="dimensio">{@render lookRow(dimLink)}</K.Section>{/if}
  {:else if !loadErr}{#each { length: 4 } as _, i (i)}<K.Row loading />{/each}
  {/if}
</div>
{:else}
<div class="hh" class:desk class:ios={!desk}>
  {#if central || mode === 'member'}
    {#if loadErr}
      <div class="hh-note" role="status">
        <span class="hh-note-tx">{loadErr}</span>
        <button type="button" class="hh-go" disabled={retrying} onclick={retry}>{t('重试')}</button>
      </div>
    {/if}

    {#if notice}
      <div class="hh-note hh-note-plain" role="status"><span class="hh-note-tx">{notice}</span></div>
    {/if}

    {#if central}
      {#if mode === 'admin' && !legacy}
        <div class="hh-tabs">
          {#if desk}
            <div class="hh-tabs-desk">
              <HsSeg tabs options={HUB_TABS} value={hubTab} label={t('模型中心分区')} onchange={(v) => { hubTab = v; if (v === 'search') loadHubSearch(); }} />
            </div>
          {:else}
            <Segmented size="small" options={HUB_TABS} value={hubTab} label={t('模型中心分区')} onchange={(v) => { hubTab = v; if (v === 'search') loadHubSearch(); }} />
          {/if}
        </div>
      {/if}
      {#if mode === 'admin' && !legacy && hubTab === 'search'}
        <HubSearch {shell} />
      {:else}
      {#if legacy}
        <div class="hh-note hh-note-plain" role="status"><span class="hh-note-tx">{oldServerText()}</span></div>
      {/if}
      {#if adminEmpty}
        {@render empty()}
      {:else}
        <div class="hh-top">
          <div class="hh-strip" bind:this={strip} role="radiogroup" aria-label={t('按类型筛选')} tabindex="-1"
            style:--fl={fl + 'px'} style:--fr={fr + 'px'} onscroll={edges} onkeydown={onKey}>
            <span class="hh-thumb" class:ready={tw > 0} class:anim={tOn} style:transform={`translateX(${tx}px)`} style:width={tw + 'px'} aria-hidden="true"></span>
            {#each FILTERS as k (k)}
              <button type="button" role="radio" class="hh-chip" class:sel={kind === k} aria-checked={kind === k} tabindex={kind === k ? 0 : -1}
                data-k={k} onclick={() => setKind(k)}>
                <span class="hh-ci" aria-hidden="true">{@html k === 'all' ? ALL_ICON : KIND_ICON?.[k] || ''}</span>{fname(k)}
              </button>
            {/each}
          </div>
          {#if canAdd}{@render addBtn()}{/if}
        </div>
        <div class="hh-grp">
          <div class="hh-card">
            <div class="hh-rows" bind:this={rowsEl}>
              {#each shown as r, i (r.key)}
                <div class="hh-row" class:ro={!r.open} class:off={r.off} use:enter={i} transition:fx>{@render inner(r)}</div>
              {/each}
              {#if !shown.length}
                <div class="hh-none" in:noneIn>{t('暂无此类服务')}</div>
              {/if}
            </div>
          </div>
        </div>
      {/if}

      {#if textish && acctRows.length}
        <section class="hh-grp" in:grpIn out:fx>
          <h3 class="hh-glabel">{t('Claude 订阅账号')}</h3>
          <div class="hh-card">
            {#each acctRows as r, i (r.key)}
              <div class="hh-row" class:ro={!r.open} use:enter={shown.length + i} transition:fx>{@render inner(r)}</div>
            {/each}
          </div>
        </section>
      {/if}

      {#if textish && vendorRows.length}
        <section class="hh-grp" in:grpIn out:fx>
          <h3 class="hh-glabel">{t('dimensio 内置厂商')}</h3>
          <div class="hh-card">
            {#each vendorRows as r, i (r.key)}
              <div class="hh-row" class:ro={!r.open} use:enter={shown.length + acctRows.length + i} transition:fx>{@render inner(r)}</div>
            {/each}
          </div>
        </section>
      {/if}

      {#if prefRows.length}
        <section class="hh-grp" in:grpIn out:fx>
          <h3 class="hh-glabel">{t('AI 接入')}</h3>
          <div class="hh-card">
            {#each prefRows as r, i (r.key)}
              <div class="hh-row ro hh-pref" use:enter={shown.length + acctRows.length + vendorRows.length + i}>{@render inner(r)}</div>
            {/each}
          </div>
        </section>
      {/if}
      {@render oldShared()}
      {/if}

    {:else}
      {#if !ownRows.length}
        {@render empty()}
      {:else}
        <div class="hh-top">
          <h3 class="hh-glabel hh-tl">{t('我的服务')}</h3>
          {#if canAdd}{@render addBtn()}{/if}
        </div>
        <div class="hh-grp">
          <div class="hh-card">
            {#each ownRows as r, i (r.key)}
              <div class="hh-row" class:off={r.off} use:enter={i} transition:fx>{@render inner(r)}</div>
            {/each}
          </div>
        </div>
      {/if}

      {@render oldShared()}

      {#if dimLink}
        <section class="hh-grp" transition:fx>
          <h3 class="hh-glabel">dimensio</h3>
          <div class="hh-card">
            <div class="hh-row" use:enter={ownRows.length + sharedRows.length}>{@render inner(dimLink)}</div>
          </div>
        </section>
      {/if}
    {/if}

  {:else if mode === 'wait' && (!settled || retrying)}
    <div class="hh-grp"><div class="hh-card"><div class="hh-msg" role="status">{t('正在读取…')}</div></div></div>
  {:else}
    <div class="hh-grp">
      <div class="hh-card">
        <div class="hh-msg" role="alert">
          <span class="hh-note-tx">{loadErr || t('无法加载模型服务')}</span>
          <button type="button" class="hh-go" disabled={retrying} onclick={retry}>{t('重试')}</button>
        </div>
      </div>
    </div>
  {/if}
</div>
{/if}

<style>
  /* 新外壳：行、按钮、分段都是控件，这里只剩筛选条的位置和行尾那一叠图标 */
  :global(.look .lk-flow > .tabs + .lk-sec:has(.hhl)) { margin-top: 14px; }
  .hhl { --st-surface: var(--lk-sky); --text: var(--lk-ink); font: inherit; color: inherit; container: none; }
  .hh-lkbar { padding: 2px 0 10px; overflow-x: auto; scrollbar-width: none; }
  .hh-lkbar::-webkit-scrollbar { display: none; }
  .hh-lkag { display: flex; }
  /* 没有品牌标的用中性的首字；叠着的图标不带底座 */
  .hhl :global(.bl .av) { background: var(--lk-fill); color: var(--lk-ink2); }
  .hhl :global(.ag) { background: none; box-shadow: none; }
  .hhl :global(.ag + .ag) { margin-left: 0; }
  .hh-lkag.off { opacity: .45; }
  .hhl :global(.lk-sec) { margin-top: 28px; }
  .hh-lkmax { padding-top: 10px; }

  /* 墨与象牙（契约 §8）：BrandLogo / AgentStack 等子组件读这组；外壳令牌缺席时 --hh-* 也拿它兜底。
     这里刻意不定义 --i-*：iOS 壳的 Toggle 读外壳那份（含 ink 墨色开关的轨道与钮），在这里重定义会把它盖掉 */
  .hh {
    --pm-bg: #100f0d; --st-surface: #1a1917; --text: #f1ece2;
    --st-text2: rgba(241, 236, 226, .74); --st-muted: rgba(241, 236, 226, .5);
    --st-line: rgba(241, 236, 226, .1); --st-hair: rgba(241, 236, 226, .065);
    --st-sel: rgba(241, 236, 226, .1); --st-hover: rgba(241, 236, 226, .05); --pm-press: rgba(241, 236, 226, .06);
    --st-field: rgba(241, 236, 226, .06); --st-seg: rgba(241, 236, 226, .07); --st-thumb: rgba(241, 236, 226, .2);
    --st-accent: #ebe5d8; --st-primary: #ebe5d8; --st-primary-ink: #151412; --pm-knob-on: #151412;
    --pm-warn: #d9a441; --pm-red: #e2725f;
    container: hh / inline-size;
    color: var(--hh-ink);
    font-family: var(--hh-font);
    -webkit-font-smoothing: antialiased;
  }
  :global(html[data-theme="light"]) .hh {
    --pm-bg: #f2f0eb; --st-surface: #fcfbf8; --text: #1d1b18;
    --st-text2: rgba(29, 27, 24, .72); --st-muted: rgba(29, 27, 24, .5);
    --st-line: rgba(29, 27, 24, .1); --st-hair: rgba(29, 27, 24, .075);
    --st-sel: rgba(29, 27, 24, .08); --st-hover: rgba(29, 27, 24, .04); --pm-press: rgba(29, 27, 24, .055);
    --st-field: rgba(29, 27, 24, .045); --st-seg: rgba(29, 27, 24, .06); --st-thumb: #fff;
    --st-accent: #1d1b18; --st-primary: #1d1b18; --st-primary-ink: #f6f3ec; --pm-knob-on: #fff;
    --pm-warn: #b0741c; --pm-red: #c4473b;
  }

  /* —— 外壳映射：桌面壳（SettingsDesktop 的 .sd 令牌；分组卡 12 圆角 + 1px 内描边，行 8/14 内边距，分隔线左右各缩 14） —— */
  .hh.desk {
    --hh-font: var(--dsk-font, var(--font-brand-sans), -apple-system, BlinkMacSystemFont, system-ui, "PingFang SC", "Microsoft YaHei", sans-serif);
    --hh-card: var(--dsk-panel, var(--st-surface));
    --hh-ink: var(--dsk-ink, var(--text));
    --hh-ink2: var(--dsk-ink-2, var(--st-text2));
    --hh-ink3: var(--dsk-ink-3, var(--st-muted));
    --hh-edge: inset 0 0 0 1px var(--dsk-line, var(--st-line));
    --hh-sep: var(--dsk-line, var(--st-line));
    --hh-hover: var(--dsk-hover, var(--st-hover));
    --hh-press: var(--dsk-active, var(--pm-press));
    --hh-accent: var(--dsk-accent, var(--st-accent));
    --hh-on-accent: var(--dsk-accent-ink, var(--st-primary-ink));
    --hh-warn: var(--dsk-warn, var(--pm-warn));
  }
  /* —— 外壳映射：手机 / 网页壳（Settings.svelte 的 .ios 令牌；分组卡 18 圆角 + .5px 描边，行 16 内边距，分隔线从文字列起） —— */
  .hh.ios {
    --hh-font: var(--font-brand-sans), -apple-system, BlinkMacSystemFont, system-ui, "PingFang SC", "Microsoft YaHei", sans-serif;
    --hh-card: var(--i-card, var(--st-surface));
    --hh-ink: var(--i-label, var(--text));
    --hh-ink2: var(--i-label2, var(--st-text2));
    --hh-ink3: var(--i-label3, var(--st-muted));
    --hh-edge: inset 0 0 0 .5px var(--i-label4, var(--st-line));
    --hh-sep: var(--i-sep, var(--st-hair));
    --hh-hover: transparent;
    --hh-press: var(--i-press, var(--pm-press));
    --hh-accent: var(--i-accent, var(--st-accent));
    --hh-on-accent: var(--i-on-accent, var(--st-primary-ink));
    --hh-warn: var(--i-warn, var(--pm-warn));
  }

  /* —— 分组 —— */
  .hh-grp { margin-bottom: 26px; }
  .hh-glabel { margin: 0; font: inherit; }
  .desk .hh-glabel { margin: 0 12px 8px; font-size: var(--dsk-fs-sm, 12px); line-height: 1.4; font-weight: 500; color: var(--hh-ink3); }
  .ios .hh-glabel { padding: 0 16px 8px; font-size: 13px; line-height: 18px; font-weight: 500; letter-spacing: .2px; color: var(--hh-ink2); }
  .hh-card { position: relative; overflow: hidden; isolation: isolate; background: var(--hh-card); }
  /* 描边画在最上层的伪元素上：行的按下底色铺满整卡时不会盖住边 */
  .hh-card::after { content: ''; position: absolute; inset: 0; border-radius: inherit; box-shadow: var(--hh-edge); pointer-events: none; z-index: 2; }
  .desk .hh-card { border-radius: 12px; }
  .ios .hh-card { border-radius: 18px; }

  /* —— 行 —— */
  .hh-row { position: relative; display: flex; align-items: center; }
  .desk .hh-row { min-height: 52px; padding: 8px 14px; gap: 12px; }
  .ios .hh-row { min-height: 50px; padding: 0 16px; gap: 14px; }
  .hh-row + .hh-row::before { content: ''; position: absolute; top: 0; height: 1px; background: var(--hh-sep); pointer-events: none; z-index: 1; }
  .desk .hh-row + .hh-row::before { left: 14px; right: 14px; }
  .ios .hh-row + .hh-row::before { left: 16px; right: 16px; }   /* 手机 / 网页不放行首图标：分隔线从文字列起点（内边距 16）开始 */
  /* 整行可点：一颗铺满的透明按钮垫在最下层，内容不吃指针，只有开关与文字按钮浮在它上面 */
  .hh-hit { position: absolute; inset: 0; z-index: 0; width: 100%; padding: 0; border: 0; border-radius: 0; background: transparent; cursor: pointer;
    transition: background-color 260ms var(--ea-fade, ease); }
  .hh-hit:active { background: var(--hh-press); transition-duration: 60ms; }
  .hh-hit:focus-visible { outline: none; box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--hh-ink) 35%, transparent); }
  @media (hover: hover) { .desk .hh-hit:hover { background: var(--hh-hover); } }
  .hh-lead, .hh-main, .hh-end { position: relative; z-index: 1; pointer-events: none; }
  .hh-lead { flex: none; display: flex; transition: opacity 200ms var(--ea-fade, ease); }
  .hh-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .ios .hh-main { padding: 12px 0; }
  .hh-name { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--hh-ink); transition: color 200ms var(--ea-fade, ease); }
  .desk .hh-name { font-size: var(--dsk-fs-body, 14px); line-height: 1.35; font-weight: 500; }
  .ios .hh-name { font-size: 16px; line-height: 22px; letter-spacing: -.1px; }
  .hh-row.off .hh-name { color: var(--hh-ink2); }
  .hh-sub { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .desk .hh-sub { font-size: var(--dsk-fs-sm, 12px); line-height: 1.4; color: var(--hh-ink3); }
  .ios .hh-sub { font-size: 13px; line-height: 18px; color: var(--hh-ink2); }
  .hh-subt { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
  .hh-subt.warn { color: var(--hh-warn); }
  /* 说明句（开关行）：换行写全，不截断 */
  .hh-subt.wrap { white-space: normal; text-wrap: pretty; }
  .desk .hh-pref { padding-top: 12px; padding-bottom: 12px; }
  .hh-ico { width: 36px; height: 36px; align-self: flex-start; display: grid; place-items: center; border-radius: 28%; background: var(--st-seg); box-shadow: inset 0 0 0 1px var(--st-hair); color: var(--hh-ink); }
  .ios .hh-ico { margin-top: 12px; }
  .hh-ico :global(svg) { width: 58%; height: 58%; }
  .hh-end { flex: none; display: flex; align-items: center; gap: 10px; }
  .hh-end > button, .hh-sw { pointer-events: auto; }
  .hh-sw { flex: none; display: flex; align-items: center; }
  .hh-ag { flex: none; display: flex; transition: opacity 200ms var(--ea-fade, ease); }
  .hh-lead.off, .hh-ag.off { opacity: .45; }
  .hh-chev { flex: none; display: flex; color: var(--hh-ink3); }
  .ios .hh-chev { margin-left: 2px; }

  /* 状态标签：底色层次 + 文字，不用彩点 / 彩条 */
  .hh-tag { flex: none; display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: 6px; font-size: 11.5px; font-weight: 500; line-height: 1;
    white-space: nowrap; background: color-mix(in srgb, var(--hh-ink) 6%, transparent); color: var(--hh-ink2); }
  .hh-tag.warn { background: color-mix(in srgb, var(--hh-warn) 15%, transparent); color: var(--hh-warn); }
  .hh-tag.on { background: color-mix(in srgb, var(--hh-ink) 11%, transparent); color: var(--hh-ink); }
  .hh-tin { display: none; }
  /* 窄（手机、窄窗口）：标签挪进副行行首，行尾只留给谁用、开关与箭头；副行里的域名让位给数量（没有数量可说的 .solo 留着） */
  @container hh (max-width: 519px) {
    .hh-tout { display: none; }
    .hh-tin { display: inline-flex; }
    .hh-host:not(.solo) { display: none; }
    .hh-end { gap: 8px; }   /* 行尾收紧一点，把宽度还给名字和数量 */
  }
  @container hh (max-width: 339px) { .hh-ag { display: none; } }

  /* 「改为共用」：行尾的文字按钮，只在宽处出（窄屏一行放不下，也不该在手机上做这种整理动作） */
  .hh-adopt { flex: none; height: 28px; padding: 0 10px; border-radius: 8px; font-size: 13px; color: var(--hh-ink2); white-space: nowrap;
    transition: background-color 140ms var(--ea-fade, ease), color 140ms var(--ea-fade, ease); }
  .hh-adopt:hover:not(:disabled) { background: color-mix(in srgb, var(--hh-ink) 7%, transparent); color: var(--hh-ink); }
  .hh-adopt:disabled { opacity: .45; cursor: default; }
  .hh-adopt:focus-visible { outline: none; box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--hh-ink) 35%, transparent); }
  @container hh (max-width: 559px) { .hh-adopt { display: none; } }
  @media (max-width: 699px) { .hh-adopt { display: none; } }

  /* —— 顶部分区切换（模型服务 | 搜索资源） —— */
  .hh-tabs { margin-bottom: 16px; }
  .hh-tabs-desk { max-width: 280px; }

  /* —— 顶行：种类筛选 + 添加服务 —— */
  .hh-top { display: flex; align-items: center; gap: 12px; min-width: 0; margin-bottom: 12px; }
  .hh-tl { flex: 1; min-width: 0; }
  .desk .hh-top .hh-tl { margin: 0 12px; }
  .ios .hh-top .hh-tl { padding: 0 16px; }
  .hh-strip { position: relative; flex: 1; min-width: 0; display: flex; gap: 2px; overflow-x: auto; overflow-y: hidden; outline: none;
    scrollbar-width: none; overscroll-behavior-x: contain; -webkit-overflow-scrolling: touch;
    -webkit-mask-image: linear-gradient(to right, transparent 0, #000 var(--fl, 0px), #000 calc(100% - var(--fr, 0px)), transparent 100%);
    mask-image: linear-gradient(to right, transparent 0, #000 var(--fl, 0px), #000 calc(100% - var(--fr, 0px)), transparent 100%); }
  .hh-strip::-webkit-scrollbar { display: none; }
  .hh-chip { position: relative; z-index: 1; flex: none; display: inline-flex; align-items: center; gap: 6px; height: 34px; padding: 0 13px 0 11px;
    border-radius: 999px; color: var(--hh-ink2); font-size: 13px; font-weight: 500; white-space: nowrap;
    transition: color var(--mo-base, 280ms) var(--ea-std, ease); }
  .hh-chip.sel { color: var(--hh-ink); }
  .hh-chip:focus-visible { outline: none; box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--hh-ink) 35%, transparent); }
  @media (hover: hover) { .hh-chip:not(.sel):hover { color: var(--hh-ink); } }
  .hh-ci { flex: none; display: flex; width: 16px; height: 16px; }
  .hh-ci :global(svg) { width: 16px; height: 16px; display: block; }
  /* 滑块：一块浅底（10% 墨），选中的字回到正文墨色——这一行的墨色实心只留给右边的「添加服务」，视线先落在主操作上。
     和选项同在滚动容器里（跟着横滑走），位移 + 宽度一起过渡 */
  .hh-thumb { position: absolute; left: 0; top: 0; z-index: 0; height: 34px; border-radius: 999px; background: color-mix(in srgb, var(--hh-ink) 10%, transparent); opacity: 0; pointer-events: none; }
  .hh-thumb.ready { opacity: 1; }
  .hh-thumb.anim { transition: transform var(--mo-base, 280ms) var(--ea-std, ease), width var(--mo-base, 280ms) var(--ea-std, ease); }
  .ios .hh-chip { height: 44px; padding: 0 14px 0 12px; font-size: 15px; }
  .ios .hh-thumb { top: 5px; height: 34px; }

  .hh-add { flex: none; display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 34px; padding: 0 14px 0 11px;
    border-radius: 999px; background: var(--hh-accent); color: var(--hh-on-accent); font-size: 13px; font-weight: 500; white-space: nowrap;
    transition: transform var(--mo-tap, 90ms) var(--ea-std, ease), opacity var(--mo-micro, 140ms) var(--ea-fade, ease),
      background-color var(--mo-micro, 140ms) var(--ea-fade, ease), color var(--mo-micro, 140ms) var(--ea-fade, ease); }
  .hh-add svg { width: 16px; height: 16px; flex: none; }
  .hh-add:active:not(:disabled) { transform: scale(.96); }
  /* 禁用（成员的服务数到上限）：中性底 + 次要字。墨色实心打透明度会发浑，暗色下还是全屏最重的一块 */
  .hh-add:disabled { background: color-mix(in srgb, var(--hh-ink) 7%, transparent); color: var(--hh-ink3); cursor: default; }
  .hh-add:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--hh-card), 0 0 0 4px color-mix(in srgb, var(--hh-ink) 40%, transparent); }
  @media (hover: hover) { .hh-add:hover:not(:disabled) { opacity: .88; } }
  .ios .hh-add { height: 44px; padding: 0 18px 0 14px; font-size: 15px; }
  .ios .hh-add svg { width: 18px; height: 18px; }
  /* 很窄时顶行只留加号：筛选条要的是宽度 */
  @container hh (max-width: 399px) {
    .hh-top .hh-add { aspect-ratio: 1; padding: 0; }
    .hh-top .hh-addt { display: none; }
  }

  /* —— 空态、加载、出错 —— */
  .hh-empty { display: flex; flex-direction: column; align-items: center; gap: 20px; padding: 40px 16px 36px; }
  .hh-art { width: 120px; height: 84px; color: var(--hh-ink3); }
  .hh-none { display: flex; align-items: center; justify-content: center; min-height: 64px; padding: 12px 16px; font-size: 13px; color: var(--hh-ink3); }
  .ios .hh-none { font-size: 15px; }
  .hh-msg { display: flex; align-items: center; gap: 12px; min-height: 52px; padding: 8px 8px 8px 14px; font-size: 13px; color: var(--hh-ink2); }
  .ios .hh-msg { min-height: 50px; padding: 6px 8px 6px 16px; font-size: 15px; }
  .hh-note { display: flex; align-items: center; gap: 12px; min-height: 44px; margin-bottom: 14px; padding: 6px 6px 6px 14px; border-radius: 12px;
    background: color-mix(in srgb, var(--hh-warn) 14%, transparent); color: var(--hh-ink); font-size: 13px; line-height: 1.45; }
  .ios .hh-note { padding-left: 16px; border-radius: 14px; font-size: 15px; }
  /* 只有一句状态、右边没有按钮的（服务器版本较旧）：两侧留白对称，折行时上下也留出来 */
  .hh-note-plain { padding: 10px 14px; }
  .ios .hh-note-plain { padding: 11px 16px; }
  .hh-note-tx { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .hh-go { flex: none; height: 32px; padding: 0 12px; border-radius: 9px; font-size: 13px; font-weight: 500; color: var(--hh-ink);
    text-decoration: underline; text-decoration-color: color-mix(in srgb, var(--hh-ink) 30%, transparent); text-underline-offset: 3px; }
  .hh-go:disabled { opacity: .45; cursor: default; }
  .hh-go:focus-visible { outline: none; box-shadow: inset 0 0 0 2px color-mix(in srgb, var(--hh-ink) 35%, transparent); }
  @media (hover: hover) { .hh-go:hover:not(:disabled) { background: color-mix(in srgb, var(--hh-ink) 7%, transparent); } }
  .ios .hh-go { height: 44px; font-size: 15px; }

  @media (prefers-reduced-motion: reduce) {
    .hh-thumb.anim, .hh-chip, .hh-hit, .hh-add, .hh-lead, .hh-ag, .hh-name { transition: none; }
  }
</style>
