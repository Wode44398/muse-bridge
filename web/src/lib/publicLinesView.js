// 公网线路页的判断（无界面、无网络，单测见 publicLinesView.test.js）。接口字段见 src/routes/public-lines.mjs。

/** 用户填的地址 → 线路的 origin；和服务器同一套规则：可省略 https://，路径丢掉，主机名末尾的点去掉。无效回 ''。 */
export function parseLineInput(input) {
  let s = String(input || '').trim();
  if (!s) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s;
  try {
    const u = new URL(s);
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !u.hostname) return '';
    if (u.hostname.endsWith('.')) u.hostname = u.hostname.slice(0, -1);
    return u.origin;
  } catch { return ''; }
}

export const LABEL_MAX = 40;
/** 备注名存进去是什么样（与服务器的 cleanLabel 一致），核实「改名生效没有」要拿它比。 */
export const cleanLabel = (v) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, LABEL_MAX);

/** 主地址 + 备用线路，按显示顺序。 */
export const allLines = (state) => (state ? [state.primary, ...state.lines].filter(Boolean) : []);
export const findLine = (state, origin) => allLines(state).find((l) => l.origin === origin) || null;

/** 回包像不像一份状态：代理页、登录页也是 200。 */
export const isState = (d) => !!d && typeof d === 'object' && Array.isArray(d.lines) && !!d.share && !!d.monitor && !!d.managed;

/** 服务器自己实测到的耗时才显示；靠设备流量判断为正常、或最近一次没探通时没有数可报。 */
export const lineMs = (line) => (line?.state === 'up' && line.probe?.ok ? line.probe.ms : null);

/** 服务器明确答了「没改」：4xx，或它自己说读写配置失败（契约：失败时配置未改）。别的 5xx 可能是网关替它答的，不算。 */
export function isRefusal(e) {
  return (e?.status >= 400 && e.status < 500) || ['config-read', 'config-write'].includes(e?.body?.code);
}

// —— 检查结果逐项显示 ——
// 服务器按这个顺序查，在哪一项停下由 code 决定：之前的都通过了，之后的没查到，不能算通过。
const FAIL_AT = {
  unreachable: 'reach', 'client-unreachable': 'reach', certificate: 'secure',
  redirect: 'identity', upstream: 'identity', 'bad-status': 'identity', 'not-bridge': 'identity', 'other-server': 'identity',
  'host-lost': 'host', 'local-direct': 'source',
};
const WARN_AT = { http: 'secure', 'cert-expiring': 'secure', 'no-client-ip': 'source', 'spoofable-ip': 'source', 'no-proto': 'proto' };

/**
 * @returns {{ id: 'reach'|'secure'|'identity'|'host'|'source'|'proto', state: 'ok'|'warn'|'bad'|'none', text: string }[]}
 *   none = 没查到这一项。code 不认得（含 expired）时回 []，由界面只显示那一句结论。
 */
export function checkSteps(check, origin) {
  if (!check || (check.code !== 'ok' && !FAIL_AT[check.code])) return [];
  const https = String(origin || '').startsWith('https:');
  const ids = ['reach', 'secure', 'identity', 'host', 'source', ...(https ? ['proto'] : [])];
  const stop = check.code === 'ok' ? ids.length : ids.indexOf(FAIL_AT[check.code]);
  const steps = ids.map((id, i) => ({ id, state: i < stop ? 'ok' : i === stop ? 'bad' : 'none', text: i === stop ? check.text : '' }));
  const at = (id) => steps.find((s) => s.id === id);
  // http 没有加密是地址本身决定的，不用等查到那一步
  if (!https && at('secure').state !== 'bad') at('secure').state = 'warn';
  for (const w of check.warnings || []) {
    const s = at(WARN_AT[w.code]);
    if (!s || s.state === 'bad') continue;
    s.state = 'warn';
    s.text = w.text;
  }
  // 服务器先发现证书有问题、再请当前设备访问也没成：两样都要说，光说「无法访问」找不到原因
  if (check.code === 'client-unreachable' && check.prior?.code === 'certificate') Object.assign(at('secure'), { state: 'bad', text: check.prior.text });
  return steps;
}

/** 客户端代查之后的结论。没成的话带上服务器那次为什么不行。 */
export const mergeCheck = (first, second) => (second?.code === 'client-unreachable' && first ? { ...second, prior: { code: first.code, text: first.text } } : second);

/**
 * 发一次会触发检查的请求。服务器自己够不着时，改由当前设备打开它给的网址，再带着票据问一次——两次用同样的参数。
 *   post(body)   发请求；失败时抛出的错误带 body.check
 *   visit(url)   当前设备访问一次；到没到以服务器看见的为准，成败都要接着问
 *   onStage(s)   'server' 服务器在查 | 'client' 改由当前设备查
 */
export async function askWithClient({ body, post, visit, onStage = () => {} }) {
  onStage('server');
  let first = null, res = null, err = null;
  try { res = await post(body); first = res?.check; } catch (e) { err = e; first = e?.body?.check; }
  const cc = first?.clientCheck;
  if (!cc?.id) { if (err) throw err; return res; }
  onStage('client');
  await visit(cc.url);
  try {
    const r = await post({ ...body, checkId: cc.id });
    if (r?.check) r.check = mergeCheck(first, r.check);
    return r;
  } catch (e) {
    if (e?.body?.check) e.body.check = mergeCheck(first, e.body.check);
    throw e;
  }
}

/** 同一条线路的两份检查结果取新的那份（一份随状态下发，一份是刚刚在这个页面上做的）。 */
export const newerCheck = (a, b) => (!a ? b || null : !b ? a : b.at >= a.at ? b : a);
/**
 * 这条线路的配置要不要处理（列表行上的标记）。停用的也算：入口还开着。
 * 只是访问不到的不算，那由通断状态说；http 明文是添加时就知道的，点开能看到，不长期标着。
 */
export function needsAttention(line, check = line?.check) {
  if (!check) return false;
  if (check.ok) return (check.warnings || []).some((w) => w.code !== 'http');
  return ['local-direct', 'host-lost', 'certificate'].includes(check.code);
}
export const checkClean = (c) => !!c?.ok && !c.warnings?.length;

/** https 页面打不开 http 地址，是浏览器拦的，和线路通不通无关。 */
export function mixedContent(pageProtocol, url) {
  return pageProtocol === 'https:' && /^http:\/\//i.test(String(url || ''));
}

// —— 近 24 小时 ——
const CELLS = 96;
const kindOf = (b) => (!b ? '' : b.down ? (b.up || b.unknown ? 'mixed' : 'down') : b.up ? 'up' : b.unknown ? 'unknown' : '');

/**
 * 通断条：相邻同类的格子并成一段。没有记录的地方不出段（服务器没在运行，或还没开始记录），不能当成断开。
 * 时间轴用服务器的时刻。
 * @returns {{ from: number, to: number, segments: { kind: 'up'|'down'|'mixed'|'unknown', from: number, to: number, left: number, width: number }[], up: number|null, partial: number }}
 *   left / width 是百分比；up = 正常的比例（只数确定的，不含未知），null = 没有可数的；partial = 记录从这一刻才开始，0 = 整段都在记录
 */
export function historyBar(history, monitor) {
  const step = monitor?.bucketMs || 900_000;
  const last = Math.floor((monitor?.now || 0) / step) * step;
  const from = last - (CELLS - 1) * step, to = last + step;
  const by = new Map((history || []).map((b) => [b.t, b]));
  const segments = [];
  let ups = 0, downs = 0;
  for (let i = 0; i < CELLS; i++) {
    const t = from + i * step, b = by.get(t), kind = kindOf(b);
    if (!kind) continue;
    ups += b.up; downs += b.down;
    const prev = segments[segments.length - 1];
    if (prev && prev.kind === kind && prev.to === t) prev.to = t + step;
    else segments.push({ kind, from: t, to: t + step });
  }
  for (const s of segments) { s.left = ((s.from - from) / (to - from)) * 100; s.width = ((s.to - s.from) / (to - from)) * 100; }
  const since = monitor?.since || 0;
  return { from, to, segments, up: ups + downs ? ups / (ups + downs) : null, partial: since > from ? since : 0 };
}

/** 比例写成百分数。只舍不入：断过就不能显示成 100%。 */
export const fmtUpRatio = (r) => (Math.floor(r * 1000) / 10).toFixed(1).replace(/\.0$/, '') + '%';
