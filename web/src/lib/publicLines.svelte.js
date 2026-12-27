// 公网线路（服务器管理 › 运行与网络）的数据与改动。接口：src/routes/public-lines.mjs；判断都在 publicLinesView.js。
// 改动的规矩同成员页（adminUserChange.js）：不做乐观更新，界面上始终是服务器确认过的值；拿不准就重读，重读也失败标「尚未核实」。
import { api } from './api.js';
import { busOn } from './bus.js';
import { createReadGate, createSlots, errorKind, errorText, invalidResponse, runUserChange, verifiedMarks, withMark, withTimeout } from './adminUserChange.js';
import { askWithClient, cleanLabel, findLine, isRefusal, isState, mixedContent } from './publicLinesView.js';

const PATH = '/api/admin/public-lines';
// 地址不通时服务器要查约 16 秒，可能再加一次当前设备的访问
const CHECK_TIMEOUT = 60_000;
const VISIT_TIMEOUT = 10_000;

export const pl = $state({
  data: null,        // 最近一次读到的整份状态
  at: 0,             // 读成功的时刻；0 = 从没读到过
  err: null,         // 最近一次读失败的原因 { kind, text }；data 与它都在 = 显示的是旧数据
  loading: false,
  unsupported: false,// 服务器版本较旧，没有这个接口
  marks: {},         // { [origin]: { [项]: 'saving' | 'waiting' | 'unverified' } }；正在添加的线路还不在 data 里，也记在这
  checks: {},        // { [origin]: 在这个页面上做的最近一次检查 }；没通过的检查服务器不一定记，只有回包里有
  stage: {},         // { [origin]: 'server' | 'client' } 检查进行到哪一步
  notice: '',        // 服务器要求告诉用户的一句（删除线路后还要做什么）
});

const gate = createReadGate();
/** 返回 true = 屏幕上已是这次调用之后的数据。afterWrite：此前发出的读一律作废，免得旧值盖回来。 */
export async function loadLines({ afterWrite = false } = {}) {
  if (afterWrite) gate.wrote();
  const n = gate.issue();
  pl.loading = true;
  let d = null, err = null;
  try {
    d = await withTimeout(api.get(PATH), 20_000);
    if (!isState(d)) throw invalidResponse();
  } catch (e) { err = e; }
  const verdict = gate.verdict(n);
  if (verdict === 'outdated') return loadLines();
  if (gate.latest(n)) pl.loading = false;
  if (verdict === 'newer') return true;
  if (err) {
    if (gate.latest(n)) {
      pl.unsupported = !pl.at && err.status === 404;
      pl.err = { kind: errorKind(err), text: errorText(err) };
    }
    return false;
  }
  gate.applied(n);
  adopt(d);
  return true;
}
function adopt(d) {
  pl.data = d; pl.at = Date.now(); pl.err = null; pl.unsupported = false;
  pl.marks = verifiedMarks(pl.marks);
}

/** 线路有改动、状态变了服务器会推；断线期间推的收不到，重新连上（hello）也重读一次。返回取消订阅。 */
export const watchLines = () => busOn((ev) => { if (ev?.type === 'public-lines' || ev?.type === 'hello') loadLines(); }, { replay: false });

const setMark = (origin, item, v) => { pl.marks = withMark(pl.marks, origin, item, v); };
function setStage(origin, s) {
  const { [origin]: _old, ...rest } = pl.stage;
  pl.stage = s ? { ...rest, [origin]: s } : rest;
}
const noteCheck = (origin, c) => { if (c) pl.checks = { ...pl.checks, [origin]: c }; };

// 当前设备访问一次检查网址。https 页面打不开 http 地址是浏览器拦的，记下来，免得结论被读成线路不通
async function visitFromHere(url) {
  try { await withTimeout(fetch(url, { cache: 'no-store', credentials: 'omit' }), VISIT_TIMEOUT); return ''; }
  catch { return mixedContent(location.protocol, url) ? 'mixed' : ''; }
}
async function ask(origin, path, body) {
  let blocked = '';
  const checks = path === '/add' || path === '/check' || body.enabled === true;
  const mark = (c) => (c && blocked && c.code === 'client-unreachable' ? { ...c, blocked } : c);
  try {
    const r = await askWithClient({
      body, post: (b) => api.post(PATH + path, b),
      visit: async (url) => { blocked = await visitFromHere(url); },
      onStage: (s) => { if (checks) setStage(origin, s); },
    });
    noteCheck(origin, mark(r?.check));
    return r;
  } catch (e) { noteCheck(origin, mark(e?.body?.check)); throw e; }
  finally { setStage(origin, ''); }
}

/** 只管发请求：明确被拒的带上 rejected。新设置外壳的占位、核实走它自己那一套（settings/write.svelte.js），只借用这一段 */
export async function sendLine(origin, path, body = {}) {
  try {
    const r = await ask(origin, path, { origin, ...body });
    if (!r || typeof r !== 'object' || r.ok !== true || !isState(r.state)) throw invalidResponse();
    return r;
  } catch (e) { throw isRefusal(e) ? Object.assign(e, { rejected: true }) : e; }
}
/** 改动的回包里带着整份状态 */
export function takeReply(r) { adopt(r.state); if (r.notice) pl.notice = r.notice; }

// 一次只改一项：几项都会动到同一份清单与分享地址，回包里的整份状态交错着到会互相盖
const slot = createSlots();
/**
 * 改一项。返回 runUserChange 的结果 { outcome, r?, error? }；前一项还没有结果时返回 undefined。
 *   holds(state)  这项是不是已经成了想要的样子
 */
function change(origin, item, { path, body = {}, holds, timeoutMs, onLate }) {
  return slot('write', () => runUserChange({
    send: () => sendLine(origin, path, body),
    reread: () => loadLines({ afterWrite: true }),
    apply: takeReply,
    holds: () => holds(pl.data),
    mark: (v) => setMark(origin, item, v),
    onLate, ...(timeoutMs ? { timeoutMs } : {}),
  }));
}

export const addLine = (origin, label, onLate) => change(origin, 'add', {
  path: '/add', body: { label: cleanLabel(label) }, timeoutMs: CHECK_TIMEOUT, onLate, holds: (d) => !!findLine(d, origin)?.enabled,
});
export const renameLine = (origin, label, onLate) => change(origin, 'label', {
  path: '/update', body: { label: cleanLabel(label) }, onLate, holds: (d) => findLine(d, origin)?.label === cleanLabel(label),
});
// confirm：正经由这条线路连着，用户已看过后果。没带时服务器回 409 self-cut
export const enableLine = (origin, enabled, onLate, confirm = false) => change(origin, 'enabled', {
  path: '/update', body: { enabled, ...(confirm ? { confirm } : {}) }, timeoutMs: enabled ? CHECK_TIMEOUT : 30_000, onLate, holds: (d) => findLine(d, origin)?.enabled === enabled,
});
export const removeLine = (origin, onLate, confirm = false) => change(origin, 'remove', { path: '/remove', body: confirm ? { confirm } : {}, onLate, holds: (d) => !findLine(d, origin) });
export const shareLine = (origin, onLate) => change(origin, 'share', { path: '/share', onLate, holds: (d) => d?.share.origin === origin });

/** 只检查，不改配置；没登记的地址也可以。返回检查结果，请求本身没成才抛。 */
export async function checkLine(origin) {
  const r = await withTimeout(ask(origin, '/check', { origin }), CHECK_TIMEOUT);
  if (!r?.check) throw invalidResponse();
  if (findLine(pl.data, origin)) loadLines({ afterWrite: true });
  return pl.checks[origin];
}
