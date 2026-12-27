// 手机性能监控的汇总（纯函数）：一行行记录 → 哪种画面耗电、哪个动画 / 线程 / 脚本有嫌疑、哪几次卡得最重。
// 记录的字段见安卓 PerfWatch.java 的 close()（k='s'）与网页 web/src/lib/perf/collect.js 的 take()（k='w'）。
//
// 口径：
//   · 电流是整机的，电量计十几秒才更新一次。所以算耗电只用「没充电、亮着屏、在这个画面已经停了 15 秒以上」的段；
//   · 「嫌疑」只在同一种画面、同一块屏幕里比：有它的段和没它的段差多少。画面不同、屏幕不同的不互相比；
//   · 网页渲染进程的 CPU 系统几分钟才报一次，按两次之间的整段算，归给占了那段大半时间的画面。

const STEADY_MS = 15_000, MIN_SIDE = 6;
const r1 = (x) => Math.round(x * 10) / 10, r0 = Math.round;
const pct = (a, b) => (b > 0 ? r1(a * 100 / b) : 0);

/** 一行行文本 → 段。没写完的、写坏的行跳过，数出来 */
export function parse(texts) {
  const rows = [], boots = new Map();
  let bad = 0, boot = null, byN = new Map();
  for (const text of texts) for (const l of String(text).split('\n')) {
    if (!l) continue;
    let o;
    try { o = JSON.parse(l); } catch { bad++; continue; }
    if (o?.k === 'b') {
      if (boot?.b !== o.b) byN = new Map();
      boot = o; boots.set(o.b, o);
    } else if (o?.k === 's' && Number.isFinite(o.t) && o.ms > 0) {
      const row = { ...o, boot: boot?.b || '', app: boot?.app || 0 };
      byN.set(o.n, row); rows.push(row);
    } else if (o?.k === 'w' && o.d && typeof o.d === 'object') {
      const row = byN.get(o.n);
      if (row && !row.web) row.web = o.d;
    } else bad++;
  }
  return { rows, boots: [...boots.values()], bad };
}

/** 加权累计 */
const mean = () => { let s = 0, w = 0; return { add(x, k = 1) { if (Number.isFinite(x) && k > 0) { s += x * k; w += k; } }, get v() { return w ? s / w : null; }, get w() { return w; } }; };
const counter = () => { const m = new Map(); return { add: (k, n) => m.set(k, (m.get(k) || 0) + n), top: (k) => [...m].sort((a, b) => b[1] - a[1]).slice(0, k), m }; };

/** 整机放电电流（mA）；不能用来算耗电的段回 null */
function drain(row, unit) {
  const b = row.bat;
  if (!row.fg || !row.on || !b || b.plug || !b.n || !(row.age >= STEADY_MS + row.ms)) return null;
  return Math.abs(b.ua) * unit;
}
/** 标准单位是微安，个别厂商给的是毫安。只看亮着屏的：整机怎么也不会低于 10 毫安，而息屏时真有几毫安的 */
function currentUnit(rows) {
  const v = rows.filter((r) => r.fg && r.on && r.bat?.n && !r.bat.plug).map((r) => Math.abs(r.bat.ua)).sort((a, b) => a - b);
  return v.length && v[v.length >> 1] < 10_000 ? 1 : 0.001;
}

/** 渲染进程的 CPU：整个应用的累计减去本进程的，两次更新之间算一段 */
function rendererSpans(rows) {
  const out = [];
  let from = null, last = null, seg = [];
  for (const r of rows) {
    if (last && last.boot !== r.boot) { from = null; seg = []; }
    last = r;
    if (r.bat?.plug) { from = null; seg = []; continue; }   // 充电时系统不累计
    seg.push(r);
    if (r.uid == null || r.own == null) continue;
    if (!from) { from = r; seg = []; continue; }
    if (r.uid === from.uid) continue;
    const ms = seg.reduce((a, x) => a + x.ms, 0), cpu = (r.uid - from.uid) - (r.own - from.own);
    if (r.uid > from.uid && cpu >= 0 && ms > 0) {
      const by = counter();
      for (const x of seg) by.add(x.fg ? x.sc : '（后台）', x.ms);
      const [scene, t] = by.top(1)[0];
      out.push({ ms, cpu, scene: t >= ms * 0.7 ? scene : null });
    }
    from = r; seg = [];
  }
  return out;
}

/** 这一段能不能断定「没有它」：动画那半边没采到、没列全，或帧回调抽到的太少，都不能 */
function absent(row, name) {
  if (name.startsWith('动画 ')) return !!row.web?.anim && !row.web.anim.cut;
  if (name.startsWith('帧回调 ')) { const f = row.web?.raf; return !!f && (f.n < row.ms / 1000 * 5 || f.picked >= 5); }
  if (name === '视频播放') return !!row.web?.anim;
  return true;
}

/** 这一段里有哪些「可疑的东西」 */
function features(row) {
  const f = new Map();
  for (const [key, , costly] of row.web?.anim?.on || []) f.set('动画 ' + key, costly || '');
  if (row.web?.anim?.video) f.set('视频播放', '');
  const raf = row.web?.raf;
  if (raf?.picked) for (const [who, n] of raf.by || []) if (raf.n * n / raf.picked >= row.ms / 1000 * 5) f.set('帧回调 ' + who, '');   // 平均每秒 5 次以上
  if (row.wall) f.set('原生壁纸在画', '');
  for (const s of row.svc || []) f.set('服务 ' + s, '');
  return f;
}

/** 亮度分档，每档相差四成：各家的满格从 255 到几千不等，按比例分才都合用 */
const band = (br) => (br >= 0 ? Math.round(Math.log2(br + 8) * 2) : '');

/** 同一种画面里，有它和没它差多少。屏幕、亮度档、App 版本也要相同：亮度直接改变电流，换了版本代码位置的名字就全变了 */
function suspects(rows, unit, limit) {
  const strata = new Map();
  for (const r of rows) {
    if (!r.fg || !r.on || !r.web) continue;
    const k = `${r.sc}|${r.px || ''}|${r.app}|${band(r.br)}`;
    if (!strata.has(k)) strata.set(k, []);
    strata.get(k).push({ r, f: features(r), ma: drain(r, unit), fps: r.idle?.ms ? r.idle.n * 1000 / r.idle.ms : null, cpu: r.cpu?.ms != null ? r.cpu.ms * 100 / r.ms : null, ms: r.ms });
  }
  const acc = new Map();
  for (const [stratum, list] of strata) {
    if (list.length < MIN_SIDE * 2) continue;
    const names = new Map();
    for (const x of list) for (const [n, c] of x.f) names.set(n, c);
    for (const [name, costly] of names) {
      const on = list.filter((x) => x.f.has(name)), off = list.filter((x) => !x.f.has(name) && absent(x.r, name));
      if (!acc.has(name)) acc.set(name, { name, costly, ms: 0, ma: mean(), fps: mean(), cpu: mean(), scenes: counter(), on: 0, off: 0, all: 0 });
      const a = acc.get(name);
      a.ms += on.reduce((s, x) => s + x.ms, 0);
      a.scenes.add(stratum.split('|')[0], on.length);
      a.on += on.length; a.off += off.length; a.all += list.length;
      for (const k of ['ma', 'fps', 'cpu']) {
        const p = on.map((x) => x[k]).filter((v) => v != null), q = off.map((x) => x[k]).filter((v) => v != null);
        if (p.length < MIN_SIDE || q.length < MIN_SIDE) continue;
        const avg = (l) => l.reduce((s, v) => s + v, 0) / l.length;
        a[k].add(avg(p) - avg(q), Math.min(p.length, q.length));
      }
    }
  }
  // 「一直都在」要真的几乎每段都见到它；剩下比不了的是样本不够，不能混为一谈
  const always = (a) => a.on >= MIN_SIDE && a.off * 10 <= a.on && a.on * 2 >= a.all;
  const all = [...acc.values()].map((a) => ({
    name: a.name, minutes: r1(a.ms / 60_000), scenes: a.scenes.top(3).map(([s]) => s),
    ...(a.costly ? { mainThreadProps: a.costly } : {}),
    extraMa: a.ma.v == null ? null : r0(a.ma.v), extraFps: a.fps.v == null ? null : r1(a.fps.v), extraCpuPct: a.cpu.v == null ? null : r1(a.cpu.v),
    pairs: a.ma.w || a.fps.w || 0,
    ...(always(a) ? { note: '它一直都在，没有「没它」的时段可比' } : {}),
  }));
  const score = (x) => (x.extraMa ?? 0) * x.minutes + (x.extraFps ?? 0) * x.minutes * 0.5;
  return { compared: all.filter((x) => x.pairs && score(x) > 0).sort((a, b) => score(b) - score(a)).slice(0, limit), always: all.filter((x) => x.note && !x.pairs).sort((a, b) => b.minutes - a.minutes).slice(0, limit), few: all.filter((x) => !x.note && !x.pairs).length };
}

function sceneRows(rows, unit, spans, limit) {
  const multi = new Set(rows.filter((r) => r.px).map((r) => r.px)).size > 1;
  const by = new Map();
  for (const r of rows) {
    if (!r.fg || !r.on) continue;
    const k = r.sc + (multi && r.px ? ` @${r.px}` : '');
    if (!by.has(k)) by.set(k, { sc: r.sc, rows: [] });
    by.get(k).rows.push(r);
  }
  const total = [...by.values()].reduce((a, x) => a + x.rows.reduce((s, r) => s + r.ms, 0), 0);
  return [...by].map(([scene, { sc, rows: l }]) => {
    const ms = l.reduce((a, r) => a + r.ms, 0), ma = mean(), br = mean(), busy = mean(), mhz = mean(), temp = mean();
    const th = counter(), an = counter(), raf = counter();
    const idle = { ms: 0, n: 0 }, touch = { ms: 0, n: 0, late: 0, big: 0, max: 0 };
    let cpu = 0, wall = 0, net = 0, long = 0, longMs = 0, unplugged = 0, hot = 0, webMs = 0;
    for (const r of l) {
      const d = drain(r, unit);
      if (d != null) ma.add(d, r.ms);
      if (!r.bat?.plug) unplugged += r.ms;
      if (r.br >= 0) br.add(r.br, r.ms);
      if (r.gpu) { busy.add(r.gpu.busy, r.ms); mhz.add(r.gpu.mhz, r.ms); }
      if (r.bat?.dc) temp.add(r.bat.dc / 10, r.ms);
      hot = Math.max(hot, r.th || 0);
      cpu += r.cpu?.ms || 0; wall += r.wall || 0; net += (r.net?.rx || 0) + (r.net?.tx || 0);
      for (const [n, v] of Object.entries(r.cpu?.top || {})) th.add(n, v);
      if (r.idle) { idle.ms += r.idle.ms; idle.n += r.idle.n; }
      if (r.touch) { for (const k of ['ms', 'n', 'late', 'big']) touch[k] += r.touch[k] || 0; touch.max = Math.max(touch.max, r.touch.max || 0); }
      const w = r.web;
      if (w) {
        webMs += r.ms;
        for (const [n] of w.anim?.on || []) an.add(n, r.ms);
        if (w.raf?.picked) for (const [n, c] of w.raf.by || []) raf.add(n, w.raf.n * c / w.raf.picked);
        long += w.long?.n || 0; longMs += w.long?.ms || 0;
      }
    }
    const mine = spans.filter((s) => s.scene === sc), rm = mine.reduce((a, s) => a + s.ms, 0);
    const mA = ma.v == null ? null : r0(ma.v);
    return {
      scene, minutes: r1(ms / 60_000), sharePct: pct(ms, total),
      mA, mAhWhileUnplugged: mA == null ? null : r1(mA * unplugged / 3_600_000), powerSampleMinutes: r1(ma.w / 60_000),
      brightness: br.v == null ? null : r0(br.v), tempC: temp.v == null ? null : r1(temp.v), ...(hot ? { thermalMax: hot } : {}),
      appCpuPct: pct(cpu, ms), rendererCpuPct: rm ? pct(mine.reduce((a, s) => a + s.cpu, 0), rm) : null,
      threads: Object.fromEntries(th.top(6).map(([n, v]) => [n, pct(v, ms)])),
      idleFps: idle.ms ? r0(idle.n * 1000 / idle.ms) : null, ...(wall ? { wallpaperFps: r1(wall * 1000 / ms) } : {}),
      ...(busy.v == null ? {} : { gpuBusyPct: r0(busy.v), gpuMhz: r0(mhz.v) }),
      ...(touch.n ? { touch: { seconds: r0(touch.ms / 1000), frames: touch.n, latePct: pct(touch.late, touch.n), badPct: pct(touch.big, touch.n), worstMs: touch.max } } : {}),
      ...(long ? { longFramesPerMin: r1(long * 60_000 / webMs), longFrameMsAvg: r0(longMs / long) } : {}),
      animations: an.top(6).map(([n, v]) => `${n}（${pct(v, webMs)}% 的时间在放）`),
      frameRequests: raf.top(4).map(([n, v]) => `${n}（约 ${r1(v * 1000 / webMs)} 次/秒）`),
      netKBPerMin: r1(net / 1024 / (ms / 60_000)),
    };
  }).sort((a, b) => (b.mAhWhileUnplugged ?? 0) - (a.mAhWhileUnplugged ?? 0) || b.minutes - a.minutes).slice(0, limit);
}

function stutters(rows, codeAt, limit) {
  const by = new Map(), slow = new Map(), worst = [];
  const parts = { js: 0, layout: 0, rest: 0 };
  for (const r of rows) {
    const L = r.web?.long;
    if (L) {
      for (const k of Object.keys(parts)) parts[k] += L[k] || 0;
      for (const [key, n, ms, max] of L.by || []) {
        const x = by.get(key) || by.set(key, { key, app: r.app, times: 0, ms: 0, max: 0, scenes: counter() }).get(key);
        x.times += n; x.ms += ms; x.max = Math.max(x.max, max); x.scenes.add(r.sc, ms);
      }
      if (L.worst) worst.push({ at: new Date(r.t).toISOString(), scene: r.sc, ...L.worst, ...(r.th ? { thermal: r.th } : {}) });
    }
    for (const [key, n, , max] of r.web?.slow || []) {
      const x = slow.get(key) || slow.set(key, { action: key, times: 0, worstMs: 0, scenes: counter() }).get(key);
      x.times += n; x.worstMs = Math.max(x.worstMs, max); x.scenes.add(r.sc, n);
    }
  }
  const sum = parts.js + parts.layout + parts.rest;
  return {
    whereTimeGoes: sum ? { scriptPct: pct(parts.js, sum), styleLayoutPct: pct(parts.layout, sum), restPct: pct(parts.rest, sum) } : null,
    scripts: [...by.values()].sort((a, b) => b.ms - a.ms).slice(0, limit).map((x) => {
      const [invoker, where, fn] = x.key.split('|'), code = codeAt(x.app, where);
      return { invoker, where, ...(fn ? { fn } : {}), times: x.times, totalMs: r0(x.ms), worstMs: r0(x.max), scenes: x.scenes.top(3).map(([s]) => s), ...(code ? { code } : {}) };
    }),
    slowActions: [...slow.values()].sort((a, b) => b.worstMs * b.times - a.worstMs * a.times).slice(0, limit).map((x) => ({ ...x, scenes: x.scenes.top(2).map(([s]) => s) })),
    worst: worst.sort((a, b) => b.ms - a.ms).slice(0, limit),
  };
}

function background(rows, spans) {
  const l = rows.filter((r) => !r.fg);
  const ms = l.reduce((a, r) => a + r.ms, 0);
  if (!ms) return null;
  const th = counter(), svc = counter();
  let cpu = 0, up = 0, net = 0;
  for (const r of l) {
    cpu += r.cpu?.ms || 0; up += r.up || 0; net += (r.net?.rx || 0) + (r.net?.tx || 0);
    for (const [n, v] of Object.entries(r.cpu?.top || {})) th.add(n, v);
    for (const s of r.svc || []) svc.add(s, r.ms);
  }
  const h = ms / 3_600_000, mine = spans.filter((s) => s.scene === '（后台）'), rm = mine.reduce((a, s) => a + s.ms, 0);
  return {
    hours: r1(h), awakePct: pct(up, ms), appCpuSecondsPerHour: r1(cpu / 1000 / h), rendererCpuSecondsPerHour: rm ? r1(mine.reduce((a, s) => a + s.cpu, 0) * 3600 / rm) : null,
    threadsSecondsPerHour: Object.fromEntries(th.top(6).map(([n, v]) => [n, r1(v / 1000 / h)])),
    services: svc.top(6).map(([n, v]) => `${n}（${pct(v, ms)}% 的时间在运行）`), netKBPerHour: r1(net / 1024 / h),
  };
}

/**
 * @param {string[]} texts 每天一份全文，按日期先后
 * @param {{ from?: number, to?: number, scene?: string, limit?: number, codeAt?: (app: number, where: string) => string }} [o]
 */
export function analyze(texts, { from = 0, to = Infinity, scene = '', limit = 12, codeAt = () => '' } = {}) {
  const { rows: all, boots, bad } = parse(texts);
  const rows = all.filter((r) => r.t >= from && r.t - r.ms <= to && (!scene || (r.fg && r.sc.startsWith(scene))));
  if (!rows.length) return { empty: true, note: all.length ? '这个范围里没有记录' : '还没有记录' };
  const unit = currentUnit(rows), spans = rendererSpans(all.filter((r) => r.t >= from && r.t - r.ms <= to));
  const fg = rows.filter((r) => r.fg), fgMs = fg.reduce((a, r) => a + r.ms, 0);
  const plugged = fg.filter((r) => r.bat?.plug).reduce((a, r) => a + r.ms, 0);
  const steady = mean();
  for (const r of rows) { const d = drain(r, unit); if (d != null) steady.add(d, r.ms); }
  const s = suspects(rows, unit, limit);
  const code = (x) => { const w = /^帧回调 (.+)$/.exec(x.name)?.[1], c = w ? codeAt(rows.at(-1).app, w) : ''; return c ? { ...x, code: c } : x; };
  const last = boots.at(-1) || {};
  const notes = ['电流是整机的，屏幕和别的 app 也算在里面：比较两种画面时先看亮度是否相近'];
  if (plugged > fgMs * 0.3) notes.push(`前台时间里有 ${pct(plugged, fgMs)}% 插着电，这部分没有耗电结论`);
  if (steady.w < 10 * 60_000) notes.push(`能算耗电的只有 ${r1(steady.w / 60_000)} 分钟，耗电数字仅供参考`);
  if (last.sdk < 31) notes.push('安卓 12 以下拿不到每帧的截止时刻，超时按 60Hz 判断');
  notes.push('compared 是「同一种画面里有它和没它」的差，说明一起发生，不证明因果；要坐实得单独停掉它再量');
  return {
    device: { model: last.model, android: last.sdk, webview: last.webview, app: [...new Set(boots.map((b) => b.ver).filter(Boolean))] },
    range: { from: new Date(rows[0].t - rows[0].ms).toISOString(), to: new Date(rows.at(-1).t).toISOString(), foregroundMinutes: r1(fgMs / 60_000), windows: rows.length, ...(bad ? { badLines: bad } : {}) },
    overall: { mA: steady.v == null ? null : r0(steady.v), powerSampleMinutes: r1(steady.w / 60_000) },
    scenes: sceneRows(rows, unit, spans, limit),
    suspects: { compared: s.compared.map(code), alwaysOn: s.always.map(code), tooFewSamples: s.few },
    stutters: stutters(rows, codeAt, limit),
    background: scene ? null : background(rows, spans),
    monitor: { cpuPctForeground: pct(fg.reduce((a, r) => a + (r.cpu?.self || 0) + (r.web?.self || 0), 0), fgMs) },
    notes,
  };
}
