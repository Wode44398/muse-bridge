// 协作通览预览页的截图与自查：无头 Edge（web/scripts/preview-qa/gestures.mjs 的临时 profile），一次只起一个，用完即关；
// 静态服务起在本进程里，跑完一并收掉。先跑同目录的 build.mjs。
//
//   node web/scripts/collab-home-preview/shots.mjs --dir <截图落在哪> [--site <预览页产物目录>] [--only phone,desk,states,checks]
//
// 截图：手机 393×800（触屏，DPR 2.75）与电脑 1081×704（DPR 1.5），深浅两色逐场景；文件名与样稿「预览」里的同一套叫法。
// 自查（checks）：空状态不产生节点、一叠的展开 / 收起、点一块变大 / 收回、点详情里的行、长按菜单、动效演完不留痕、减少动态效果、插件卡片让位、
// 没有横向撑宽、控制台无报错。无头浏览器没有 WebGPU：这里看到的是块的磨砂退路；玻璃用同目录的 gpu-shot.mjs（有界面的 Edge）。
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import os from 'node:os';
import { newSession, sleep } from '../preview-qa/gestures.mjs';
import { startServer } from './serve.mjs';

const arg = (name) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : null; };
const DIR = resolve(arg('dir') || join(os.tmpdir(), 'collab-home-shots'));
const ONLY = new Set((arg('only') || 'phone,desk,states,checks').split(','));
mkdirSync(DIR, { recursive: true });

const PHONE = { id: 'phone', w: 393, h: 800, dpr: 2.75, touch: true, mobile: true, sat: 0, sab: 0, theme: 'dark' };
const DESK = { id: 'desk', w: 1081, h: 704, dpr: 1.5, touch: false, mobile: false, sat: 0, sab: 0, theme: 'dark' };

const server = await startServer(arg('site') || undefined);
const results = [];
const note = (name, ok, detail = '') => { results.push({ name, ok }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  ' + detail : '')); };

async function open(env, query) {
  await env.pg.send('Page.navigate', { url: server.url + '?bare=1&' + query });
  await env.pg.eval(`(async () => { const t0 = Date.now(); while (!window.__pv && Date.now() - t0 < 15000) await new Promise((r) => setTimeout(r, 50));
    try { await document.fonts.ready; } catch {}
    await Promise.all([...document.images].filter((i) => !i.complete).map((i) => new Promise((r) => { i.onload = i.onerror = r; })));
    return !!window.__pv; })()`, { timeout: 30000 });
  await sleep(700);
}
async function shot(env, name) {
  await env.g.pointerOut();
  const r = await env.pg.send('Page.captureScreenshot', { format: 'jpeg', quality: 90 }, 45000);
  writeFileSync(join(DIR, name + '.jpg'), Buffer.from(r.data, 'base64'));
  console.log('shot  ' + name + '.jpg');
}
async function withEdge(cfg, fn) {
  const env = await newSession(cfg);
  console.log(`edge  ${cfg.id}  调试端口 ${env.edge.port}  profile ${env.edge.dir}`);
  try { await fn(env); } finally {
    const errs = env.pg.logs.filter((l) => l.level === 'exception' || l.level === 'error');
    note(`控制台无报错（${cfg.id}）`, errs.length === 0, errs.slice(0, 4).map((e) => e.text.slice(0, 200)).join(' | '));
    await env.close();
    console.log('edge  closed');
  }
}
// 页面里用的小工具：按行的键找元素、取中心
const LIB = `const Q = (sid, sub) => document.querySelector('.row[data-sid="' + CSS.escape(sid) + '"]' + (sub ? ' ' + sub : ''));
  const C = (el) => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, r.bottom]; };
  const XY = (el) => { const m = el && /translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/.exec(el.style.transform); return m ? [Number(m[1]), Number(m[2])] : null; };
  const frames = (ms, fn) => new Promise((done) => { const t0 = performance.now(); const f = () => { const now = performance.now() - t0; fn(now); if (now < ms) requestAnimationFrame(f); else done(); }; requestAnimationFrame(f); });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const P = window.__pv, A = P.act, K = P.KEY;`;

try {
  if (ONLY.has('phone')) await withEdge(PHONE, async (env) => {
    const list = [
      ['手机-深色-空闲', 'scene=idle&theme=dark'], ['手机-深色-运行中', 'scene=busy&theme=dark'], ['手机-深色-待处理', 'scene=needs&theme=dark'],
      ['手机-浅色-待处理', 'scene=needs&theme=light'], ['手机-浅色-运行中', 'scene=busy&theme=light'],
      ['手机-深色-规划者空缺', 'scene=vacant&theme=dark'], ['手机-深色-成员多于8个', 'scene=many&theme=dark'],
      ['手机-深色-一叠五个目标', 'scene=gallery&theme=dark'], ['手机-浅色-一叠五个目标', 'scene=gallery&theme=light'],
      ['手机-深色-没连上', 'scene=offline&theme=dark'], ['手机-深色-待处理-有插件卡片', 'scene=needs&theme=dark&cards=1'],
      ['手机-深色-待处理-英文', 'scene=needs&theme=dark&lang=en'],
    ];
    for (const [name, query] of list) { await open(env, query); await shot(env, name); }
    // 展开的一叠、详情卡
    await open(env, 'scene=gallery&theme=dark');
    await env.g.tapSel('.slot:not(.back) .hit');
    await sleep(1100);
    await shot(env, '手机-深色-一叠展开');
    await env.g.tapSel('.stk.fanned .slot .hit');
    await sleep(1300);
    await shot(env, '手机-深色-详情卡');
  });

  if (ONLY.has('desk')) await withEdge(DESK, async (env) => {
    const list = [
      ['电脑-深色-待处理', 'scene=needs&theme=dark'], ['电脑-浅色-待处理', 'scene=needs&theme=light'], ['电脑-深色-运行中', 'scene=busy&theme=dark'],
      ['电脑-深色-规划者空缺', 'scene=vacant&theme=dark'], ['电脑-深色-成员多于8个', 'scene=many&theme=dark'],
      ['电脑-深色-一叠五个目标', 'scene=gallery&theme=dark'], ['电脑-深色-待处理-有插件卡片', 'scene=needs&theme=dark&cards=1'],
    ];
    for (const [name, query] of list) { await open(env, query); await shot(env, name); }
    await open(env, 'scene=gallery&theme=dark');
    await env.g.tapSel('.slot:not(.back) .hit');
    await sleep(1100);
    await shot(env, '电脑-深色-一叠展开');
    await env.g.tapSel('.stk.fanned .slot .hit');
    await sleep(1300);
    await shot(env, '电脑-深色-详情卡');
  });

  // 组员状态与全组暂停：块、详情卡（「分工」右端的暂停 / 继续）、工作组详情、块的菜单
  if (ONLY.has('states')) for (const [cfg, dn] of [[PHONE, '手机'], [DESK, '电脑']]) await withEdge(cfg, async (env) => {
    for (const [scene, sn] of [['work', '组员状态'], ['paused', '已暂停'], ['pausedbusy', '已暂停规划者运行中']]) for (const [theme, tn] of [['dark', '深色'], ['light', '浅色']]) {
      await open(env, `scene=${scene}&theme=${theme}`);
      await shot(env, `状态-${dn}-${tn}-${sn}`);
      await env.g.tapSel('.slot:not(.back) .hit');
      await sleep(1300);
      await shot(env, `状态-${dn}-${tn}-${sn}-详情卡`);
    }
    await open(env, 'scene=paused&theme=dark');
    await env.pg.eval(`(() => { const el = document.querySelector('.slot:not(.back) .hit'), r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 120, clientY: r.top + 30, button: 2 })); })()`);
    await sleep(900);
    await shot(env, `状态-${dn}-深色-已暂停-菜单`);
  });

  if (ONLY.has('checks')) await withEdge({ ...PHONE, id: 'checks' }, async (env) => {
    const { pg, g } = env;
    const ev = (code, o) => pg.eval(`(async () => { ${LIB}\n${code} })()`, { timeout: 20000, ...o });
    const state = () => ev(`return JSON.stringify({ stacks: document.querySelectorAll('.stk').length, slots: document.querySelectorAll('.slot').length, back: document.querySelectorAll('.slot.back').length,
      peeks: document.querySelectorAll('.peek.on').length, fanned: !!document.querySelector('.stk.fanned'), fanbg: !!document.querySelector('.fanbg'), dt: !!document.querySelector('.dt'),
      settled: !!document.querySelector('.dt .shell.settled'), lift: document.querySelectorAll('.slot.lift').length });`).then(JSON.parse);

    // —— 空状态：没有工作组在活动；以及服务端没有协作能力 ——
    for (const [scene, name] of [['none', '没有协作空间也没有会话'], ['idle', '协作空间空着、只有组外的普通会话'], ['offline', '没连上、只有上次记下的名字']]) {
      await open(env, `scene=${scene}&theme=dark`);
      note(`${name}：不产生任何节点`, await ev(`return !document.querySelector('.ov, .fx, .collab-home, .mm, .fanbg, .dt');`));
    }

    // —— 一叠：五个目标叠成一叠，最前一块在文档流里，后面的收在底下，露两层卡边；认的标记都在 ——
    await open(env, 'scene=gallery&theme=dark');
    const s0 = await state();
    note('五个目标叠成一叠：一块在前、四块收在底下、两层卡边', s0.stacks === 1 && s0.slots === 5 && s0.back === 4 && s0.peeks === 2 && !s0.fanned, JSON.stringify(s0));
    const dom = JSON.parse(await ev(`return JSON.stringify({ blocks: document.querySelectorAll('.collab-home > .ov .nc[data-sid][data-g] > .hit').length, ws: document.querySelectorAll('.collab-home > .ov [data-ws]').length,
      av: document.querySelectorAll('.ov .av[data-sid] .mk').length, mk: document.querySelectorAll('.ov .nc[data-sid] .ic .mk').length });`));
    note('「收回到这一块」与动效认的标记都在：.ov .nc[data-sid][data-g] > .hit、[data-ws]、.av[data-sid] .mk', dom.blocks === 5 && dom.ws === 1 && dom.mk === 5 && dom.av > 0, JSON.stringify(dom));

    // —— 展开 / 收起 ——
    await g.tapSel('.slot:not(.back) .hit');
    await sleep(1100);
    const s1 = await state();
    note('点一叠：展开，后面的块都排出来，背后垫上薄材质', s1.fanned && s1.back === 0 && s1.peeks === 0 && s1.fanbg, JSON.stringify(s1));
    const order = JSON.parse(await ev(`const ys = [...document.querySelectorAll('.slot .hit')].map((h) => Math.round(h.getBoundingClientRect().top)); const dock = document.querySelector('.mdock').getBoundingClientRect().top;
      return JSON.stringify({ ys, dock: Math.round(dock), bottom: Math.round([...document.querySelectorAll('.slot .hit')].at(-1).getBoundingClientRect().bottom) });`));
    note('展开后各块从上到下排开、互不重叠，最下一块在 Dock 上方', order.ys.every((y, i) => i === 0 || y > order.ys[i - 1] + 40) && order.bottom <= order.dock, JSON.stringify(order));

    // —— 详情卡：点一块变大；里面列规划者与成员；点一行 = 打开那条会话；关闭键收回 ——
    await g.tapSel('.stk.fanned .slot .hit');
    await sleep(1400);
    const s2 = await state();
    const d2 = JSON.parse(await ev(`const sh = document.querySelector('.dt .shell').getBoundingClientRect();
      return JSON.stringify({ rows: document.querySelectorAll('.dt .row[data-sid] .hit').length, w: Math.round(sh.width), top: Math.round(sh.top), bottom: Math.round(sh.bottom), ih: innerHeight,
        focus: document.activeElement === document.querySelector('.dt .shell'), plan: document.querySelectorAll('.dt .pli').length, dec: !!document.querySelector('.dt .dec'),
        fits: document.querySelector('.dt .inner').offsetHeight <= Math.round(sh.height) + 1 || document.querySelector('.dt .shell').classList.contains('scroll') });`));
    note('点一块：变大成详情卡，原来那块让位，焦点在卡上', s2.dt && s2.settled && s2.lift === 1 && d2.focus, JSON.stringify(s2));
    // 看板在变大途中才到（预览页晚 0.3 秒给）：开稳后卡要按新的高度补上——要么装得下、要么能滚
    note('详情卡在屏幕里，列出规划者与成员、计划摘要与最近决定；看板晚到也不截断', d2.rows >= 2 && d2.top >= 0 && d2.bottom <= d2.ih && d2.w <= 440 && d2.plan === 4 && d2.dec && d2.fits, JSON.stringify(d2));
    await ev(`document.querySelectorAll('.dt .row[data-sid] .hit')[1].click(); await wait(200);`);
    const op = JSON.parse(await ev(`return JSON.stringify(P.opened);`));
    note('点详情里的一行：打开那条会话，起点是这一行', op.length === 1 && !!op[0].agent, JSON.stringify(op));
    await g.tapSel('.dt .x');
    await sleep(1300);
    const s3 = await state();
    note('关闭键：收回到原来那块，一叠还展开着', !s3.dt && s3.lift === 0 && s3.fanned, JSON.stringify(s3));
    await g.tapSel('.less');
    await sleep(1200);
    const s4 = await state();
    note('「收起」：回到一叠，背后的薄材质撤掉', !s4.fanned && s4.back === 4 && s4.peeks === 2 && !s4.fanbg, JSON.stringify(s4));

    // —— 长按一块：组的几项 + 协作空间的几项 ——
    await g.longPressSel('.slot:not(.back) .hit', { hold: 750 });
    await sleep(700);
    const m1 = JSON.parse(await ev(`return JSON.stringify([...document.querySelectorAll('.mm .mm-it')].map((b) => b.textContent.trim()));`));
    note('长按一块：打开会话 / 工作组详情 / 新建目标 / 协作设置… / 归档 / 关闭协作', ['打开会话', '工作组详情', '新建目标', '归档', '关闭协作'].every((x) => m1.includes(x)), m1.join('、'));
    await pg.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await pg.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(600);

    // —— 动效：新会话从 Dock 飞来、分派、回报——演完没有哪枚标志还藏着 ——
    await open(env, 'scene=idle&theme=dark');
    await ev(`P.play();`);
    await sleep(20000);
    const fx = JSON.parse(await ev(`return JSON.stringify({ hidden: [...document.querySelectorAll('.collab-home .mk')].filter((m) => m.style.opacity === '0').length, left: document.querySelectorAll('.fx .drop, .fx .bead').length,
      blocks: document.querySelectorAll('.ov .nc').length });`));
    note('播放剧本：演完没有藏着的标志、动效层是空的', fx.hidden === 0 && fx.left === 0, JSON.stringify(fx));

    // —— 排版：有插件卡片时贴在它上面；不横向撑宽 ——
    await open(env, 'scene=needs&theme=dark&cards=1');
    const lay = JSON.parse(await ev(`const phc = document.querySelector('.phc').getBoundingClientRect(); const last = [...document.querySelectorAll('.slot:not(.back) .hit')].map((p) => p.getBoundingClientRect().bottom).sort((a, b) => b - a)[0];
      return JSON.stringify({ gap: Math.round(phc.top - last), sw: document.scrollingElement.scrollWidth, iw: innerWidth });`));
    note('有插件卡片那一排：通览贴在它上面', lay.gap >= 0 && lay.gap <= 24, JSON.stringify(lay));
    note('不横向撑宽页面', lay.sw <= lay.iw, JSON.stringify(lay));

    // —— 减少动态效果：展开、变大直接到位 ——
    await pg.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await open(env, 'scene=gallery&theme=dark');
    await g.tapSel('.slot:not(.back) .hit');
    await sleep(250);
    const r1 = await state();
    await g.tapSel('.stk.fanned .slot .hit');
    await sleep(350);
    const r2 = await state();
    const still = await ev(`return document.querySelectorAll('.nc.still').length === document.querySelectorAll('.nc').length;`);
    note('减少动态效果：展开与变大几帧就到位，块上挂 still', r1.fanned && r1.fanbg && r2.dt && r2.settled && still, JSON.stringify({ r1, r2, still }));
    await pg.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  });
} finally {
  await server.close();
  const bad = results.filter((r) => !r.ok);
  console.log(`\n自查 ${results.length} 项，未过 ${bad.length} 项` + (bad.length ? '：' + bad.map((b) => b.name).join('；') : ''));
  process.exitCode = bad.length ? 1 : 0;
}
