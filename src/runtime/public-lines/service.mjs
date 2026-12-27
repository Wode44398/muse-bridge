// 公网线路的业务：登记、停用、检查、状态。接口契约见 routes/public-lines.mjs。
import { PORT, NO_AUTH, PUBLIC_ORIGIN, lineConfig, shareOrigin } from '../../config/index.mjs';
import { MAX_ALT_LINES, activeAltOrigins, cleanLabel, cleanLineOrigin, isPlainOrigin } from '../../config/line-config.mjs';
import { normalizeOrigin } from '../public-access.mjs';
import { isPrivateHostName } from '../public-net.mjs';
import { classifyOrigin, serverAddress } from '../server-address.mjs';
import { publishAddressBook } from '../address-events.mjs';
import { busPublish } from '../bus.mjs';
import { fleetManaged } from '../../config/fleet.mjs';
import { createChecker } from './check.mjs';
import { createMonitor, BUCKET_MS } from './monitor.mjs';
import { createTraffic } from './traffic.mjs';
import { editLines } from './store.mjs';
import { IN_USE_TEXT, WARN_TEXT, checkText, warning, needsFix, proxyFix } from './texts.mjs';

const RECHECK_OK_MS = 6 * 3_600_000;
const RECHECK_BAD_MS = 10 * 60_000;
// 这两种只说明服务器自己够不着，说明不了反向代理配得对不对
const INCONCLUSIVE = new Set(['unreachable', 'certificate']);
// 说明反向代理配得对不对的结论，重启后还用得上，存进配置；其余（502、指向别处）是一时的状态
const LASTING = new Set(['ok', 'host-lost', 'local-direct']);
const SELF_CUT = '当前正通过此线路连接。停用或删除后，设备将改用其他线路；入口不会随之关闭，反向代理关闭后，通过此地址打开的页面将断开。';
const STILL_OPEN = '此线路的反向代理未通过检查或尚未检查，停用或删除线路后仍可从外部访问。请停用该反向代理或修正其配置。';

const fail = (status, code, error, extra = {}) => ({ status, code, error, ...extra });
const ENV_LINES = '备用线路由环境变量 BRIDGE_PUBLIC_ALT_ORIGINS 指定。如需更改，请修改该变量并重启服务器。';
const ENV_SHARE = '分享链接的地址由环境变量 BRIDGE_SHARE_ORIGIN 指定。如需更改，请修改该变量并重启服务器。';

// 平台托管的实例：地址由平台分配，入口也在平台那边。整块只读，不检查也不探测——从容器里访问自己的公网地址要绕出去再经平台进来，
// 每分钟一次还会被平台当成「有人在用」，实例就睡不着了。
const FLEET_LINES = '公网地址由平台管理，无法在实例中更改或检查。';
const FLEET_SHARE = '分享链接使用平台分配的公网地址。';

/** @param {object} [o]  全部只给测试注入：net（回访用的 lookup / ca / timeoutMs）、now、noAuth、port、publish、publishAdmin */
export function createPublicLines(o = {}) {
  const now = o.now || Date.now;
  const port = o.port || PORT;
  const noAuth = o.noAuth ?? NO_AUTH;
  const fleet = o.fleet ?? fleetManaged();
  const publish = o.publish || publishAddressBook;
  const publishAdmin = o.publishAdmin || ((ev) => busPublish('admin', ev));
  const checks = new Map();      // 地址 -> 最近一次检查的完整结论（内存）
  const inflight = new Map();    // 地址 -> 正在做的后台检查

  const isPrivate = (origin) => isPrivateHostName(new URL(origin).hostname);
  const primary = () => cleanLineOrigin(PUBLIC_ORIGIN);
  const altLines = () => { const p = primary(); return lineConfig().lines.filter((l) => l.origin !== p); };
  const find = (origin) => altLines().find((l) => l.origin === origin);
  const targetOf = (origin, line) => ({ origin, selfReach: !!(line?.check?.by === 'server' || (checks.get(origin)?.ok && checks.get(origin).by === 'server')) });
  const targets = () => [...(primary() ? [targetOf(primary())] : []), ...altLines().filter((l) => l.enabled).map((l) => targetOf(l.origin, l))];

  const traffic = createTraffic({ now, origins: () => [primary(), ...altLines().map((l) => l.origin)].filter(Boolean) });
  const checker = createChecker({ identity: serverAddress, port, net: o.net, now });
  const monitor = createMonitor({
    targets, traffic, now, probe: (origin) => checker.greet(origin, { quiet: true }),
    onReach: (origin) => { if (!isPrivate(origin)) ensureCheck(origin).catch(() => {}); },
    onChange: () => publishAdmin({ type: 'public-lines' }),
  });

  // ── 检查 ──
  function remember(origin, r) {
    const { clientCheck, ...kept } = r;
    checks.set(origin, kept);
    monitor.noteCheck(origin, r);
  }
  /** 到期就重做一次来源头检查（反向代理的配置之后可能被改坏）；没到期回上次的。 */
  function ensureCheck(origin) {
    const c = checks.get(origin);
    const age = c ? now() - c.at : -1;   // 系统时钟往回调过会是负数：重查
    if (age >= 0 && age < (c.ok ? RECHECK_OK_MS : RECHECK_BAD_MS)) return Promise.resolve(c);
    if (!inflight.has(origin)) {
      inflight.set(origin, checker.run(origin, { background: true }).then((r) => {
        if (!(INCONCLUSIVE.has(r.code) && c?.ok)) {
          remember(origin, r);
          // 存过结论的，变好变坏都更新：否则重启后显示的还是以前那次通过。没存过的（手写进配置的）不为此改写配置文件
          const old = find(origin)?.check;
          if (old && !lineConfig().env.lines && LASTING.has(r.code) && (old.code || 'ok') !== r.code) saveCheck(origin, r);
          else if (!c || sigOf(c) !== sigOf(r)) publishAdmin({ type: 'public-lines' });
        }
        return checks.get(origin) || r;
      }).finally(() => inflight.delete(origin)));
    }
    return inflight.get(origin);
  }
  /** 公网访问「自有域名」模式用：地址配得不对时给一句警告，没问题或判断不了回 ''。 */
  async function sourceWarning(url) {
    const origin = cleanLineOrigin(url);
    if (!origin || noAuth || fleet || isPrivate(origin)) return '';   // 填的是内网地址：没有反向代理可查
    const c = await ensureCheck(origin);
    return c.ok ? (c.warnings[0]?.text || '') : INCONCLUSIVE.has(c.code) ? '' : IN_USE_TEXT[c.code] || c.text;
  }
  async function runCheck(origin, checkId) {
    const r = await checker.run(origin, { checkId });
    if (!r) return { bad: fail(429, 'busy', '检查过于频繁，请稍后重试。') };
    return r.ok ? { r } : { r, bad: fail(422, r.code, r.text, { check: r }) };
  }
  const sigOf = (r) => [r.code, ...r.warnings.map((w) => w.code)].join();
  const savedCheck = (r) => ({ at: r.at, by: r.by, warn: r.warnings.map((w) => w.code).filter((c) => c !== 'cert-expiring'), ...(r.ok ? {} : { code: r.code }) });
  const saveCheck = (origin, r) => commit((cfg) => { const l = cfg.lines.find((x) => x.origin === origin); if (l) l.check = savedCheck(r); });
  // 重启后内存里的结论没了，用存下来的那次
  function checkView(origin, line) {
    const c = checks.get(origin);
    if (c) return c;
    const s = line?.check;
    if (!s) return null;
    const code = LASTING.has(s.code) ? s.code : 'ok', warn = s.warn.filter((w) => WARN_TEXT[w]);
    return { at: s.at, by: s.by, ok: code === 'ok', code, text: checkText(code), warnings: warn.map((w) => warning(w)), cert: null, ...(needsFix([code, ...warn]) ? { fix: proxyFix(origin, port) } : {}) };
  }

  // ── 状态 ──
  function lineView(origin, line, ctx) {
    const isPrimary = !line;
    const enabled = isPrimary || line.enabled;
    const j = enabled ? monitor.judge(targetOf(origin, line)) : { state: 'off', by: '' };
    const p = monitor.probeOf(origin);
    return {
      origin, host: new URL(origin).host,
      label: isPrimary ? lineConfig().primaryLabel : line.label,
      primary: isPrimary, enabled, issued: isPrimary || ctx.issued.includes(origin), kind: classifyOrigin(origin),
      share: ctx.share === origin, current: ctx.current === origin,
      addedAt: isPrimary ? 0 : line.addedAt,
      state: j.state, stateBy: j.by,
      probe: p ? { at: p.at, ok: p.ok, ms: p.ms, code: p.code, error: p.error, detail: p.detail } : null,
      lastTrafficAt: traffic.lastAt(origin),
      devices: traffic.devices(origin),
      check: checkView(origin, line),
      cert: certView(origin),
      history: enabled ? monitor.history(origin) : [],
    };
  }
  function certView(origin) {
    const c = monitor.certOf(origin) || checks.get(origin)?.cert;
    return c ? { validTo: c.validTo, daysLeft: Math.floor((c.validTo - now()) / 86_400_000) } : null;
  }
  /** GET 的整份状态。req = 这次请求（标出「当前正在用的线路」）。 */
  function state(req = null) {
    const cfg = lineConfig();
    // 带路径的分享地址会原样拼进链接，不等于那条线路本身；解析不了的也要让人看见写的是什么
    const p = primary(), clean = cleanLineOrigin(shareOrigin());
    const share = !cfg.share || isPlainOrigin(cfg.share) ? clean : '';
    const ctx = { share, current: traffic.originOf(req), issued: activeAltOrigins(cfg, p) };
    const alts = altLines();
    const shareMode = !cfg.share || (share && share === p) ? 'primary' : alts.some((l) => l.origin === share) ? 'line' : 'custom';
    return {
      available: !noAuth,
      max: MAX_ALT_LINES,
      canAdd: !noAuth && !fleet && !cfg.env.lines && alts.length < MAX_ALT_LINES,
      managed: fleet ? { by: 'fleet', lines: { env: 'BRIDGE_FLEET_MANAGED', text: FLEET_LINES }, share: { env: 'BRIDGE_PUBLIC_ORIGIN', text: FLEET_SHARE } } : { lines: cfg.env.lines ? { env: 'BRIDGE_PUBLIC_ALT_ORIGINS', text: ENV_LINES } : null, share: cfg.env.share ? { env: 'BRIDGE_SHARE_ORIGIN', text: ENV_SHARE } : null },
      primary: p ? lineView(p, null, ctx) : null,
      lines: alts.map((l) => lineView(l.origin, l, ctx)),
      share: { origin: share, mode: shareMode, ...(shareMode === 'custom' ? { value: cfg.share, valid: !!clean } : {}) },
      current: ctx.current,
      monitor: { since: monitor.since, everyMs: 60_000, bucketMs: BUCKET_MS, now: now() },
    };
  }

  // ── 改动 ──
  const canon = (v) => { const n = normalizeOrigin(v); return n ? cleanLineOrigin(n) : ''; };
  const fleetGuard = () => (fleet ? fail(409, 'fleet-managed', FLEET_LINES) : null);
  const guard = () => (fleet ? fleetGuard() : noAuth ? fail(409, 'unavailable', '当前为无访问令牌的本机调试实例，无法管理公网线路。')
    : lineConfig().env.lines ? fail(409, 'env-managed', ENV_LINES) : null);
  const NOT_FOUND = () => fail(404, 'not-found', '未找到该线路。');
  const TOO_MANY = () => fail(400, 'limit', `备用线路最多 ${MAX_ALT_LINES} 条。`);

  // 写配置并通知：在线设备收到新的线路清单，管理员页面重新取状态
  function commit(change) {
    const before = JSON.stringify([primary(), altLines().filter((l) => l.enabled).map((l) => l.origin)]);
    const r = editLines(change);
    if (r.error) return r;
    if (JSON.stringify([primary(), altLines().filter((l) => l.enabled).map((l) => l.origin)]) !== before) publish();
    publishAdmin({ type: 'public-lines' });
    return r;
  }

  // 检查完马上实测一次，回包里的状态就是新的。服务器自己够不着的不等它超时
  async function measure(origin, r) {
    const line = find(origin);
    if (line && !line.enabled) return;
    const p = monitor.probeNow(targetOf(origin, line)).catch(() => {});
    if (r.ok && r.by === 'server') await p;
  }

  async function add({ origin: input, label = '', checkId = '' } = {}) {
    const no = guard(); if (no) return no;
    const origin = canon(input);
    if (!origin) return fail(400, 'invalid', '公网地址无效，格式应为 https://bridge.example.com');
    if (isPrivate(origin)) return fail(400, 'private', '此地址为内网或本机地址，无法作为公网线路。');
    // 检查要好几秒，前后各看一遍：期间可能已经加了别的
    const clash = () => (origin === primary() ? fail(409, 'is-primary', '此地址已是主地址。')
      : find(origin) ? fail(409, 'exists', '此线路已存在。') : altLines().length >= MAX_ALT_LINES ? TOO_MANY() : null);
    let bad = clash(); if (bad) return bad;
    const { r, bad: failed } = await runCheck(origin, String(checkId || ''));
    if (failed) return failed;
    bad = clash(); if (bad) return bad;
    const w = commit((cfg) => {
      const old = cfg.lines.find((l) => l.origin === origin);   // 与主地址相同、因此没列出来的旧条目
      const next = { origin, enabled: true, label: cleanLabel(label), addedAt: now(), check: savedCheck(r) };
      if (old) Object.assign(old, next); else cfg.lines.push(next);
    });
    if (w.error) return w;
    remember(origin, r);
    await measure(origin, r);
    return { ok: true, check: r };
  }

  /** label 改备注名（主地址也可以）；enabled 停用 / 启用（启用要重新检查）。 */
  async function update({ origin: input, label, enabled, checkId = '' } = {}) {
    const origin = canon(input);
    if (noAuth || fleet) return guard();
    if (origin && origin === primary()) {
      if (enabled !== undefined) return fail(400, 'is-primary', '主地址无法在此停用，请在「公网访问」中更改。');
      return commit((cfg) => { if (label !== undefined) cfg.primaryLabel = cleanLabel(label); });
    }
    const no = guard(); if (no) return no;
    const line = find(origin);
    if (!line) return NOT_FOUND();
    let r = null;
    const turnOn = enabled === true && !line.enabled, turnOff = enabled === false && line.enabled;
    if (turnOn) {
      const c = await runCheck(origin, String(checkId || ''));
      if (c.bad) return c.bad;
      r = c.r;
    }
    const w = commit((cfg) => {
      const l = cfg.lines.find((x) => x.origin === origin);
      if (!l) return NOT_FOUND();
      if (label !== undefined) l.label = cleanLabel(label);
      if (turnOn) { l.enabled = true; l.check = savedCheck(r); }
      if (turnOff) { l.enabled = false; dropShare(cfg, origin); }
      return null;
    });
    if (w.error) return w;
    if (r) { remember(origin, r); await measure(origin, r); }
    return { ok: true, ...(r ? { check: r } : {}), ...(turnOff && !checkView(origin, line)?.ok ? { notice: STILL_OPEN } : {}) };
  }

  // 停用或删除的正是分享链接用的那条：分享改回跟主地址，免得新发出去的链接指向一条不再维护的线路
  function dropShare(cfg, origin) { if (!cfg.env.share && cleanLineOrigin(cfg.share) === origin) cfg.share = ''; }

  function remove({ origin: input } = {}) {
    const no = guard(); if (no) return no;
    const origin = canon(input);
    if (origin && origin === primary()) return fail(400, 'is-primary', '主地址无法在此删除，请在「公网访问」中更改。');
    const line = find(origin);
    if (!line) return NOT_FOUND();
    const w = commit((cfg) => { cfg.lines = cfg.lines.filter((l) => l.origin !== origin); dropShare(cfg, origin); });
    if (w.error) return w;
    // 服务器不按线路清单拦请求，入口还开着。没有通过记录的一律提醒，免得以为删掉就安全了
    const exposed = !checkView(origin, line)?.ok;
    checks.delete(origin); monitor.forget(origin); traffic.forget(origin);
    return { ok: true, ...(exposed ? { notice: STILL_OPEN } : {}) };
  }

  /** origin 为空或主地址 = 跟主地址。 */
  function setShare({ origin: input = '' } = {}) {
    if (noAuth || fleet) return guard();
    if (lineConfig().env.share) return fail(409, 'env-managed', ENV_SHARE);
    const origin = String(input || '').trim() ? canon(input) : '';
    const follow = !origin && !String(input || '').trim() || (origin && origin === primary());
    if (!follow && !find(origin)) return NOT_FOUND();
    if (!follow && !find(origin).enabled) return fail(400, 'disabled', '此线路已停用，无法用于分享链接。');
    return commit((cfg) => { cfg.share = follow ? '' : origin; });
  }

  /** 只检查、不改配置；没登记的地址也能先查一遍。不通过也是正常结果（ok:true、check.ok:false）。 */
  async function check({ origin: input, checkId = '' } = {}) {
    if (noAuth || fleet) return guard();
    const origin = canon(input);
    if (!origin) return fail(400, 'invalid', '公网地址无效，格式应为 https://bridge.example.com');
    const known = origin === primary() || !!find(origin);
    if (!known && isPrivate(origin)) return fail(400, 'private', '此地址为内网或本机地址，无法作为公网线路。');
    const { r, bad } = await runCheck(origin, String(checkId || ''));
    if (!r) return bad;
    if (known) {
      if (!(INCONCLUSIVE.has(r.code) && checks.get(origin)?.ok) && r.code !== 'expired' && r.code !== 'client-unreachable') remember(origin, r);
      if (LASTING.has(r.code) && find(origin) && !lineConfig().env.lines) saveCheck(origin, r);
      await measure(origin, r);
    }
    return { ok: true, check: r };
  }

  /** 停用 / 删除的正是这次请求在用的线路 → 一句说明（路由回 409，带 confirm 再来就放行），不是回 ''。 */
  function selfCutReason(input, req) {
    const origin = canon(input), host = String(req?.headers?.host || '');
    if (!origin || !find(origin)) return '';
    const via = traffic.originOf(req);
    const nameOf = (h) => { try { return new URL('http://' + h).hostname.toLowerCase().replace(/\.$/, ''); } catch { return ''; } };
    // 反代丢了端口、或分不出 http 与 https 时对不上完整地址，退一步只比主机名
    const mine = via ? via === origin : !!host && nameOf(host) === new URL(origin).hostname;
    return mine ? SELF_CUT : '';
  }

  return {
    state, add, update, remove, setShare, check, selfCutReason, sourceWarning, canon,
    note: traffic.note, arrive: checker.arrive,
    start: () => { if (!noAuth && !fleet) monitor.start(); }, stop: monitor.stop, tick: monitor.tick,
  };
}
