// 闪动检测的编排：样稿（或正式版页面）× 设备 × 版本 × 动作，每个动作逐帧演两遍——正常一遍、卡顿仿真一遍——截图、记轨迹、分析、出报告。
// 有「必须改」的问题时退出码 1。
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { KIT, demoPaths } from '../cli/paths.mjs';
import { build } from '../cli/build.mjs';
import { launchEdge } from './edge.mjs';
import { blips, torn, still, jumps } from './analyze.mjs';
import { sharp, strip, prepareOut, writeReport, KIND } from './report.mjs';

const FRAME = 1000 / 60;
const PROBE = readFileSync(join(KIT, 'check/probe.js'), 'utf8');
const CLOCK = readFileSync(join(KIT, 'clock/clock.js'), 'utf8');
const BOOT = readFileSync(join(KIT, 'clock/boot.js'), 'utf8');
const list = (v) => (v && v !== true ? String(v).split(',').map((s) => s.trim()).filter(Boolean) : null);
const ms = (f) => Math.round(Math.max(0, f - 1) * FRAME);
const fname = (f) => (f === 0 ? '动作前' : `第 ${f} 帧`);
const DPR = { phone: 2, tablet: 1.5, desktop: 1 };

// —— 样稿：页面自带时钟和 __demokit ——
async function fromDemo(dir, opt) {
  const demo = demoPaths(dir);
  await build(demo.root, { quiet: true });
  const url = pathToFileURL(join(demo.root, 'index.html')).href;
  return {
    title: demo.name, outDir: opt.out ? resolve(opt.out) : join(demo.root, '检测'), inject: [PROBE],
    async config(page) {
      await page.goto(url + '?kit=frame', { readyExpr: "document.documentElement.dataset.kitReady === '1'" });
      return page.evaluate('window.__demokit.config');
    },
    open: (page, d, v, th) => page.goto(`${url}?kit=frame&kitseed=1&device=${d.id}&variant=${encodeURIComponent(v)}&theme=${th}`, { readyExpr: "document.documentElement.dataset.kitReady === '1'" }),
    stage: (page, sc) => page.evaluate(`window.__demokit.prepare(${JSON.stringify(sc.id)}, { trigger: false })`),
    fire: (page, sc) => page.evaluate(`window.__demokit.fire(${JSON.stringify(sc.id)})`),
    step: (page, n = 1) => page.evaluate(`window.__demokit.step(${n})`),
    busy: (page, on, win) => page.evaluate(`window.__demokit.clock('setBusy', ${!!on}, { window: ${win || 700} })`),
  };
}

// —— 正式版页面：按检测计划注入时钟，每个动作重新加载页面再演 ——
// 计划（json）：{ name, url, out?, ready?, cookies?: [{name,value,url}], devices?: ['phone'], variants?: [{ id, label, url }],
//               scenarios: [{ id, label, setup?: 'js 语句', run: 'js 语句', duration }] }
async function fromPlan(file, opt) {
  const plan = JSON.parse(readFileSync(file, 'utf8'));
  const base = dirname(resolve(file));
  const variants = plan.variants?.length ? plan.variants : [{ id: 'page', label: plan.name || '页面', url: plan.url }];
  const scenarios = plan.scenarios || [];
  const urlOf = (v) => variants.find((x) => x.id === v)?.url || plan.url;
  let current = null;
  return {
    title: plan.name || 'page', outDir: resolve(base, opt.out || plan.out || '检测'), inject: [BOOT, CLOCK, PROBE], cookies: plan.cookies || [],
    async config() {
      const devs = (plan.devices || ['phone']).map((d) => (typeof d === 'string' ? { id: d, ...SIZES[d] } : d));
      return { variants, themes: [plan.theme || 'dark'], devices: devs, scenarios: scenarios.map((s) => ({ id: s.id, label: s.label || s.id, duration: s.duration ?? 600 })) };
    },
    open: async (page, d, v) => { current = { d, v }; },
    async stage(page, sc) {
      const s = scenarios.find((x) => x.id === sc.id);
      await page.goto(urlOf(current.v), { readyExpr: plan.ready || 'document.readyState === "complete"' });
      await page.evaluate(`(async () => { const c = window.__demokitClock; c.setManual(true); await c.settle(1500);
        await (async () => { ${s.setup || ''} })(); await c.settle(1500); })()`);
    },
    async fire(page, sc) {
      const s = scenarios.find((x) => x.id === sc.id);
      await page.evaluate(`(async () => { const c = window.__demokitClock; c.mark(); await (async () => { ${s.run} })(); c.adopt(); c.flush(); })()`);
    },
    step: (page, n = 1) => page.evaluate(`window.__demokitClock.run(${n * FRAME}).then(() => window.__demokitClock.state)`),
    busy: (page, on, win) => page.evaluate(`window.__demokitClock.setBusy(${!!on}, { window: ${win || 700} })`),
  };
}
const SIZES = { phone: { label: '手机', w: 393, h: 852, mobile: true }, tablet: { label: '平板', w: 820, h: 1180, mobile: true }, desktop: { label: '电脑', w: 1081, h: 704, mobile: false } };

async function gray(png, w, h) {
  return new Uint8Array(await sharp()(png).resize(w, h, { fit: 'fill', kernel: 'cubic' }).toColourspace('b-w').raw().toBuffer());
}

async function pass(page, drv, sc, busy, wantStill) {
  // 先摆好再开卡顿仿真：检测正式页面时每个动作都重新加载，时钟是新的
  await drv.stage(page, sc);
  await drv.busy(page, busy, sc.duration + 300);
  await page.evaluate('window.__kitProbe.start()');
  // 第 0 帧是动作前；第 1 帧是触发的那一刻（t=0），之后每帧 1/60 秒
  const pngs = [await page.shot()], samples = [await page.evaluate('window.__kitProbe.sample()')];
  await drv.fire(page, sc);
  const n = Math.ceil((sc.duration + 300) / FRAME);
  const stalled = [false];                 // 每帧主线程是否停着（卡顿仿真那一遍才会有）
  for (let i = 0; i <= n; i++) {
    stalled.push(i ? !!(await drv.step(page))?.stalled : false);
    samples.push(await page.evaluate('window.__kitProbe.sample()'));
    pngs.push(await page.shot());
  }
  const stillPngs = [];
  if (wantStill) {
    await drv.step(page, 30);
    for (let i = 0; i < 12; i++) { await drv.step(page); stillPngs.push(await page.shot()); }
  }
  const probe = await page.evaluate('window.__kitProbe.stop()');
  const live = wantStill ? await page.evaluate('window.__kitProbe.liveRects()') : [];
  await drv.busy(page, false);
  return { pngs, samples, probe, live, stillPngs, stalled };
}

export async function check(dir, opt = {}) {
  const limitMin = +opt.timeout || 20;
  const killer = setTimeout(() => { console.error(`检测超过 ${limitMin} 分钟，自行退出`); process.exit(2); }, limitMin * 60000);
  let edge = null;
  const t0 = Date.now();
  try {
    const drv = opt.plan ? await fromPlan(opt.plan, opt) : await fromDemo(dir, opt);
    edge = await launchEdge({ headed: !!opt.headed });
    let probePage = await edge.newPage({ w: 900, h: 700, inject: drv.inject });
    const cfg = await drv.config(probePage);
    await probePage.close();
    const GPU_EXPR = '(async () => { try { return !!(navigator.gpu && await navigator.gpu.requestAdapter()); } catch { return false; } })()';
    let gpu = null;                        // 在第一个真页面上量（about:blank 不是安全上下文，量不出来）

    const pickIds = (all, want, dflt) => (want ? all.filter((x) => want.includes(x.id ?? x)) : dflt);
    const devices = pickIds(cfg.devices, list(opt.device), opt.quick ? cfg.devices.slice(0, 1) : cfg.devices);
    const variants = pickIds(cfg.variants, list(opt.variant), opt.quick ? cfg.variants.slice(0, 1) : cfg.variants);
    const themes = opt.theme === 'all' ? cfg.themes : list(opt.theme) || cfg.themes.slice(0, 1);
    // 配置里 check: false 的动作（几十秒的整段演示之类）默认不检测；点名了照样测
    const scenarios = pickIds(cfg.scenarios, list(opt.scenario), cfg.scenarios.filter((s) => s.check !== false));
    if (!scenarios.length) throw new Error('样稿配置里没有动作（scenarios），没东西可检测');
    const matrix = `${devices.map((d) => d.label || d.id).join('、')} × ${variants.map((v) => v.label).join('、')} × ${themes.join('、')} × ${scenarios.length} 个动作`;
    console.log(`闪动检测：${drv.title}｜${matrix}`);

    mkdirSync(drv.outDir, { recursive: true });
    prepareOut(drv.outDir);
    const issues = [], runs = [];
    let shotNo = 0;
    const img = async (kind, panels, d) => {
      const name = `问题帧/${String(++shotNo).padStart(2, '0')}-${KIND[kind].title}.jpg`;
      await strip(join(drv.outDir, name), panels, { cssW: d.w, cssH: d.h });
      return name;
    };

    for (const d0 of devices) {
      const d = { ...SIZES[d0.id], ...d0 };
      const page = await edge.newPage({ w: d.w, h: d.h, dpr: DPR[d.id] || 1, mobile: !!d.mobile, inject: drv.inject });
      if (drv.cookies?.length) { await page.send('Network.enable'); for (const c of drv.cookies) await page.send('Network.setCookie', c); }
      try {
        for (const v of variants) for (const th of themes) {
          await drv.open(page, d, v.id, th);
          for (const sc of scenarios) {
            const where = { device: d.label || d.id, variant: v.label, theme: th === 'dark' ? '暗' : th === 'light' ? '亮' : th, scenario: sc.label };
            process.stdout.write(`  ${Object.values(where).join(' · ')} … `);
            const normal = await pass(page, drv, sc, false, true);
            if (gpu === null) gpu = await page.evaluate(GPU_EXPR).catch(() => false);
            const jp = jumps(normal.samples);
            const names = jp.length ? await page.evaluate(`window.__kitProbe.describe(${JSON.stringify(jp.map((j) => j.id))})`) : {};
            const busy = await pass(page, drv, sc, true, false);
            const N = await Promise.all(normal.pngs.map((p) => gray(p, d.w, d.h)));
            const B = await Promise.all(busy.pngs.map((p) => gray(p, d.w, d.h)));
            const S = await Promise.all(normal.stillPngs.map((p) => gray(p, d.w, d.h)));
            const bl = blips(N, d.w, d.h);
            const tr = torn(N, B, d.w, d.h, { stalled: busy.stalled });
            const st = still(S, d.w, d.h, normal.live);
            const run = { ...where, frames: N.length, blip: bl.length, tear: tr.length, jump: jp.length, conflict: normal.probe.conflicts.length, still: st.area > 0 };
            runs.push(run);

            // 大片的闪（换材质、画布清空、组件重挂）才算必须改；小块的多半是半透明几层交错，只提醒
            for (const b of [...bl].sort((a, c) => c.area - a.area).slice(0, 3)) {
              const f = b.frame;
              issues.push({ kind: b.area >= 600 ? 'blip' : 'blipSmall', ...where, detail: `第 ${f} 帧（${ms(f)}ms），${b.boxes.length} 处，共约 ${Math.round(b.area)} 像素${bl.length > 3 ? `；这个动作里一共 ${bl.length} 帧有这种情况，只列最大的三帧` : ''}`,
                image: await img('blip', [{ png: normal.pngs[f - 1], label: fname(f - 1) }, { png: normal.pngs[f], boxes: b.boxes, label: `${fname(f)} · ${ms(f)}ms` }, { png: normal.pngs[f + 1], label: fname(f + 1) }], d) });
            }
            for (const kind of ['tear', 'back']) {
              const all = tr.filter((x) => x.kind === kind);
              for (const x of [...all].sort((a, c) => c.blocks - a.blocks).slice(0, 3)) {
                issues.push({ kind, ...where, detail: `第 ${x.frame} 帧（${ms(x.frame)}ms），${x.blocks} 块（每块 24×24）${all.length > 3 ? `；一共 ${all.length} 帧，只列最大的三帧` : ''}`,
                  image: await img(kind, [{ png: normal.pngs[Math.min(x.frame, normal.pngs.length - 1)], label: `正常 · ${fname(x.frame)}`, color: '#2d8cff', boxes: x.boxes }, { png: busy.pngs[x.frame], boxes: x.boxes, label: `卡顿仿真 · ${fname(x.frame)}` }], d) });
              }
            }
            for (const j of jp.slice(0, 5)) {
              const f = j.frame, rectAt = (k) => { const r = normal.samples[k]?.find((e) => e[0] === j.id); return r ? [[r[1], r[2], r[3], r[4]]] : []; };
              const how = j.kind === 'bounce'
                ? `第 ${f} 帧（${ms(f)}ms）${j.axis}方向一下挪了 ${j.amount.toFixed(1)}px，第 ${j.until} 帧又反向挪 ${j.back.toFixed(1)}px${j.home ? '，回到原处' : ''}`
                : `第 ${f} 帧（${ms(f)}ms）前后${j.axis}方向来回挪，每帧约 ${j.amount.toFixed(1)}px`;
              issues.push({ kind: j.kind, ...where, detail: `${names[j.id] || '元素'}：${how}${j.count > 1 ? `；同一时刻同样跳动的还有 ${j.count - 1} 个元素（多半是它里面的）` : ''}`,
                image: await img(j.kind, [f - 1, f, Math.min(f + 1, normal.pngs.length - 1)].map((k) => ({ png: normal.pngs[k], boxes: rectAt(k), label: fname(k) })), d) });
            }
            for (const c of normal.probe.conflicts) {
              const how = [c.transitionMs ? `${Math.round(c.transitionMs)}ms 的 CSS 过渡` : '', ...c.anims].filter(Boolean).join('、');
              issues.push({ kind: 'conflict', ...where, detail: `${c.el} 的 \`${c.prop}\`：脚本写了 ${c.frames} 帧，元素上同时挂着 ${how}` });
            }
            for (const c of normal.probe.canvas) issues.push({ kind: 'canvas', ...where, detail: `${c.el}：动作期间改了 ${c.times} 次尺寸` });
            if (st.area > 0) {
              const last = normal.stillPngs[normal.stillPngs.length - 1];
              issues.push({ kind: 'still', ...where, detail: `动作结束 0.8 秒后仍有 ${st.boxes.length} 处在变（约 ${Math.round(st.area)} 像素）`, image: await img('still', [{ png: last, boxes: st.boxes, label: '结束后' }], d) });
            }
            const bigBlips = bl.filter((b) => b.area >= 600).length;
            const bad = bigBlips + tr.length + jp.length + normal.probe.conflicts.length;
            console.log(bad ? `有问题（闪 ${bigBlips}，撕裂/倒退 ${tr.length}，跳动 ${jp.length}，抢属性 ${normal.probe.conflicts.length}）` : bl.length ? `通过（小块闪动 ${bl.length} 处待看）` : '通过');
          }
        }
        if (page.logs.length) console.log('  页面报错：\n    ' + [...new Set(page.logs)].slice(0, 8).join('\n    '));
      } finally { await page.close(); }
    }

    const when = new Date().toLocaleString('zh-CN', { hour12: false });
    const env = `Edge 无头、真 GPU（WebGPU ${gpu ? '可用' : '不可用'}）；手机 2 倍像素，电脑 1 倍；用时 ${Math.round((Date.now() - t0) / 1000)} 秒`;
    const { fails, warns } = writeReport(drv.outDir, { title: drv.title, when, matrix, issues, runs, env });
    console.log(`${fails ? `不通过：${fails} 处必须改` : '通过'}${warns ? `，${warns} 处提醒` : ''}。报告：${join(drv.outDir, '结论.md')}`);
    return { code: fails ? 1 : 0, issues, runs, outDir: drv.outDir };
  } finally {
    clearTimeout(killer);
    if (edge) await edge.close();
  }
}
