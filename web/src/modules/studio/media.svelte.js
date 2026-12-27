// Media Studio 的状态与控制器（原 Vertex 媒体控制器 vertexMedia 改写：四套各自的同步 POST / SSE 流
// 换成统一的生成任务 /api/studio/jobs + 总线 studio.job）。
//
// 任务跑在服务端、跟页面无关（§3.3）：这里只是镜像。进 Studio、回到前台、总线重连时 GET /jobs 对账；
// 总线事件只做增量。四个创作页的草稿（模型、参数、素材、parent、thread）各存一份，切页、切模型都不丢。
import { busOn } from '../../lib/bus.js';
import { vertexMediaUrl, vertexFileName } from '../../lib/preview.svelte.js';
import { mediaUrl } from '../../lib/server.js';
import { getToken } from '../../lib/api.js';
import { t, tc, tr } from '../../lib/i18n.js';
import { uiConfirm } from '../../lib/dialogs.js';
import { studioApi, onFixtureEvent } from './api.js';
import { PAGES, catKind, pageOf, splitKey, uploadRel } from './kinds.js';
import { resolveValues, payloadParams, roleState, paramIssues } from './params.js';
import { paramLabel, sizeIssueText } from './words.js';
import { PAGE_ASSET_KIND, newWall, mergeAssets, appendAssets, resetWallItems, pickWallJobs, matchModel, parseSide, videoContinuation } from './walls.js';

const newDraft = () => ({ model: '', params: {}, inputs: [], parent: null, negative: '' });
// 侧列：pinned 改成「展开成墙」后换了键（旧键 studio-side 只用来搬宽度 / 分段 / 参数坞，见 walls.js parseSide）
const LS_SIDE = 'studio-side-v4';
const LS_SIDE_OLD = 'studio-side';
// 每页选的模型、调过的参数、负面提示词记在本机（方案 §11：以前刷新 / 重开就全回默认）。素材和血缘不记（文件可能已经不在了）
const LS_DRAFTS = 'studio-drafts';
const DRAFT_PAGES = ['image', 'video', 'voice', 'music'];
function readDrafts() {
  const out = Object.fromEntries(DRAFT_PAGES.map((p) => [p, newDraft()]));
  try {
    const o = JSON.parse(localStorage.getItem(LS_DRAFTS) || '{}');
    for (const p of DRAFT_PAGES) {
      const d = o?.[p];
      if (!d || typeof d !== 'object') continue;
      if (typeof d.model === 'string') out[p].model = d.model;
      if (d.params && typeof d.params === 'object' && !Array.isArray(d.params)) out[p].params = d.params;
      if (typeof d.negative === 'string') out[p].negative = d.negative.slice(0, 4000);
    }
  } catch {}
  return out;
}
// 「更多」那一组展开过就一直展开（本机记住）
const LS_ADV = 'studio-adv-open';
function readAdv() { try { return localStorage.getItem(LS_ADV) === '1'; } catch { return false; } }

// 侧列：width 可拖 240–400；pinned = 宽屏侧列展开成 300 的墙（默认收成 64 的一条）；tab = 作品 / 文件；dock = 参数坞开没开
function readSide() {
  try { return parseSide(localStorage.getItem(LS_SIDE), localStorage.getItem(LS_SIDE_OLD)); }
  catch { return parseSide(null, null); }
}
// 新发现的模型（isNew）本机选过一次就不再冒朱点（后端要等这个人真用它跑过任务才知道）
const LS_SEEN = 'studio-seen-models';
function readSeen() { try { return new Set(JSON.parse(localStorage.getItem(LS_SEEN) || '[]')); } catch { return new Set(); } }

export const studio = $state({
  page: 'image',
  catalog: null, catalogErr: '', catalogLoading: false,
  saveDir: 'Media Studio',
  drafts: readDrafts(),
  advOpen: readAdv(),        // 参数面板的「更多」展开着（参数多的模型才会收起）
  // 图像续改链（打开图像焦点时就是这条链；没有焦点时是空的，从墙上发 = 另起一条）。
  // 其余三页的 focus 是改版前画布用的，新墙不再写它（openAsset 仍顺手写，给还没改完的旧组件）
  views: { image: { thread: null, turns: [] }, video: { focus: null }, voice: { focus: null }, music: { focus: null } },
  jobs: [],
  // 每页的作品墙：{ items, cursor, done, loading, err, loaded }
  walls: { image: newWall(), video: newWall(), voice: newWall(), music: newWall() },
  focus: null,               // { page, asset }：打开着的那一件（图像 / 视频）
  pick: null,                // { page, role }：素材架挑选态（点一张就当这一页的这个角色）
  assets: [], cursor: null, assetsLoading: false, assetsErr: '', assetsDone: false,   // 素材架：全部种类
  filter: 'all', q: '',
  side: readSide(),          // 侧列：width / pinned（宽屏展开成墙）/ tab / dock
  drawer: false,             // 手机抽屉、平板推入的开合
  unseen: 0,                 // 完成了还没看的任务数（任务胶囊上的小点）
  flash: '',                 // 要闪一下的作品 id（素材架格子、音频墙的那一行）
  clock: Date.now(),         // 进行中任务的计时（1s 一跳，只在有进行中任务时跑）
  notice: '',                // 输入岛下方的一次性提示（「已换到 X：它支持首帧」）
  filesTarget: null,         // { dir, open, seq }：侧栏「文件」要定位到的目录（作品菜单「在文件中显示」）
  pendingText: null,         // { page, text }：要填进某页输入岛的正文（文本文件拖入 / 发到 Studio），页面消费后清空
  resolved: {},              // 备选（shelf）模型按需取回的完整 ResolvedModel：{ [key]: model }（§9.3 /models/resolve）
  resolving: '',             // 正在取的 shelf 模型 key
  seen: readSeen(),          // 本机选过的新模型 key（不再冒朱点）
});

let draftTimer = 0;
/** 把四页的模型 / 参数 / 负面提示词存到本机（防抖 300ms；打字、拖滑条时不逐下写盘） */
export function saveDrafts() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    try {
      const o = {};
      for (const p of DRAFT_PAGES) { const d = studio.drafts[p]; o[p] = { model: d.model, params: d.params, negative: d.negative }; }
      localStorage.setItem(LS_DRAFTS, JSON.stringify(o));
    } catch {}
  }, 300);
}
export function setAdvOpen(on) {
  studio.advOpen = !!on;
  try { localStorage.setItem(LS_ADV, on ? '1' : '0'); } catch {}
}
export function saveSide() {
  try { localStorage.setItem(LS_SIDE, JSON.stringify({ width: studio.side.width, pinned: studio.side.pinned, tab: studio.side.tab, dock: studio.side.dock })); } catch {}
}

// —— 媒体地址 ——
// 作品的 url 是规范地址 /api/vertex/media?id=…（§3.4），<img>/<video> 跨源带不了头，按 id 拼带 token 的完整地址；
// v='thumb'（320px）/'preview'（1280px）是服务端衍生图，手机性能纪律：内联展示一律走衍生档。
export function mediaSrc(a, v) {
  if (!a) return '';
  const u = String((v === 'thumb' && a.thumb) || a.url || '');
  if (/^(data|blob):/.test(u)) return u;
  if (a.id && (!u || u.startsWith('/api/vertex/media'))) return vertexMediaUrl(a.id, v);
  if (!u) return '';
  const tok = getToken();
  return /^https?:/.test(u) ? u : mediaUrl(u) + (tok && u.startsWith('/api/') ? (u.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(tok) : '');
}
/** 桌面壳拖出成文件（dragOut 来源对象） */
export function assetDragSrc(a) {
  if (!a?.id) return null;
  const ext = { 'image/svg+xml': 'svg', 'image/avif': 'avif' }[a.mime];
  return { url: mediaSrc(a), name: vertexFileName({ prompt: a.prompt, name: 'studio-' + a.id, kind: a.kind, mime: a.mime, ext }) };
}

const ts = (x) => (typeof x === 'number' ? x : Date.parse(x) || 0);
export const isActive = (j) => j && (j.state === 'queued' || j.state === 'running');

// —— 目录 ——
export async function loadCatalog() {
  studio.catalogLoading = true;
  try { const c = await studioApi.catalog(); studio.catalog = c; studio.catalogErr = ''; }
  catch (e) { studio.catalogErr = e.status === 401 ? t('需要登录') : tr(e.message || '') || t('模型目录加载失败'); }
  finally { studio.catalogLoading = false; }
}
export const kindBlock = (page) => studio.catalog?.kinds?.[catKind(page)] || null;
export function groupsOf(page) { return kindBlock(page)?.groups || []; }
/** 这一页可用的模型：各服务的主列表 + 已经按需取回的备选（shelf）模型；gone（上游不再列出）的不算 */
export function modelsOf(page) {
  const out = [];
  for (const g of groupsOf(page)) {
    for (const m of [...(g.models || []), ...(g.shelf || [])]) {
      if (m.gone) continue;
      if (m.shelf) { const full = studio.resolved[m.key]; if (full) out.push({ ...full, shelf: true, provider: g.provider }); continue; }
      out.push({ ...m, provider: g.provider });
    }
  }
  return out;
}
/** 选模型：备选模型先按需取回完整卡（参数、inputs）再选；新模型选过就不再冒朱点 */
export async function pickModel(page, m) {
  if (!m?.key) return false;
  if (m.isNew && !studio.seen.has(m.key)) {
    studio.seen = new Set([...studio.seen, m.key]);
    try { localStorage.setItem(LS_SEEN, JSON.stringify([...studio.seen].slice(-300))); } catch {}
  }
  if (m.shelf && !studio.resolved[m.key]) {
    studio.resolving = m.key;
    try {
      const r = await studioApi.resolve(m.key);
      const full = r?.model || r;
      if (!full?.key) throw new Error('');
      studio.resolved = { ...studio.resolved, [m.key]: full };
    } catch {
      if (studio.resolving === m.key) studio.resolving = '';
      studio.notice = t('暂时无法获取 {model} 的参数', { model: tr(m.label || m.id) });
      return false;
    }
    if (studio.resolving !== m.key) return false;   // 期间又选了别的
    studio.resolving = '';
  }
  setModel(page, m.key);
  return true;
}
export function findModel(key) {
  for (const page of PAGES) { const m = modelsOf(page).find((x) => x.key === key); if (m) return m; }
  return null;
}
/** 作品 / 任务的模型显示名：先按「服务/模型」找；旧作品的 provider 是方言名（vertex）对不上，再按裸模型 id 在目录里找；
 *  都找不到就用裸 id（去掉 openai/ 这类服务前缀）。界面上一律显示名，id 只在右栏模型行里出现。 */
export function modelLabelOf(a) {
  const id = String(a?.model || '');
  // 两边都去掉厂商前缀再比：作品里记的常是「gpt-image-2.6-sunburst」，目录里是「openai/gpt-image-2.6-sunburst」
  const bare = (s) => String(s || '').replace(/^[\w.-]+\//, '');
  const all = PAGES.flatMap((p) => modelsOf(p));
  const m = findModel((a?.provider ? a.provider + '/' : '') + id)
    || all.find((x) => x.id === id) || all.find((x) => bare(x.id) === bare(id));
  return tr(m?.label || '') || bare(id);
}
/** 目录里某个模型 id 的显示名（参数来源行「沿用 X」用；认不出就回 id） */
export function labelForId(id) {
  for (const blk of Object.values(studio.catalog?.kinds || {})) for (const g of blk.groups || []) for (const m of g.models || []) if (m.id === id) return tr(m.label || m.id);
  return id;
}
/** 这一页当前用的模型：草稿里选过且还在目录里 → 它；否则目录默认；再否则第一个 */
export function currentModel(page) {
  const list = modelsOf(page);
  if (!list.length) return null;
  const d = studio.drafts[page];
  const pick = d.model && list.find((m) => m.key === d.model);
  if (pick) return pick;
  const def = kindBlock(page)?.defaults;
  return (def && list.find((m) => m.key === def.provider + '/' + def.model)) || list[0];
}
export function setModel(page, key) {
  studio.drafts[page].model = key;
  saveDrafts();
}
/** 手里有没有要改的图（尺寸的「原图」档只在这时出现、并成为默认）：有「改这张图」素材；或图像续改链上已有图、
 *  这次没给参考图（同服务端 applyEditDefaults：续改拿链上最后一张当改图对象） */
export function editingNow(page) {
  const d = studio.drafts[page];
  if (page === 'video') return !!currentModel(page)?.inputs?.video?.edit && (studio.focus?.page === page || d.inputs.some((x) => x.role === 'video'));
  if (d.inputs.some((x) => x.role === 'edit' || x.role === 'song')) return true;
  if (page !== 'image' || d.inputs.some((x) => x.role === 'ref')) return false;
  const v = studio.views.image;
  return !!v.thread || v.turns.some((x) => x.assets?.length);
}
/** 「原图」是多大：「改这张图」素材的宽高（作品 / 本机文件知道；工作空间文件只有缩略图，不知道就回 null），
 *  否则图像续改链上最后一张（同服务端：续改拿它当改图对象）。null = 不知道（界面只写「原图」，不编数字） */
export function originalDims(page) {
  const d = studio.drafts[page];
  const ed = d.inputs.find((x) => x.role === 'edit');
  if (ed) return ed.w > 0 && ed.h > 0 ? { width: ed.w, height: ed.h } : null;
  if (page !== 'image' || d.inputs.some((x) => x.role === 'ref')) return null;
  const last = [...studio.views.image.turns].reverse().find((x) => x.assets?.length)?.assets.at(-1);
  return last?.w > 0 && last?.h > 0 ? { width: last.w, height: last.h } : null;
}
/** 这一页参数的有效取值（ParamSpec 结算后） */
export function valuesOf(page, model = currentModel(page)) {
  const ins = studio.drafts[page].inputs;
  const has = (r) => ins.some((x) => x.role === r);
  return resolveValues(model?.params || [], studio.drafts[page].params, model?.id || '', { edit: editingNow(page), first: has('first'), last: has('last'), ref: has('ref') });
}
export function setParam(page, key, value) { studio.drafts[page].params[key] = value; saveDrafts(); }
/** 这一项回默认（把草稿里的值拿掉，resolveValues 自己回落到卡上的默认） */
export function resetParam(page, key) { delete studio.drafts[page].params[key]; saveDrafts(); }
/** 当前模型的参数全部回默认（别的模型独有的键留着，切回去还在）；负面提示词一起清 */
export function resetParams(page, model = currentModel(page)) {
  const d = studio.drafts[page];
  for (const s of model?.params || []) delete d.params[s.key];
  if (model?.inputs?.negative) d.negative = '';
  saveDrafts();
}

// —— 素材（输入岛里挂着的）——
let seq = 0;
/** input: { role, asset?, path?, upload?, url, name, kind, pending?, fromAsset? } */
export function addInput(page, input) {
  const d = studio.drafts[page];
  // 作品素材：带上作品宽高（尺寸「原图」显示实际像素用）；本机文件由 drag.js 读出后补
  if (input.asset && !(input.w > 0)) {
    const a = studio.assets.find((x) => x.id === input.asset);
    if (a?.w > 0 && a?.h > 0) input = { ...input, w: a.w, h: a.h };
  }
  const single = input.role === 'first' || input.role === 'last' || input.role === 'edit' || input.role === 'song';
  if (single) d.inputs = d.inputs.filter((x) => x.role !== input.role);
  // 一次只收一段音频的模型（Lyria 4：「改这首」和参考音频合计一段）：新放进来的顶掉原来那段
  if ((input.role === 'song' || input.role === 'audio') && currentModel(page)?.inputs?.clipMax === 1) d.inputs = d.inputs.filter((x) => x.role !== 'song' && x.role !== 'audio');
  d.inputs.push({ id: 'in' + ++seq, pending: false, ...input });
  return d.inputs[d.inputs.length - 1];   // 返回代理过的那一份（Svelte5：别改原字面量）
}
export function removeInput(page, id) {
  const d = studio.drafts[page];
  const it = d.inputs.find((x) => x.id === id);
  d.inputs = d.inputs.filter((x) => x.id !== id);
  if (it?.url?.startsWith('blob:')) URL.revokeObjectURL(it.url);
  // 血缘是跟着这份素材来的：素材拿掉了、也没有别的素材来自同一件作品，就不再记 parent
  if (it?.fromAsset && d.parent?.id === it.fromAsset && !d.inputs.some((x) => x.fromAsset === it.fromAsset)) d.parent = null;
}
export function swapFrames(page) {
  for (const x of studio.drafts[page].inputs) {
    if (x.role === 'first') x.role = 'last';
    else if (x.role === 'last') x.role = 'first';
  }
}
export const clearParent = (page) => { studio.drafts[page].parent = null; };

/** 角色在当前模型下能不能放（落点托盘、＋菜单、接着做共用） */
export function roleOk(page, role, model = currentModel(page)) {
  return roleState(model, role, studio.drafts[page].inputs);
}
/** 当前模型接不了这个角色时，在目录里找第一个接得了的（接着做 / 发到 Studio 用） */
export function modelForRole(page, role) {
  const cur = currentModel(page);
  if (!role || roleState(cur, role, studio.drafts[page].inputs).ok) return cur;
  return modelsOf(page).find((m) => roleState(m, role, studio.drafts[page].inputs).ok) || null;
}
function ensureRole(page, role) {
  const cur = currentModel(page);
  const m = modelForRole(page, role);
  if (m && cur && m.key !== cur.key) {
    setModel(page, m.key);
    studio.notice = t('已切换到 {model}，该模型支持{role}', { model: tr(m.label), role: roleName(role) });
  }
  return m;
}
export function roleName(role) {
  return { edit: t('待编辑图像'), ref: t('参考图'), first: t('首帧'), last: t('尾帧'), audio: t('参考音频'), video: t('参考视频'), song: t('改这首') }[role] || role;
}
/** 素材块下方的角色小字：中文就是角色名，英文换成短词（「edit this image」放不进素材块宽度） */
export function roleTag(role) {
  return { edit: tc('角标', '待编辑'), ref: tc('角标', '参考图'), first: tc('角标', '首帧'), last: tc('角标', '尾帧'), audio: tc('角标', '参考音频'), video: tc('角标', '参考视频'), song: tc('角标', '改这首') }[role] || roleName(role);
}

// —— 任务 ——
let tickTimer = null;
function syncTicker() {
  const any = studio.jobs.some(isActive);
  if (any && !tickTimer) tickTimer = setInterval(() => { studio.clock = Date.now(); }, 1000);
  else if (!any && tickTimer) { clearInterval(tickTimer); tickTimer = null; }
}
const doneHooks = new Set();
/** 任务完成回调（外壳用它做「作品飞进侧栏」）：fn(job) */
export function onJobDone(fn) { doneHooks.add(fn); return () => doneHooks.delete(fn); }

export function upsertJob(raw) {
  if (!raw?.id) return null;
  const i = studio.jobs.findIndex((x) => x.id === raw.id);
  const prev = i >= 0 ? studio.jobs[i] : null;
  // 第一次见到就已经结束的（进页对账拉回来的历史任务）不算「刚完成」：不冒点、不飞进侧栏
  const wasActive = prev ? isActive(prev) : isActive(raw) || !!raw.__mine;
  let job, revived = false;
  if (prev) {
    // 状态只往前走：总线的「完成」可能比创建接口的回包先到，回包里的 queued 不许把它拉回去。
    // 例外是可以继续查询的失败任务：继续查询（本页、别的设备或 agent 发起）把它拉回运行中，旧的报错一起清掉
    if (!isActive(prev) && isActive(raw) && !(prev.state === 'error' && prev.resumable)) {
      // 创建回包也带空 result，不能覆盖抢先到达的成片。
      if (raw.__mine) prev.__mine = true;
    }
    else if (!isActive(prev) && isActive(raw)) { Object.assign(prev, { error: null, resumable: false }, raw); revived = true; }
    else Object.assign(prev, raw);
    job = prev;
  }
  else { studio.jobs.unshift(raw); job = studio.jobs[0]; }
  studio.jobs.sort((a, b) => ts(b.createdAt) - ts(a.createdAt));
  if (job.state === 'done') {
    // 结果并进素材架和对应的墙（按 id 去重，重复到达无害）；只有亲眼看着它跑完的才冒点、调完成回调
    prependAssets(job.result || []);
    attachToView(job);
    if (wasActive) {
      studio.unseen++;
      for (const fn of doneHooks) try { fn(job); } catch {}
    }
  } else if (job.state === 'error' || job.state === 'canceled') {
    // 墙上只留亲眼看着失败的（ErrCard 原地出）；进页对账拉回来的旧失败不往墙上摆
    if (job.state === 'error' && wasActive) job._failSeen = true;
    attachToView(job);
  } else if (revived) {
    // 继续查询把失败任务拉回运行中：图像焦点里那一轮也切回进行中，别留着旧报错和「重试」
    attachToView(job);
  }
  syncTicker();
  return job;
}

// 任务的结果接回它所在的画布：图像页的续改链里找那一轮；其余页如果正盯着这个任务就换成结果
function attachToView(job) {
  const page = pageOf(job.kind);
  if (page === 'image') {
    const v = studio.views.image;
    const turn = v.turns.find((x) => x.jobId === job.id);
    if (turn) {
      const was = turn.state;
      turn.state = job.state; turn.error = job.error || '';
      turn.assets = (job.result || []).filter((a) => !goneAssets.has(a?.id));
      // 续改链的 id ＝ 链上第一张作品的 id（后端 listAssets / loadThread 按 sessionId||id 分组）：
      // 第一轮出图时服务端还没有 thread 可回报，这里就拿第一张的 id 当链 id，下一轮带上它才接得上上下文
      const th = job.thread || job.result?.[0]?.thread || (job.state === 'done' && !v.thread && v.turns[0] === turn ? job.result?.[0]?.id : null);
      if (th && (!v.thread || v.thread === job.thread)) v.thread = th;
      // 焦点里续改出了新的一版：焦点跟到这一版（版本条的墨圈落在最新的上）
      const last = turn.assets.at(-1);
      if (was !== 'done' && job.state === 'done' && last && studio.focus?.page === 'image') studio.focus = { page: 'image', asset: last };
    }
    return;
  }
  if (page === 'video' && studio.focus?.page === page && studio.focus.pendingId === job.id && job.state === 'done') {
    const asset = job.result?.find((a) => a.kind === 'video' && !goneAssets.has(a.id));
    if (asset) {
      studio.focus = { page, asset };
      studio.views.video.focus = { asset };
    }
  }
  const v = studio.views[page];
  if (v && v.focus?.jobId === job.id && job.state === 'done' && job.result?.[0] && !goneAssets.has(job.result[0].id)) v.focus = { asset: job.result[0], jobId: job.id };
}

export async function reconcile() {
  try {
    const r = await studioApi.jobs();
    // 后端回 { active: 进行中, jobs: 最近 50 条 }（两组可能重叠，按 id 合并）
    for (const j of [...(r?.jobs || []), ...(r?.active || [])]) upsertJob(j);
    adoptActive();
  } catch {}
}

// 在跑的任务墙上自己会画（wallJobs）；只有打开着的图像焦点要把这条链上在跑的轮次接回来
// （刷新 / 换设备回来、或者在跑时打开了这条链），免得版本条上看不到正在改的那一版
function adoptActive() {
  const v = studio.views.image;
  if (studio.focus?.page !== 'image' || !v.thread) return;
  const mine = studio.jobs.filter((x) => isActive(x) && x.kind === 'image' && x.thread === v.thread && !v.turns.some((tn) => tn.jobId === x.id));
  for (const j of mine.reverse()) v.turns.push({ jobId: j.id, prompt: j.prompt || '', state: j.state, assets: [], error: '', srcUrl: '' });
}

// 详情页里可见的源片与实际提交共用同一判断，不能让不收视频的模型悄悄退回纯文字。
export function videoContext(model) {
  const inputs = studio.drafts.video.inputs;
  const link = videoContinuation(studio.focus, inputs);
  const cap = model?.inputs?.video;
  const extra = link?.implicit ? 1 : 0;
  const count = inputs.filter((x) => x.role === 'video').length + extra;
  let error = '';
  if (link && !cap) error = t('当前模型不支持视频输入，请切换模型或移除源视频');
  else if (cap?.edit && count && inputs.length + extra > 1) error = t('编辑视频时仅支持一段源视频，请移除其他素材');
  else if (cap && count > (cap.max ?? 1)) error = t('视频数量超出模型上限，请移除多余视频');
  return { ...link, error };
}

/** 生成：组请求体（§3.3）→ POST → 镜像任务；返回 { ok, error } */
export async function submit(page, text) {
  const model = currentModel(page);
  if (!model) return { ok: false, error: t('暂无可用模型，请先在设置中连接服务') };
  const d = studio.drafts[page];
  if (d.inputs.some((x) => x.pending)) return { ok: false, error: t('正在上传素材…') };
  // 从墙上发 = 另起一张；焦点里发 = 续改这条链（链 id、血缘都从 views.image 接）
  if (page === 'image' && studio.focus?.page !== 'image') newImageThread();
  const values = valuesOf(page, model);
  // 自定义尺寸不合规（倍数 / 边长 / 比例 / 像素）：发出去也是 400，先拦下，那一行已经标红
  const bad = paramIssues(model.params || [], values)[0];
  if (bad) return { ok: false, error: t('{param}：{issue}', { param: paramLabel(bad.spec), issue: sizeIssueText(bad.issues[0]) }) };
  const params = payloadParams(model.params || [], values, d.params);
  const body = {
    kind: catKind(page), key: model.key, prompt: (text || '').trim(), params,
    inputs: d.inputs.map((x) => {
      const o = { role: x.role };
      if (x.asset) o.asset = x.asset; else if (x.path) o.path = x.path; else if (x.upload) o.upload = uploadRel(x.upload);
      return o;
    }),
  };
  // 负面提示词按契约是顶层字段：模型 inputs.negative 为真时输入岛下的参数里有这一栏（草稿 negative）；
  // 万一某张卡把它写成 ParamSpec（negative / negativePrompt），也挪成顶层
  for (const k of ['negative', 'negativePrompt']) if (k in body.params) { body.negative = body.params[k]; delete body.params[k]; }
  if (model.inputs?.negative && d.negative?.trim()) body.negative = d.negative.trim();
  let parent = d.parent?.id || d.inputs.find((x) => x.fromAsset)?.fromAsset || null;
  const video = page === 'video' ? videoContext(model) : null;
  if (video?.error) return { ok: false, error: video.error };
  if (video?.focus) {
    parent = video.parent;
    body.thread = video.thread;
    if (video.implicit) body.inputs.unshift({ role: 'video', asset: parent });
  }
  if (page === 'image') {
    const v = studio.views.image;
    const prev = [...v.turns].reverse().find((x) => x.assets?.length)?.assets.at(-1) || null;
    // 链 id 兜底：画布上已经有图（从作品流打开的单张、旧作品）却还没有链 id 时，用第一张的 id（同后端的分组规则）
    if (!v.thread && prev) v.thread = prev.thread || v.turns.find((x) => x.assets?.length)?.assets[0]?.id || null;
    if (v.thread) body.thread = v.thread;
    // 续改链里接着说「改成…」：新图是从焦点里正看着的那一版改出来的（版本条切回第 2 版再说一句，就接在第 2 版上），
    // 没有焦点时才退回链上最后一张
    const seen = studio.focus?.page === 'image' ? studio.focus.asset : null;
    // 参考素材另在 inputs 里。它的 fromAsset 不能盖过版本条正在编辑的那张图。
    if (seen) parent = seen.id;
    else if (!parent && prev) parent = prev.id;
  }
  if (parent) body.parent = parent;
  // 只有焦点里发的进版本条；墙上发的由墙按 wallJobs 画
  let turn = null;
  if (page === 'image' && studio.focus?.page === 'image') {
    const src = d.inputs.find((x) => x.role === 'edit' || x.role === 'ref');
    studio.views.image.turns.push({ jobId: null, prompt: body.prompt, state: 'queued', assets: [], error: '', srcUrl: src?.url || '' });
    turn = studio.views.image.turns[studio.views.image.turns.length - 1];
  }
  try {
    const r = await studioApi.createJob(body);
    const job = upsertJob({ ...r.job, __mine: true, kind: r.job?.kind || body.kind, prompt: r.job?.prompt ?? body.prompt, key: r.job?.key || body.key, createdAt: r.job?.createdAt || Date.now() });
    if (turn) { turn.jobId = job.id; attachToView(job); }
    // 等待回包时可能已经返回或打开了另一件作品，完成通知也可能比创建回包先到。
    if (video?.focus && studio.focus === video.focus) {
      studio.focus.pendingId = job.id;
      attachToView(job);
    }
    // 发出去之后：素材与 parent 清掉（图像续改链靠 thread 接着走），正文由调用方清
    d.inputs = []; d.parent = null;
    return { ok: true, job };
  } catch (e) {
    if (turn) studio.views.image.turns.splice(studio.views.image.turns.indexOf(turn), 1);
    return { ok: false, error: e.status === 401 ? t('需要登录') : tr(e.message || '') || t('生成失败') };
  }
}

/**
 * 工作台发任务（方案 §13.4）：按当前看的这一版改——显式「改这张图」+ 工具的参数覆盖 + 可选蒙版，进图像续改链的 turns。
 * 不走 submit：输入栏里挂着的素材、草稿血缘都不动（接着改一句话仍走 submit，带蒙版时才走这里）。
 * tool：select | cutout | vector | reframe | upscale。
 * opts：{ asset（改这张图；SVG 版传它的 PNG 预览）, from（正看着的那一版的作品 id，记血缘，默认同 asset）, prompt,
 *         params（覆盖草稿参数；值为 undefined 的键拿掉）, mask: { blob, strokes, nat }（选取的蒙版）, toolArg（版本卡上写的「16:9」「4K」）}
 * 后端核对：蒙版 / 放大 / SVG 都照带 thread——作品照记进这条链（sessionId）；放大和 SVG 分层的请求体本来就不带链上的历史，
 * 带蒙版的会带（Nano Banana 3 的 BASE_IMAGE + MASK 跟在历史后面）。回 { ok, job?, error? }。
 */
export async function benchRun(tool, opts = {}) {
  const page = 'image';
  const model = currentModel(page);
  if (!model) return { ok: false, error: t('暂无可用模型，请先在设置中连接服务') };
  const asset = opts.asset || (studio.focus?.page === page ? studio.focus.asset : null);
  if (!asset?.id) return { ok: false, error: t('生成失败') };
  const d = studio.drafts[page];
  const values = resolveValues(model.params || [], d.params, model.id || '', { edit: true });
  const bad = paramIssues(model.params || [], values)[0];
  if (bad) return { ok: false, error: t('{param}：{issue}', { param: paramLabel(bad.spec), issue: sizeIssueText(bad.issues[0]) }) };
  const params = payloadParams(model.params || [], values, d.params);
  // 任务档由工具定：草稿里选过「放大 / SVG」的别带进选取、抠图、画幅
  delete params.task;
  for (const [k, x] of Object.entries(opts.params || {})) { if (x === undefined || x === null || x === '') delete params[k]; else params[k] = x; }
  for (const k of ['negative', 'negativePrompt']) delete params[k];
  const v = studio.views.image;
  if (!v.thread) v.thread = asset.thread || v.turns.find((x) => x.assets?.length)?.assets[0]?.id || asset.id;
  const prompt = String(opts.prompt || '').trim();
  const body = { kind: catKind(page), key: model.key, prompt, params, inputs: [{ role: 'edit', asset: asset.id }], thread: v.thread, parent: opts.from || asset.id };
  if (model.inputs?.negative && d.negative?.trim() && tool !== 'upscale') body.negative = d.negative.trim();
  // 先占一格（墨马上晕开），蒙版传上去、任务建好再接上任务号；哪一步没成就把这一格拿掉
  v.turns.push({ jobId: null, prompt, state: 'queued', assets: [], error: '', srcUrl: '', tool, toolArg: opts.toolArg || '', from: opts.from || asset.id,
    region: opts.mask ? { strokes: opts.mask.strokes, nat: opts.mask.nat } : null });
  const turn = v.turns[v.turns.length - 1];
  const drop = () => { const i = studio.views.image.turns.indexOf(turn); if (i >= 0) studio.views.image.turns.splice(i, 1); };
  try {
    if (opts.mask?.blob) {
      const up = await studioApi.upload('mask-' + asset.id + '.png', opts.mask.blob);
      const rel = uploadRel(up?.path);
      if (!rel) throw new Error(t('上传失败：{name}', { name: 'mask.png' }));
      body.inputs.push({ role: 'mask', upload: rel });
    }
    const r = await studioApi.createJob(body);
    const job = upsertJob({ ...r.job, __mine: true, kind: r.job?.kind || body.kind, prompt: r.job?.prompt ?? body.prompt, key: r.job?.key || body.key, createdAt: r.job?.createdAt || Date.now() });
    turn.jobId = job.id;
    attachToView(job);
    return { ok: true, job };
  } catch (e) {
    drop();
    return { ok: false, error: e.status === 401 ? t('需要登录') : tr(e.message || '') || t('生成失败') };
  }
}
/** 版本卡上「移除」一格失败的空样：这一轮从链上拿掉，墙上那张失败卡一起收起 */
export function dropTurn(turn) {
  const v = studio.views.image;
  const i = v.turns.indexOf(turn);
  if (i >= 0) v.turns.splice(i, 1);
  if (turn?.jobId) dismissJob(turn.jobId);
}

export async function cancelJob(id) {
  try { await studioApi.cancelJob(id); } catch {}
  reconcile();
}
/** 失败的任务按原样再发一次。上游受理过的（有上游任务号）再发就是再生成、再计费一次，先确认 */
export async function retryJob(job) {
  if (job.upstreamId || job.resumable || job.uncancelable) {
    const ok = await uiConfirm(t('重新提交此任务？'), {
      detail: job.resumable
        ? t('服务商已受理此任务，重新提交将重新生成并再次计费。如仅需获取上次结果，请使用「继续查询」。')
        : t('服务商已受理此任务，重新提交将重新生成并再次计费。'),
      okLabel: t('重新提交'),
    });
    if (!ok) return false;
  }
  try {
    const body = { kind: job.kind, key: job.key, prompt: job.prompt, params: job.params || {}, inputs: job.inputs || [] };
    for (const k of ['negative', 'thread', 'parent']) if (job[k]) body[k] = job[k];
    const r = await studioApi.createJob(body);
    const nj = upsertJob({ ...r.job, __mine: true, kind: r.job?.kind || job.kind, prompt: r.job?.prompt ?? job.prompt, key: r.job?.key || job.key, createdAt: r.job?.createdAt || Date.now() });
    // 墙上那张失败卡收起、新任务在原处画；图像焦点的版本条上那一轮换成新任务接着看
    dismissJob(job.id);
    const page = pageOf(job.kind);
    if (nj && page === 'image') {
      const turn = studio.views.image.turns.find((x) => x.jobId === job.id);
      if (turn) { turn.jobId = nj.id; turn.state = nj.state; turn.error = ''; }
    } else if (nj && page && studio.views[page]?.focus?.jobId === job.id) studio.views[page].focus = { jobId: nj.id };
    return true;
  }
  catch { return false; }
}

/** 继续查询：已提交、因轮询超时或服务重启中断的任务，只向上游查结果，不重新提交、不再计费 */
export async function resumeJob(job) {
  try {
    const r = await studioApi.resumeJob(job.id);
    if (r?.job) upsertJob({ ...r.job, error: null, resumable: false });
    return { ok: true };
  } catch (e) {
    reconcile();
    return { ok: false, error: tr(e?.message || '') || t('继续查询失败') };
  }
}

// —— 作品 ——
// 本页面里删掉过的作品：旧任务记录（对账、晚到的总线事件、没升级的后端）的 result 里还带着它，别再并回来
const goneAssets = new Set();
// 任务结果并进素材架和各自那一页的墙（按作品的 kind 归页：视频任务带出来的尾帧图进图像墙）
function prependAssets(list) {
  const q = studio.q.trim().toLowerCase();
  mergeAssets(studio.assets, list, {
    gone: goneAssets, done: studio.assetsDone,
    accept: (a) => (studio.filter === 'all' || a.kind === studio.filter) && (!q || String(a.prompt || '').toLowerCase().includes(q) || String(a.model || '').toLowerCase().includes(q)),
  });
  for (const page of PAGES) {
    const w = studio.walls[page];
    mergeAssets(w.items, (list || []).filter((a) => a?.kind === PAGE_ASSET_KIND[page]), { gone: goneAssets, done: w.done });
  }
}

// —— 作品墙（每页一面，只拉这一页的种类）——
const wallSeq = { image: 0, video: 0, voice: 0, music: 0 };
/** 拉一页的墙：reset = 从头拉（拉取途中刚完成的结果留在最前面）；否则接着翻下一页 */
export async function loadWall(page, reset = true) {
  const w = studio.walls[page];
  if (!w) return;
  if (!reset && (w.done || w.loading || !w.loaded)) return;
  const my = ++wallSeq[page];
  w.loading = true;
  try {
    const r = await studioApi.assets({ kind: PAGE_ASSET_KIND[page], cursor: reset ? '' : w.cursor });
    if (my !== wallSeq[page]) return;
    const items = r?.items || [];
    if (reset) w.items = resetWallItems(w.items, items, goneAssets);
    else appendAssets(w.items, items, goneAssets);
    w.cursor = r?.cursor || null;
    w.done = !r?.cursor;
    w.err = '';
    w.loaded = true;
  } catch (e) { if (my === wallSeq[page]) w.err = e.status === 401 ? t('需要登录') : t('作品加载失败'); }
  finally { if (my === wallSeq[page]) w.loading = false; }
}
/** 墙滚到底：接着翻 */
export const moreWall = (page) => loadWall(page, false);
/** 这一页的墙还没拉过就拉（切页、打开作品时调；拉过的不重拉） */
export function ensureWall(page) {
  const w = studio.walls[page];
  if (w && !w.loaded && !w.loading) loadWall(page, true);
}
// 进 Studio 时先拉眼前这一页，其余三页等空闲了一页一页拉：手机一进来别同时打四个列表请求
function warmWalls() {
  const rest = PAGES.filter((p) => p !== studio.page);
  const idle = (fn) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 2500 }) : setTimeout(fn, 900));
  const next = () => {
    const p = rest.shift();
    if (!p) return;
    const w = studio.walls[p];
    (w.loaded || w.loading ? Promise.resolve() : loadWall(p, true)).finally(() => idle(next));
  };
  idle(next);
}

// —— 墙上的任务 ——
/** 这一页要在墙上画的任务：在跑的（所有来源）+ 本页面里亲眼看着失败、还没收起的；新的在前 */
export function wallJobs(page) { return pickWallJobs(studio.jobs, page); }
/** 收起墙上的一张失败卡 */
export function dismissJob(id) {
  const j = studio.jobs.find((x) => x.id === id);
  if (j) j._dismissed = true;
}

// —— 挑选态（素材架：点一张就当这一页的这个角色）——
export function startPick(page, role) { studio.pick = { page, role }; }
export function endPick() { studio.pick = null; }
let assetsSeq = 0;
let assetsBroke = true;   // 没读到的那次是不是从头读：换了搜索词的翻页位置接不上，得从头
export async function loadAssets(reset = true) {
  if (!reset && (studio.assetsDone || studio.assetsLoading)) return;
  if (studio.assetsErr && assetsBroke) reset = true;   // 从头那次还没读到：这时翻页，是拿新的搜索词接着旧的位置读
  const my = ++assetsSeq;
  studio.assetsLoading = true;
  try {
    const r = await studioApi.assets({ kind: studio.filter === 'all' ? '' : studio.filter, q: studio.q.trim(), cursor: reset ? '' : studio.cursor });
    if (my !== assetsSeq) return;
    const items = r?.items || [];
    if (reset) studio.assets = items;
    else for (const a of items) if (!studio.assets.some((x) => x.id === a.id)) studio.assets.push(a);
    studio.cursor = r?.cursor || null;
    studio.assetsDone = !r?.cursor;
    studio.assetsErr = '';
  } catch (e) { if (my === assetsSeq) { assetsBroke = reset; studio.assetsErr = e.status === 401 ? t('需要登录') : t('作品加载失败'); } }
  finally { if (my === assetsSeq) studio.assetsLoading = false; }
}
/**
 * 上一次没读到的再读一次（模型目录、眼前这面墙、素材架）：连上服务器、回到前台、走进这一页时各来一次。它们自己不重试，不然接口一坏就一直重发；
 * 没有人叫的话，服务器重启那几秒里在后台先挂上的，进来以后一直是空的，也没有模型可选。素材架断在翻页上的从那一页接着读，已经翻出来的不重来
 */
export function retryUnread() {
  if (studio.catalogErr && !studio.catalogLoading) loadCatalog();
  ensureWall(studio.page);
  if (studio.assetsErr && !studio.assetsLoading) loadAssets(assetsBroke);
}
// 从本地各处拿掉一件作品（自己删的、别的设备删了经总线推来的，都走它）
function dropAsset(id) {
  goneAssets.add(id);
  studio.assets = studio.assets.filter((a) => a.id !== id);
  for (const page of PAGES) {
    const w = studio.walls[page];
    if (w.items.some((a) => a.id === id)) w.items = w.items.filter((a) => a.id !== id);
  }
  for (const page of ['video', 'voice', 'music']) if (studio.views[page].focus?.asset?.id === id) studio.views[page].focus = null;
  for (const turn of studio.views.image.turns) turn.assets = (turn.assets || []).filter((a) => a.id !== id);
  // 焦点正看着它：图像链上还有别的版本就落到最新那一版，否则关掉焦点
  if (studio.focus?.asset?.id === id) {
    const rest = studio.focus.page === 'image' ? studio.views.image.turns.flatMap((x) => x.assets || []).at(-1) : null;
    if (rest) studio.focus = { page: 'image', asset: rest };
    else closeFocus();
  }
}
// 服务端后台补上的字段（视频宽高 / 时长、音频波形）：就地补进各处持有的同一件作品
const PATCHABLE = ['w', 'h', 'duration', 'peaks'];
function patchAsset(id, patch) {
  if (!patch || typeof patch !== 'object') return;
  const p = Object.fromEntries(PATCHABLE.filter((k) => patch[k] != null).map((k) => [k, patch[k]]));
  if (!Object.keys(p).length) return;
  const hit = (a) => { if (a?.id === id) Object.assign(a, p); };
  studio.assets.forEach(hit);
  for (const page of PAGES) studio.walls[page].items.forEach(hit);
  for (const turn of studio.views.image.turns) (turn.assets || []).forEach(hit);
  for (const j of studio.jobs) (j.result || []).forEach(hit);
  hit(studio.focus?.asset);
}
/** 删作品：回 { ok, error? }。404 = 已经被别的设备 / 页面删掉了，按删成处理（别把幽灵作品放回列表）。 */
export async function deleteAsset(id) {
  const prev = studio.assets;
  const prevWalls = Object.fromEntries(PAGES.map((p) => [p, studio.walls[p].items]));
  dropAsset(id);
  try { await studioApi.deleteAsset(id); return { ok: true }; }
  catch (e) {
    if (e?.status === 404) return { ok: true };
    goneAssets.delete(id);
    studio.assets = prev;
    for (const p of PAGES) studio.walls[p].items = prevWalls[p];
    return { ok: false, error: e?.status ? tr(e.message || '') : tc('vertex', '无法连接服务器，请重试') };
  }
}
export async function saveAsset(id, dir) {
  try { const r = await studioApi.saveAsset(id, dir); const a = studio.assets.find((x) => x.id === id); if (a && r?.wsPath) a.wsPath = r.wsPath; return r; }
  catch (e) { return { ok: false, error: tr(e.message || '') }; }
}

let flashTimer = 0;
/**
 * 打开一件作品：切到它那一页。图像 / 视频设焦点（图像另接回它的续改链，按 thread 拉全链）；
 * 配音 / 音乐没有焦点，只让墙上那一行闪一下（studio.flash）。
 */
export async function openAsset(a) {
  const page = pageOf(a?.kind);
  if (!page) return;
  studio.page = page;
  ensureWall(page);
  if (page !== 'image') {
    studio.views[page].focus = { asset: a };
    if (page === 'video') studio.focus = { page, asset: a };
    else {
      if (studio.focus && studio.focus.page !== 'image') studio.focus = null;
      studio.flash = a.id;
      clearTimeout(flashTimer);
      flashTimer = setTimeout(() => { if (studio.flash === a.id) studio.flash = ''; }, 1600);
    }
    return;
  }
  studio.focus = { page: 'image', asset: a };
  const v = studio.views.image;
  v.turns = [{ jobId: null, prompt: a.prompt || '', state: 'done', assets: [a], error: '', srcUrl: '' }];
  v.thread = a.thread || a.id;
  if (!a.thread) { adoptActive(); return; }
  try {
    const r = await studioApi.assets({ kind: 'image', thread: a.thread });
    const items = (r?.items || []).filter((x) => !goneAssets.has(x.id)).sort((x, y) => ts(x.createdAt) - ts(y.createdAt));
    if (items.length && v.thread === a.thread) v.turns = items.map((x) => ({ jobId: x.jobId || null, prompt: x.prompt || '', state: 'done', assets: [x], error: '', srcUrl: '' }));
  } catch {}
  adoptActive();
}
/** 关掉焦点（返回 / Esc / 点空白 / 素材行「接着改」的 ×）：图像另起一张，下次从墙上发就是新的一条链 */
export function closeFocus() {
  const f = studio.focus;
  studio.focus = null;
  if (!f) return;
  if (f.page === 'image') {
    newImageThread();
    // 血缘是跟着焦点来的（继续改这张图）：素材里没有来自它的，就不再记
    const d = studio.drafts.image;
    if (d.parent && !d.inputs.some((x) => x.fromAsset === d.parent.id)) d.parent = null;
  } else if (studio.views[f.page]) studio.views[f.page].focus = null;
}
/** 另起一条续改链（图像焦点一并关掉：焦点看的就是这条链） */
export function newImageThread() {
  studio.views.image = { thread: null, turns: [] };
  if (studio.focus?.page === 'image') studio.focus = null;
}

/** 复用参数：把一件作品的模型和参数放回它那一页的输入框（正文也放回去）。模型不在目录里了就只放参数和正文 */
export function reuseParams(a) {
  const page = pageOf(a?.kind);
  if (!page) return false;
  studio.page = page;
  const d = studio.drafts[page];
  const m = matchModel(modelsOf(page), a);
  if (m) d.model = m.key;
  d.params = { ...(a.params || {}) };
  if (typeof a.negative === 'string' && a.negative) d.negative = a.negative;
  saveDrafts();
  if (a.prompt) studio.pendingText = { page, text: a.prompt };
  return true;
}

/**
 * 重画：用这件作品的模型 / 参数 / 提示词（含负面）原样再跑一次，草稿不动。回 { ok, job?, error? }。
 * 模型不在目录里了：退回 reuseParams（参数和正文放回输入框让人自己挑模型），回 { ok: false, reused: true, error }。
 * 素材一起带上（作品记录里有；更早的作品没记，退回任务表）；不接续改链：重画是另起一张。
 */
export async function rerun(a) {
  const page = pageOf(a?.kind);
  if (!page) return { ok: false, error: t('生成失败') };
  const m = matchModel(modelsOf(page), a);
  if (!m) { reuseParams(a); return { ok: false, reused: true, error: t('原模型已不可用，参数已填回输入框') }; }
  const src = a.jobId ? studio.jobs.find((x) => x.id === a.jobId) : null;
  const used = a.inputs || src?.inputs;
  const body = { kind: catKind(page), key: m.key, prompt: String(a.prompt || ''), params: { ...(src?.params || a.params || {}) }, inputs: Array.isArray(used) ? used : [] };
  const neg = src?.negative || a.negative;
  if (neg) body.negative = neg;
  const parent = src?.parent || a.parents?.[0];
  if (page === 'video' && a.thread && parent) {
    body.thread = a.thread;
    if (!used) body.inputs = [{ role: 'video', asset: parent }];
  }
  if (parent && !goneAssets.has(parent)) body.parent = parent;
  try {
    const r = await studioApi.createJob(body);
    const job = upsertJob({ ...r.job, __mine: true, kind: r.job?.kind || body.kind, prompt: r.job?.prompt ?? body.prompt, key: r.job?.key || body.key, createdAt: r.job?.createdAt || Date.now() });
    return { ok: true, job };
  } catch (e) {
    return { ok: false, error: e.status === 401 ? t('需要登录') : tr(e.message || '') || t('生成失败') };
  }
}

// —— 接着做（§5.1 表）——
// action: edit | ref | first | last | music | voice | audio | song
export function continueWith(a, action) {
  const kind = a?.kind;
  const thumb = mediaSrc(a, kind === 'image' || kind === 'video' ? 'thumb' : undefined);
  const parent = { id: a.id, kind, thumb, prompt: a.prompt || '' };
  if (action === 'edit' || action === 'ref') {
    studio.page = 'image';
    if (action === 'edit') {
      // 继续改这张图：接回它的续改链（画布上就是这条链，上下文由后端按 thread 重建）；
      // 不再把同一张图另挂成素材——链里已经有它，挂了等于发两遍。血缘记到用户点的这一张（可能在链中间）。
      openAsset(a);
      studio.drafts.image.inputs = studio.drafts.image.inputs.filter((x) => x.role !== 'edit');
      studio.drafts.image.parent = parent;
      return 'image';
    }
    newImageThread();
    ensureRole('image', action);
    addInput('image', { role: action, asset: a.id, url: thumb, name: a.prompt || '', kind: 'image', fromAsset: a.id });
    studio.drafts.image.parent = parent;
    return 'image';
  }
  if (action === 'first' || action === 'last' || (action === 'vref')) {
    const role = action === 'vref' ? 'ref' : action;
    studio.page = 'video';
    ensureRole('video', role);
    addInput('video', { role, asset: a.id, url: thumb, name: a.prompt || '', kind: 'image', fromAsset: a.id });
    studio.drafts.video.parent = parent;
    return 'video';
  }
  if (action === 'music' || action === 'voice') {
    studio.page = action;
    studio.drafts[action].parent = parent;
    return action;
  }
  if (action === 'vvideo' || action === 'vaudio') {
    if (action === 'vvideo' && studio.focus?.page === 'video') closeFocus();
    const role = action === 'vvideo' ? 'video' : 'audio';
    studio.page = 'video';
    ensureRole('video', role);
    addInput('video', { role, asset: a.id, url: role === 'video' ? thumb : '', name: a.prompt || '', kind: role, fromAsset: a.id });
    studio.drafts.video.parent = parent;
    return 'video';
  }
  if (action === 'song') {
    // 接着改这首（Lyria 4）：带签名的作品原样接着改；换到能改歌的模型，原来那段音频素材让位
    studio.page = 'music';
    ensureRole('music', 'song');
    addInput('music', { role: 'song', asset: a.id, url: '', name: a.prompt || '', kind: 'audio', fromAsset: a.id });
    studio.drafts.music.parent = parent;
    return 'music';
  }
  if (action === 'audio') {
    const page = studio.page === 'music' || studio.page === 'voice' ? studio.page : 'voice';
    studio.page = page;
    ensureRole(page, 'audio');
    addInput(page, { role: 'audio', asset: a.id, url: '', name: a.prompt || '', kind: 'audio', fromAsset: a.id });
    studio.drafts[page].parent = parent;
    return page;
  }
  return null;
}
/** 某件作品的「接着做」菜单项（按目录里有没有模型接得了来显隐） */
export function continueActions(a) {
  const out = [];
  const any = (page, role) => modelsOf(page).some((m) => roleState(m, role, []).ok);
  if (a?.kind === 'image') {
    if (any('image', 'edit')) out.push({ id: 'edit', label: t('继续编辑此图像'), page: 'image' });
    if (any('image', 'ref')) out.push({ id: 'ref', label: t('用作参考图'), page: 'image' });
    if (any('video', 'first')) out.push({ id: 'first', label: t('用作视频首帧'), page: 'video' });
    if (any('video', 'last')) out.push({ id: 'last', label: t('用作视频尾帧'), page: 'video' });
    if (any('video', 'ref')) out.push({ id: 'vref', label: t('用作视频参考图'), page: 'video' });
  } else if (a?.kind === 'video') {
    if (any('video', 'video')) out.push({ id: 'vvideo', label: t('用作参考视频'), page: 'video' });
    if (modelsOf('music').length) out.push({ id: 'music', label: t('为视频配乐'), page: 'music' });
    if (modelsOf('voice').length) out.push({ id: 'voice', label: t('为视频配音'), page: 'voice' });
  } else if (a?.kind === 'audio' || a?.kind === 'music') {
    // 带编辑签名的（Lyria 4 出的）能原样接着改、带人声也行；别的音乐只能当纯器乐改编，配音（人声）上游会拒，不给
    if (a.kind === 'music' && any('music', 'song')) out.push({ id: 'song', label: a.signed ? t('接着改这首') : t('改编这首'), page: 'music' });
    if (any('voice', 'audio') || any('music', 'audio')) out.push({ id: 'audio', label: t('用作参考音频'), page: 'voice' });
    if (any('video', 'audio')) out.push({ id: 'vaudio', label: t('用作视频参考音频'), page: 'video' });
  }
  return out;
}

// —— 核心入口发来的素材（lib/state.svelte.js 的 studioInbox：工作空间「发到 Media Studio」、agent 的 ui.cmd）——
// item: { page, text?, input?: { role?, path?, upload?, url?, name, kind } }
export function takeInbox(inbox) {
  const items = inbox.items.splice(0);
  for (const it of items) {
    const page = pageOf(it.page) || 'image';
    studio.page = page;
    if (it.text) studio.pendingText = { page, text: it.text };
    if (it.input) {
      const role = it.input.role || (page === 'video' ? 'first' : page === 'image' ? 'edit' : 'audio');
      ensureRole(page, role);
      addInput(page, { ...it.input, role });
    }
  }
}

// 个人设置压过主机设置（§3.5）：后端算好的 effective
function loadSettings() {
  studioApi.settings().then((s) => { const v = s?.effective || s || {}; if (typeof v.saveDir === 'string') studio.saveDir = v.saveDir; }).catch(() => {});
}

// —— 事件 ——
let started = false;
export function startStudio() {
  if (started) return;
  started = true;
  loadCatalog();
  reconcile();
  loadWall(studio.page, true).finally(warmWalls);
  loadAssets(true);
  loadSettings();
  const onEv = (ev) => {
    if (!ev) return;
    if (ev.type === 'studio.job') upsertJob(ev.job || ev);
    else if (ev.type === 'studio.providers' || ev.type === 'studio.catalog') loadCatalog();
    else if (ev.type === 'studio.settings') { loadSettings(); loadCatalog(); }
    else if (ev.type === 'studio.asset.deleted' && ev.id) dropAsset(ev.id);
    else if (ev.type === 'studio.asset.updated' && ev.id) patchAsset(ev.id, ev.patch);
    else if (ev.type === 'hello') { reconcile(); retryUnread(); }   // 总线重连
  };
  busOn(onEv);
  studioApi.ready().then(() => onFixtureEvent(onEv));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { reconcile(); retryUnread(); } });
}

const mmss = (s) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
/** 进行中任务已经跑了多久（本地 1s 一跳，服务端 elapsed 更大时以它为准） */
export function jobElapsed(j, now = studio.clock) {
  const local = Math.max(0, (now - ts(j.createdAt)) / 1000);
  return mmss(Math.max(local, Number(j.elapsed) || 0));
}
/** 预计总时长「约 1:10」（服务端给了 eta 才有） */
export function jobEta(j, now = studio.clock) {
  if (j.eta == null || !(j.eta > 0)) return '';
  const local = Math.max(0, (now - ts(j.createdAt)) / 1000);
  return t('约 {eta}', { eta: mmss(Math.max(local, Number(j.elapsed) || 0) + Number(j.eta)) });
}
/** 进行中任务的计时文字：「0:42 · 约 1:10」（行内用） */
export function jobTiming(j, now = studio.clock) {
  const eta = jobEta(j, now);
  return eta ? jobElapsed(j, now) + ' · ' + eta : jobElapsed(j, now);
}
export function jobStateText(j) {
  if (j.state === 'queued') return t('排队中');
  if (j.state === 'running') return t('生成中');
  if (j.state === 'done') return t('已完成');
  if (j.state === 'canceled') return j.note ? tr(j.note) : j.abandoned ? t('已放弃') : t('已取消');
  return t('失败');
}
export { splitKey };
