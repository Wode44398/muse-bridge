// 工作记录写成人话：时长、收起后那一行、合并的「查看了」、bridge 工具与 MCP、子智能体、审批后缀、
// 生成的媒体、自动审查、换号。只出字和小结构，不碰 DOM（组件照着画；有单测）。

import { t, tr, isEn } from '../../i18n.js';
import { sessionLookup, spawnedSession } from '../../collabRelay.js';

const sep = () => (isEn() ? ', ' : '，');

/* ---------------- 时长 ---------------- */

/** 1 分 12 秒 / 12 秒（不足 1 秒按 1 秒）。 */
export function fmtDur(ms) {
  const s = Math.max(1, Math.round((Number(ms) || 0) / 1000));
  if (s < 60) return t('{n} 秒', { n: s });
  return t('{m} 分 {s} 秒', { m: Math.floor(s / 60), s: s % 60 });
}

/** 命令耗时：0.8s / 12.4s / 2m 5s（只有数字和单位，不走字典）。 */
export function fmtSecs(ms) {
  if (ms == null || ms === '') return '';
  const v = Number(ms);
  if (!Number.isFinite(v) || v < 0) return '';
  if (v < 60_000) return (v / 1000).toFixed(1) + 's';
  const s = Math.round(v / 1000);
  return `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** 顶行在跑时的计时：0:12 / 1:05 / 1:02:03。 */
export function clock(ms) {
  const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}

/** 恢复时刻（limit.until 可能是秒、毫秒或 ISO）→ 16:20；跨天带上日期。 */
export function fmtUntil(until, now = Date.now()) {
  if (until == null || until === '') return '';
  let ms = typeof until === 'number' ? until : Number(until);
  if (!Number.isFinite(ms)) ms = Date.parse(until);
  if (!Number.isFinite(ms)) return '';
  if (ms < 1e12) ms *= 1000;
  const d = new Date(ms), n = new Date(now);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (d.toDateString() === n.toDateString()) return hm;
  return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

/* ---------------- 收起后的那一行 ---------------- */

/**
 * turnSummary(turn) 的结果 → 收起那一行：{ text, a, d }（a / d 有改动时才给，组件上色）。
 * 「工作了 1 分 12 秒 · 4 条命令 · 改了 3 个文件」；停了、出错时开头换成「已停止」「出错了」。
 */
export function summaryLine(status, sum) {
  const parts = [];
  const dur = sum.ms != null && sum.ms >= 0 ? fmtDur(sum.ms) : '';
  if (status === 'stopped') { parts.push(t('已停止')); if (dur) parts.push(t('用时 {d}', { d: dur })); }
  else if (status === 'error') { parts.push(t('发生错误')); if (dur) parts.push(t('用时 {d}', { d: dur })); }
  else if (dur) parts.push(t('用时 {d}', { d: dur }));
  if (sum.moved) parts.push(movedText(sum.moved));
  if (sum.compacted) parts.push(t('已压缩上下文'));
  if (sum.commands) parts.push(t('{n} 条命令', { n: sum.commands }));
  if (sum.tools) parts.push(t('{n} 次工具调用', { n: sum.tools }));
  if (sum.agents) parts.push(t('{n} 个子智能体', { n: sum.agents }));
  if (sum.files.length) parts.push(t('已更改 {n} 个文件', { n: sum.files.length }));
  else if (!sum.commands && sum.explored) parts.push(t('已查看 {n} 个文件', { n: sum.explored }));
  if (!parts.length) parts.push(t('工作记录'));
  const changed = sum.files.length > 0 && (sum.a || sum.d);
  return { text: parts.join(' · '), a: changed ? sum.a : null, d: changed ? sum.d : null };
}

/* ---------------- 查看（读文件 / 列目录 / 搜代码合并成的一行） ---------------- */

export function exploreCounts(items) {
  const files = new Set();
  let searches = 0, lists = 0;
  for (const it of items || []) {
    if (it.type === 'read') files.add(it.path || it.name);
    else if (it.type === 'search') searches++;
    else if (it.type === 'list') lists++;
  }
  return { files: files.size, searches, lists };
}

/** 「3 个文件，1 次搜索」：同类合并时只有数字变，组件逐位滚它。 */
export function exploreText(items) {
  const c = exploreCounts(items);
  const parts = [];
  if (c.files) parts.push(t('{n} 个文件', { n: c.files }));
  if (c.searches) parts.push(t('{n} 次搜索', { n: c.searches }));
  if (c.lists) parts.push(t('{n} 个目录', { n: c.lists }));
  return parts.join(sep());
}

/* ---------------- 命令 ---------------- */

/** 批准过的命令后面那一小段。 */
export function approvalTag(a) {
  switch (a) {
    case 'once': return t('已允许一次');
    case 'always': return t('已在此对话中始终允许');
    case 'rule': return t('已按规则始终允许');
    case 'accept': return t('已允许');
    case 'deny': return t('已拒绝');
    default: return '';
  }
}

/** 顶行「正在运行 npm test」只取命令的头两个词。 */
export const cmdHead = (cmd) => String(cmd || '').trim().split(/\s+/).slice(0, 2).join(' ');

/** 命令输出只留最后 max 行（展开的小窗口限高，太长的旧输出不进 DOM）。 */
export function outLines(out, max = 300) {
  const s = String(out || '').replace(/\r\n?/g, '\n').replace(/\n$/, '');
  if (!s) return { lines: [], cut: 0 };
  const all = s.split('\n');
  return all.length > max ? { lines: all.slice(-max), cut: all.length - max } : { lines: all, cut: 0 };
}

/* ---------------- bridge 工具 / MCP ---------------- */

const clip = (s, n = 80) => {
  const v = String(s ?? '').replace(/\s+/g, ' ').trim();
  return v.length > n ? v.slice(0, n) + '…' : v;
};
const shortUrl = (u) => clip(String(u || '').replace(/^https?:\/\//i, '').replace(/\/$/, ''), 60);

/** bridge 的命名空间去掉前缀：bridge_browser → browser；bridge（call / manual）→ bridge。 */
export const nsKey = (ns) => String(ns || '').replace(/^bridge(?:[_-]|$)/i, '') || (/^bridge$/i.test(String(ns || '')) ? 'bridge' : '');
const isBridge = (ns) => /^bridge(?:[_-]|$)/i.test(String(ns || ''));

const MEDIA_TOOL = { generate_image: 'image', generate_video: 'video', generate_speech: 'audio', generate_music: 'music' };
export const mediaKindOf = (row) => (row?.kind === 'tool' && /media/i.test(nsKey(row.ns)) ? MEDIA_TOOL[row.tool] || null : null);
export const isWidgetRow = (row) => row?.kind === 'tool' && /visualize/i.test(nsKey(row.ns)) && /show_widget$/.test(row.tool || '') && typeof row.args?.widget_code === 'string';

function mediaVerb(kind, n, running) {
  if (running) {
    return kind === 'image' ? t('正在生成图片') : kind === 'video' ? t('正在生成视频') : kind === 'audio' ? t('正在生成语音') : t('正在生成音乐');
  }
  return kind === 'image' ? t('已生成 {n} 张图片', { n })
    : kind === 'video' ? t('已生成 {n} 段视频', { n })
      : kind === 'audio' ? t('已生成 {n} 段语音', { n })
        : t('已生成 {n} 段音乐', { n });
}

function browserObj(a, tool) {
  const act = String(a.action || a.op || (tool !== 'browser' ? tool : '') || '').toLowerCase();
  const url = a.url || a.href || '';
  if (url && (!act || /nav|open|goto|go_to|new_tab|tab/.test(act))) return { obj: shortUrl(url), pre: t('打开页面') };
  if (/screenshot|shot|capture/.test(act)) return { obj: '', pre: t('截取页面') };
  if (/click|tap|press/.test(act)) return { obj: clip(a.selector || a.ref || a.text || a.element || '', 40), pre: t('点击元素') };
  if (/type|fill|input|key/.test(act)) return { obj: '', pre: t('输入文本') };
  if (/snapshot|read|text|content|extract|find/.test(act)) return { obj: '', pre: t('读取页面内容') };
  if (/scroll/.test(act)) return { obj: '', pre: t('滚动页面') };
  if (url) return { obj: shortUrl(url), pre: act };
  return { obj: act, pre: '' };
}

/**
 * 会话协作工具那一行（bridge_sessions）联系的是哪个会话：{ agent, sessionId } | null（认不出、是调用号、还没开出来）。
 *   start_session  开出来的那个：结果里的「id: …」（实时才有），没有就按父子关系找标题 / 名字对得上的子会话
 *   send_message / read_session / configure_session / stop_session / manage_session  参数 to：'<agent>:<id>'、会话 id 或名字（按父子关系认是哪一家）
 *   sid = 这条 Codex 线程；links = GET /api/collab/family?agent=codex 的 links
 *   taken（可选，Set<会话 id>）：这条线程里前面的 start_session 已经认走的会话——按标题找时跳过它们（见 collabRelay.js 的 spawnedSession）
 */
// 参数 to 点名一个会话的那几件（发消息、读、改设置、停下、管会话）
const TARGET_TOOLS = new Set(['send_message', 'read_session', 'configure_session', 'stop_session', 'manage_session']);
export function sessionTargetOf(row, { sid = '', links = [], taken = null } = {}) {
  if (row?.kind !== 'tool' || !isBridge(row.ns) || nsKey(row.ns).toLowerCase() !== 'sessions') return null;
  const tool = String(row.tool || '');
  const a = row.args && typeof row.args === 'object' ? row.args : {};
  if (tool === 'start_session') return row.status === 'fail' ? null : spawnedSession({ args: a, result: row.text, sid, host: 'codex', links, taken });
  if (TARGET_TOOLS.has(tool)) return sessionLookup(a.to, links);
  return null;
}

/**
 * 这一轮里开成了的 start_session（自己派出去的活）→ 合成一张派出卡（lib/collab/relayCore.js 的 outItem 收这一份 rows）。
 *   开成了 = 工具已经回来（不在跑、没失败、不在等批准），而且认得出开出来的是哪条会话（sessionTargetOf：结果里的 id，或按父子关系找到的）。
 *   没开成的、还认不出目标的仍是工作记录里的工具行；send_message / read_session 不进卡。
 *   hintOf(agent, sessionId) → { busy, pending } | null：页面自己知道的状态（数据层没连上时派出卡的行退到它）。
 *   taken（可选，Set<会话 id>）：这条线程里前面已经认走的会话；认到的会话 id 会加进去（调用方照先后逐轮传同一个 Set，见 spawnedInThread）。
 * → { ids: Set<行 id>（这几行从工作记录里拿掉）, rows: [{ agent, sessionId, title, hint? }] }（照工作记录的先后；同一会话只留一行）
 */
export function spawnedRows(rows = [], { sid = '', links = [], hintOf = null, taken = null } = {}) {
  const ids = new Set(), out = [], seen = new Set();
  const claimed = taken instanceof Set ? taken : new Set();
  for (const r of rows || []) {
    if (r?.kind !== 'tool' || String(r.tool || '') !== 'start_session') continue;
    if (r.status === 'run' || r.status === 'fail' || r.status === 'wait' || r.status === 'deny') continue;
    const to = sessionTargetOf(r, { sid, links, taken: claimed });
    if (!to || !to.agent || !to.sessionId) continue;
    claimed.add(String(to.sessionId));
    ids.add(r.id);
    const k = to.agent + ':' + to.sessionId;
    if (seen.has(k)) continue;
    seen.add(k);
    const a = r.args && typeof r.args === 'object' ? r.args : {};
    const hint = typeof hintOf === 'function' ? hintOf(to.agent, to.sessionId) : null;
    out.push({ agent: to.agent, sessionId: to.sessionId, title: String(a.title || a.name || ''), ...(hint ? { hint } : {}) });
  }
  return { ids, rows: out };
}

/**
 * 一轮的派出卡，按整条线程的先后认会话：历史里的工具行不带结果，只能按标题在链接里找——第 1 轮与第 5 轮都派过同一个标题时，
 * 前面几轮先认走各自的那条，这一轮才对得上自己开的（同一轮里两个同标题的也各认各的）。
 *   turns = 这条线程的全部轮（照先后）；turn = 要算的那一轮（按 key 在 turns 里找；找不到就只看它自己）。其余参数同 spawnedRows。
 * 只读得到这一轮及它之前的轮：后面的轮在跑（往里加行）时，前面各轮不用重算。
 */
export function spawnedInThread(turns = [], turn = null, { sid = '', links = [], hintOf = null } = {}) {
  const list = Array.isArray(turns) ? turns : [];
  const at = turn ? list.findIndex((x) => x && x.key === turn.key) : -1;
  const taken = new Set();
  for (let i = 0; i < at; i++) spawnedRows(list[i]?.rows, { sid, links, taken });
  return spawnedRows(turn?.rows, { sid, links, hintOf, taken });
}

/**
 * tool / mcp 行 → { ico, verb, pre, obj, mono, link }：
 *   pre 是宾语前面的淡字（「打开」），link 是行尾那个跳到工作区卡片的小键（{ label, view }）。
 * 认不出的命名空间照原名写「调用了 ns.tool」。
 */
export function toolView(row) {
  const ns = row.kind === 'mcp' ? row.server : row.ns;
  const tool = String(row.tool || '');
  const a = row.args && typeof row.args === 'object' ? row.args : {};
  const running = row.status === 'run';
  const key = isBridge(ns) ? nsKey(ns).toLowerCase() : '';
  const v = { ico: 'bolt', verb: '', pre: '', obj: '', mono: false, link: null };
  switch (key) {
    case 'browser': {
      const b = browserObj(a, tool);
      Object.assign(v, { ico: 'globe', verb: t('已使用浏览器'), pre: b.pre, obj: b.obj, link: { label: t('在工作区查看'), view: 'browser' } });
      if (row.images) v.post = t('截图 {n} 张', { n: row.images });
      return v;
    }
    case 'terminal':
      return Object.assign(v, { ico: 'term', verb: t('已使用终端'), obj: clip(a.command || a.input || a.text || a.keys || a.action || tool, 80), mono: !!(a.command || a.input || a.text), link: { label: t('在终端中查看'), view: 'term' } });
    case 'workspace':
      return Object.assign(v, { ico: 'panel', verb: t('已查看工作区'), obj: clip(a.action || a.view || (tool !== 'workspace' ? tool : ''), 40) });
    case 'device':
    case 'local_pc':
      if (/^(devices|status)$/.test(tool)) return Object.assign(v, { ico: 'laptop', verb: t('已查看在线电脑') });
      return Object.assign(v, { ico: 'laptop', verb: t('已操作电脑'), obj: clip(a.action || a.command || tool, 60), mono: !!a.command });
    case 'phone':
      return Object.assign(v, { ico: 'folder', verb: t('已访问手机文件'), obj: clip(a.path || a.folder || tool, 60), mono: !!(a.path || a.folder) });
    case 'phonecontrol':
      return Object.assign(v, { ico: 'laptop', verb: t('已操作手机'), obj: clip(a.app || a.text || a.url || tool.replace(/^phone_/, ''), 50) });
    case 'pr':
      return Object.assign(v, { ico: 'pr', verb: t('已处理拉取请求'), obj: clip(a.title || a.number || tool, 60) });
    case 'sessions':
      return Object.assign(v, { ico: 'msg', verb: t('已联系其他会话'), obj: clip(a.title || a.name || a.session || a.to || tool, 60) });
    case 'agents':   // 查得到是哪一个的画成子智能体那一行；到这里的没派成，或者记录已随原对话删掉
      return Object.assign(v, { ico: 'bolt', verb: row.status === 'fail' ? t('子智能体启动失败') : t('已启动子智能体'), obj: clip(a.task_name || a.model, 60) });
    case 'project':
      return Object.assign(v, { ico: 'folder', verb: t('已查看项目'), obj: clip(a.name || a.path || tool, 60) });
    case 'plugins':
      return Object.assign(v, { ico: 'slash', verb: t('已使用插件'), obj: clip(a.name || a.plugin || tool, 60) });
    case 'media': {
      const kind = MEDIA_TOOL[tool];
      if (!kind) return Object.assign(v, { ico: 'image', verb: t('已查看媒体模型') });
      return Object.assign(v, { ico: 'image', verb: mediaVerb(kind, Math.max(1, mediaCount(row)), running), pre: '', obj: clip(a.prompt || a.text || '', 60) });
    }
    case 'visualize':
      if (/show_widget$/.test(tool)) return Object.assign(v, { ico: 'chart', verb: running ? t('正在绘制图表') : t('已绘制图表'), obj: clip(a.title || '', 60) });
      return Object.assign(v, { ico: 'chart', verb: t('已读取作图说明') });
    case 'bridge':
      if (tool === 'manual') return Object.assign(v, { ico: 'bridge', verb: t('已查阅 Bridge 手册'), obj: clip(a.topic || a.name || '', 40) });
      return Object.assign(v, { ico: 'bridge', verb: t('已使用 Bridge'), obj: clip(a.op || a.name || tool, 60), mono: true });
    default:
      return Object.assign(v, { ico: 'bolt', verb: t('已调用'), obj: [ns, tool].filter(Boolean).join('.'), mono: true });
  }
}

/* ---------------- 生成的媒体 ---------------- */

// 媒体库的文件名就是作品 id（uuid.扩展名），Claude 页的 ChatMediaImage / Video / Audio 按 id 取图
const MEDIA_ID_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([a-z0-9]{2,5})\b/gi;

/** 回执文字里的作品（一次可能出多件），顺序照出现顺序、去重。形状同 Claude 页的媒体段。 */
export function mediaFromText(kind, text, prompt = '') {
  const seen = new Set(), out = [];
  for (const [, id, ext] of String(text || '').matchAll(MEDIA_ID_RE)) {
    const k = id.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ kind: 'media', id, mediaKind: kind, status: 'ready', elapsed: 0, error: null, prompt: String(prompt || ''), dataUrl: null, ext: ext.toLowerCase() });
  }
  return out;
}

export function mediaCount(row) {
  const kind = mediaKindOf(row);
  return kind ? mediaFromText(kind, row.text).length : 0;
}

/* ---------------- 子智能体 ---------------- */

/**
 * 显示名。新版 Codex 派生时由模型起一个任务名，记在路径末段（/root/iris_review → iris_review）；老版本没有路径，
 * 用 Codex 随机给的昵称。/root 是主智能体自己（子智能体给它发消息时会出现）。
 */
export function agentName(a) {
  if (a?.path === '/root') return t('主智能体');
  return String(a?.path || '').split('/').filter(Boolean).pop() || a?.nick || a?.role || t('子智能体');
}

/** 记录里的一条子智能体活动 → { verb, obj }。 */
export function agentLine(row) {
  if (!row.act) return { verb: agentVerb(row.tool), obj: firstLine(row.prompt, 120) };
  const obj = row.paths.map((path) => agentName({ path })).join(t('、'));
  switch (row.act) {
    case 'interacted': return { verb: row.paths.every((p) => p === '/root') ? t('已发送消息给') : t('已向子智能体发送消息'), obj };
    case 'interrupted': return { verb: t('已中断子智能体'), obj };
    case 'completed': return { verb: t('子智能体已完成'), obj };
    default: return { verb: t('已启动子智能体'), obj };
  }
}

export function agentVerb(tool) {
  const k = String(tool || '').replace(/[_-]/g, '').toLowerCase();
  if (k === 'sendinput' || k === 'send') return t('已向子智能体发送消息');
  if (k === 'wait') return t('等待子智能体');
  if (k === 'closeagent' || k === 'close') return t('已关闭子智能体');
  if (k === 'resumeagent' || k === 'resume') return t('已恢复子智能体');
  return t('已启动子智能体');
}

/* ---------------- 自动审查 ---------------- */

/** approval-review 事件的 review（Codex 原样参数，字段名不稳）→ { verdict:'allow'|'deny'|'', reason }。 */
export function reviewOf(review) {
  const r = review && typeof review === 'object' ? review : {};
  const inner = r.review && typeof r.review === 'object' ? r.review : r;
  const raw = String(inner.decision ?? inner.outcome ?? inner.status ?? inner.verdict ?? r.decision ?? r.status ?? '').toLowerCase();
  const verdict = /deny|denied|block|reject|declin/.test(raw) ? 'deny' : /approv|allow|accept|pass/.test(raw) ? 'allow' : '';
  const reason = String(inner.rationale ?? inner.reason ?? inner.explanation ?? inner.summary ?? r.rationale ?? r.reason ?? '').trim();
  return { verdict, reason };
}

/* ---------------- 换号 ---------------- */

/**
 * 额度用完、登录失效、原账号不能用了时能换到哪个号：没停用、没冻结、登录好了、不在冷却、不是出问题的那个。
 * 当前账号优先（用户多半刚手动切过去），再按号池里的顺序。本机登录的那份可能和池里某个号是同一个 ChatGPT 账号，额度是同一份：
 * 其中一份用尽了，另一份也不给；因为别的原因（登录失效、停用）换的，和原账号相同的那份排最后。quota = 是因为额度用尽。
 * 进沙箱的成员（pool.boxed）名单里有服务器的也有他自己的：先在同一边找，这一边没有了才给另一边，按钮上写明换到谁的。
 */
export function pickAccount(pool, fromId, now = Date.now(), { quota = false } = {}) {
  const list = Array.isArray(pool?.accounts) ? pool.accounts : [], cold = (c) => !!c && (!c.until || toMs(c.until) > now);
  const fit = list.filter((a) => a && a.id && a.id !== fromId && a.id !== 'hub' && !a.disabled && !a.pending && !a.frozen && a.loggedIn !== false && !cold(a.cooling));
  const from = list.find((a) => a?.id === fromId);
  if (!pool?.boxed) {
    const twin = (a) => (from?.sameAsLocal ? a.id === 'local' : fromId === 'local' && !!a.sameAsLocal);
    const out = (a) => !!a && cold(a.cooling) && a.cooling.reason !== 'auth', local = list.find((a) => a?.id === 'local');
    const live = fit.filter((a) => !(a.id === 'local' ? list.some((b) => b?.sameAsLocal && out(b)) : a.sameAsLocal && out(local))), rest = live.filter((a) => !twin(a));
    return rest.find((a) => a.id === pool?.activeId) || rest[0] || (quota ? null : live[0]) || null;
  }
  const own = !!from?.own, ok = fit.filter((a) => !cold(a.limits?.cooling));
  // 从模型中心出来（fromId 是 hub）：不属于哪一边，用他选着的那个，不能替他挑到服务器的账号上
  return (fromId === 'hub' && ok.find((a) => a.id === pool.activeId)) || ok.find((a) => !!a.own === own) || ok[0] || null;
}

/** 收起那一行里带的半句：成员这一轮换到了谁的账号上 */
const movedText = (d) => {
  if (d.back) return d.back === 'shared' ? t('已恢复使用服务器账号') : t('已恢复使用自己的账号');
  const side = d.crossed || d.chose;
  return side === 'shared' ? t('已改用服务器账号') : side === 'own' ? t('已改用自己的账号') : t('已切换账号');
};
/** 换号那一行。成员换了边的写清从谁的换到谁的，因为什么；自己的账号之间换的只写原因 @param {any} d @param {string} to */
export function switchText(d, to) {
  if (d?.reason === 'member') {
    const reason = tr(d.because || ''), name = tr(d.label || '');
    if (d.crossed === 'shared') return t('自己的账号不可用（{reason}），已改用服务器账号', { reason });
    if (d.crossed === 'own') return t('服务器账号不可用（{reason}），已改用自己的账号「{name}」', { reason, name });
    if (d.back) return d.back === 'shared' ? t('已恢复使用服务器账号') : t('已恢复使用自己的账号「{name}」', { name });
    if (d.chose) return d.chose === 'shared' ? t('已改用服务器账号') : t('已改用自己的账号「{name}」', { name });
    const where = d.own ? name : to;
    return reason ? t('{reason}，已切换至「{to}」继续运行', { reason, to: where }) : t('已切换至「{to}」继续运行', { to: where });
  }
  if (!to) return d?.reason === 'rate-limit' ? t('额度已用尽，已切换账号继续运行') : d?.reason === 'auth' ? t('原账号登录已失效，已切换账号继续运行') : t('已切换账号继续运行');
  if (d?.reason === 'rate-limit' || !d?.reason) return t('额度已用尽，已切换至 {to} 继续运行', { to });
  if (d.reason === 'frozen') return t('原账号已被冻结，已切换至 {to} 继续运行', { to });
  if (d.reason === 'removed') return t('原账号已被移除，已切换至 {to} 继续运行', { to });
  if (d.reason === 'auth') return t('原账号登录已失效，已切换至 {to} 继续运行', { to });
  return t('已切换至 {to} 继续运行', { to });
}

const toMs = (v) => {
  const n = typeof v === 'number' ? v : Date.parse(v);
  return Number.isFinite(n) ? (n < 1e12 ? n * 1000 : n) : 0;
};

/** 一段原文的第一行（提醒里只露一行，其余在「查看原文」里）。 */
export function firstLine(s, n = 160) {
  const line = String(s || '').trim().split(/\r?\n/)[0] || '';
  return line.length > n ? line.slice(0, n) + '…' : line;
}

export const isMultiline = (s, n = 160) => { const v = String(s || '').trim(); return v.includes('\n') || v.length > n; };

/** 带占位的译文拆成段（占位那几段组件加粗）：fillParts('{from} 暂不可用', { from:'X' }) → [{ text:'X', key:'from' }, { text:' 暂不可用' }]。 */
export function fillParts(tpl, vals = {}) {
  const out = [];
  for (const part of String(tpl || '').split(/(\{\w+\})/)) {
    if (!part) continue;
    const m = /^\{(\w+)\}$/.exec(part);
    if (m && vals[m[1]] != null) out.push({ text: String(vals[m[1]]), key: m[1] });
    else out.push({ text: part });
  }
  return out;
}

/** 文件大小：12 KB / 3.4 MB（单位不走字典）。 */
export function fmtSize(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '';
  if (v < 1024) return v + ' B';
  if (v < 1024 * 1024) return Math.round(v / 1024) + ' KB';
  return (v / 1024 / 1024).toFixed(v < 10 * 1024 * 1024 ? 1 : 0) + ' MB';
}

// 回执里认不出作品 id 时（工具把文件写到了 outputPath 之类），退一步找绝对路径的媒体文件，走 Codex 产物接口取
const MEDIA_PATH_RE = /(?:[A-Za-z]:[\\/]|\/)[^\s"'<>|*?]+?\.(?:png|jpe?g|webp|gif|bmp|avif|mp4|webm|mov|m4v|wav|mp3|m4a|ogg|flac|aac)\b/gi;
export function mediaPaths(text) {
  const out = [];
  for (const m of String(text || '').matchAll(MEDIA_PATH_RE)) if (!out.includes(m[0])) out.push(m[0]);
  return out;
}

// 比路径用的键：Windows 路径不分大小写，斜杠统一
export const pathKey = (p) => String(p || '').replace(/\\/g, '/').toLowerCase();

/**
 * 一轮正文里已经就地摆出来的文件：Codex 自带生图、媒体工具只回了文件路径的产物（与 Turn.svelte 的 outs 同一套判断）。
 * 收尾的「做出来的文件」不再重复列它们——服务端收产物时会把生图目录里新出的图也算进去，不去重就一张图出两次。
 */
export function inlinePaths(rows) {
  const out = new Set();
  for (const r of rows || []) {
    if (r?.kind === 'image' && r.gen && r.path) { out.add(pathKey(r.path)); continue; }
    const mk = mediaKindOf(r);
    if (mk && r.status === 'ok' && !mediaFromText(mk, r.text).length) for (const p of mediaPaths(r.text)) out.add(pathKey(p));
  }
  return out;
}

/**
 * paths（附件的绝对路径）里，哪些已经在回答正文里用 ![说明](本机路径) 摆出来了，返回 pathKey 的集合。
 * 正文多写相对项目根的路径，按路径结尾对；对上不止一个就都留着，宁可重复也不藏掉没显示的。paths 只传图片：别的文件在正文里显示不出来。
 */
export function answerShows(text, paths) {
  const all = (paths || []).map(pathKey);
  const out = new Set();
  // 代码块、行内代码里的写法不会渲染成图片
  const src = String(text || '').replace(/^ {0,3}(```|~~~)[\s\S]*?^ {0,3}\1.*$/gm, '').replace(/`[^`\n]*`/g, '');
  for (const m of src.matchAll(/!\[[^\]]*\]\(\s*(?:<([^>\n]+)>|((?:[^()\s]|\([^()\s]*\))+))(?:\s+"[^"]*")?\s*\)/g)) {
    let p = m[1] || m[2];
    if (/^(?!file:)[a-z][a-z0-9+.-]+:/i.test(p)) continue;
    try { p = decodeURIComponent(p); } catch {}
    p = pathKey(p).replace(/^file:\/*/, '').replace(/^(?:\.\/)+/, '');
    if (!p || p.startsWith('../')) continue;
    const hits = all.includes(p) ? [p] : all.filter((k) => k.endsWith(p.startsWith('/') ? p : '/' + p));
    if (new Set(hits).size === 1) out.add(hits[0]);
  }
  return out;
}
