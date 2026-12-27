// 每分钟把启用中的线路各探一次，记最近 24 小时的通断（内存环形缓冲，重启后从头积累，since 如实报出来）。
//
// 服务器自己探不通 ≠ 线路断了：不少家用路由器不支持从内网绕公网访问自己。所以「断开」要有证据——
// 入口回了错误（502、指向别处……），或服务器以前够得着、现在够不着。其余一律「未知」；正有真实请求进来的一律「正常」。
const SAMPLES = 24 * 60;
export const BUCKET_MS = 15 * 60_000;
const TRAFFIC_FRESH_MS = 150_000;
// 距上次多久。系统时钟往回调过（开机时偏快、随后校时）时算出来是负数：当作很久以前，否则要等时钟追上才会更新
const sinceMs = (now, at) => (at <= now ? now - at : Infinity);
const TEMP_GRACE_MS = 120_000;   // 刚申请到的临时域名先别探：这时解析不到会被系统 DNS 负缓存很久（见 public-access.mjs）

/**
 * @param {object} o
 * @param {() => { origin: string, selfReach: boolean }[]} o.targets  要探的线路；selfReach = 登记时服务器自己访问成功过
 * @param {(origin: string) => Promise<object>} o.probe               checker.greet(origin, { quiet:true })
 * @param {(origin: string) => void} [o.onReach]                      探通之后（到期重做来源头检查用）
 * @param {() => void} [o.onChange]                                   有线路换了状态
 */
export function createMonitor({ targets, probe, traffic, onReach = () => {}, onChange = () => {}, now = Date.now, everyMs = 60_000 }) {
  const rec = new Map();   // 地址 -> { probe, reached, cert, samples:[{t,s,ms}], state, first }
  let timer = null, kick = null, running = null, since = 0;
  const of = (origin) => {
    let r = rec.get(origin);
    if (!r) rec.set(origin, r = { probe: null, reached: false, cert: null, samples: [], state: '', first: now() });
    return r;
  };

  /** 此刻的状态：{ state:'up'|'down'|'unknown', by:'probe'|'traffic'|'' }。 */
  function judge({ origin, selfReach }) {
    const r = of(origin), p = r.probe;
    if (p && p.ok) return { state: 'up', by: 'probe' };
    if (sinceMs(now(), traffic.lastAt(origin)) < TRAFFIC_FRESH_MS) return { state: 'up', by: 'traffic' };
    // 有长连接挂着但一阵没有新请求：可能只是没人在操作，也可能是还没断干净的旧连接，两边都说不准
    if (!p || traffic.devices(origin)) return { state: 'unknown', by: '' };
    return { state: p.reached || r.reached || selfReach ? 'down' : 'unknown', by: p.reached || r.reached || selfReach ? 'probe' : '' };
  }

  async function probeNow(t) {
    const r = of(t.origin);
    if (r.first > now()) r.first = now();
    if (/\.trycloudflare\.com$/i.test(new URL(t.origin).hostname) && now() - r.first < TEMP_GRACE_MS) return;
    const g = await probe(t.origin);
    if (rec.get(t.origin) !== r) return;   // 探的时候被删了
    // Host 被反向代理改写：验得出后面就是本机，网页经它照常能用，只是设备验不过身份。线路是通的，毛病由检查结果说
    const through = g.ok || g.code === 'host-lost';
    r.probe = { at: now(), ok: through, ms: g.ms, code: g.ok ? 'ok' : g.code, error: through ? '' : g.error, detail: through ? '' : g.detail || '', reached: !!g.reached };
    if (through) { r.reached = true; onReach(t.origin); }
    if (g.cert) r.cert = g.cert;
    const j = judge(t);
    while (r.samples.length && r.samples[r.samples.length - 1].t > now()) r.samples.pop();
    const lastT = r.samples.length ? r.samples[r.samples.length - 1].t : -Infinity;
    if (now() - lastT > everyMs / 2) r.samples.push({ t: now(), s: j.state, ms: through ? g.ms : 0 });   // 手动检查夹在两次之间的不重复计
    if (r.samples.length > SAMPLES) r.samples.splice(0, r.samples.length - SAMPLES);
    if (r.state !== j.state) { r.state = j.state; onChange(); }
  }

  function tick() {
    if (!since || since > now()) since = now();
    // 上一轮还没完（几条都在等超时）就不叠一轮
    return running ||= Promise.all(targets().map((t) => probeNow(t).catch(() => {}))).finally(() => { running = null; });
  }

  /** 近 24 小时按 15 分钟一格：[{ t, up, down, unknown, ms }]；没探过的格子不出现。 */
  function history(origin) {
    const from = now() - SAMPLES * 60_000;
    const out = [];
    for (const x of rec.get(origin)?.samples || []) {
      if (x.t < from || x.t > now()) continue;
      const t = x.t - (x.t % BUCKET_MS);
      let b = out[out.length - 1];
      if (!b || b.t !== t) out.push(b = { t, up: 0, down: 0, unknown: 0, ms: 0, n: 0 });
      b[x.s]++;
      if (x.ms) { b.ms += x.ms; b.n++; }
    }
    return out.map(({ n, ...b }) => ({ ...b, ms: n ? Math.round(b.ms / n) : 0 }));
  }

  return {
    start() {
      if (timer) return;
      timer = setInterval(tick, everyMs); timer.unref?.();
      kick = setTimeout(tick, Math.min(3000, everyMs)); kick.unref?.();
    },
    stop() { clearInterval(timer); clearTimeout(kick); timer = kick = null; },
    tick, probeNow, judge, history,
    probeOf: (origin) => rec.get(origin)?.probe || null,
    certOf: (origin) => rec.get(origin)?.cert || null,
    /** 管理员手动检查也是一次实测，立刻反映到状态上。 */
    noteCheck(origin, r) { const x = of(origin); if (r.cert) x.cert = r.cert; if (r.ok && r.by === 'server') x.reached = true; },
    forget: (origin) => rec.delete(origin),
    get since() { return since; },
  };
}
