// 「分页里的工作组」预览页的截图与自查：无头 Edge（web/scripts/preview-qa/gestures.mjs 的临时 profile），一次只起一个，用完即关；
// 静态服务起在本进程里（端口由系统挑），跑完一并收掉。先跑同目录的 build.mjs。
//
//   node web/scripts/collab-pages-preview/shots.mjs [--dir <截图落在哪>] [--site <预览页产物目录>] [--only desk,phone,gallery,states,checks]
//
// 截图缺省落在本目录的 shots/ 下（本目录的 .gitignore 已忽略）。全套约 110 张、连自查两三分钟。
//   电脑 1081×704（DPR 1.5）：四个分页 × 深浅 × 四个场景（运行中 / 待处理 / 全部回报 / 没有工作组），外加文件夹收起、芯片的卡、
//                            全部回报 · 已读、规划者空缺、成员多于 8 个、英文
//   手机 393×800（触屏，DPR 2.75）：四个分页 × 四个场景，各拍抽屉开着（侧栏）与对话两张；浅色与芯片的卡各补一轮
//   组员状态与全组暂停（states）：四个分页 × 深浅，电脑与手机侧栏，另有芯片的卡
//   状态一览 1200×1500：四个分页 × 深浅
// 自查（checks）：没开协作的文件夹不出标识与芯片、点行去哪、芯片的卡的摆位与收起、文件夹收起才出计数、「展开」只在真被截断时出现、
// 「详情」、回报的珠子、减少动态效果、长按 / 右键、手机宽度不横向撑宽、控制台无报错。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newSession, sleep } from '../preview-qa/gestures.mjs';
import { startPreview } from './serve.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (name) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : null; };
const DIR = resolve(arg('dir') || join(HERE, 'shots'));
const ONLY = new Set((arg('only') || 'desk,phone,gallery,states,checks').split(','));
mkdirSync(DIR, { recursive: true });

const PHONE = { id: 'phone', w: 393, h: 800, dpr: 2.75, touch: true, mobile: true, sat: 0, sab: 0, theme: 'dark' };
const DESK = { id: 'desk', w: 1081, h: 704, dpr: 1.5, touch: false, mobile: false, sat: 0, sab: 0, theme: 'dark' };
const TALL = { id: 'gallery', w: 1200, h: 1500, dpr: 1, touch: false, mobile: false, sat: 0, sab: 0, theme: 'dark' };
const HOSTS = [['claude', 'Claude'], ['codex', 'Codex'], ['agy', 'Antigravity'], ['dimensio', 'dimensio']];
const SCENES = [['run', '运行中'], ['need', '待处理'], ['done', '全部回报'], ['idle', '没有工作组']];
const THEMES = [[true, '深色'], [false, '浅色']];

const server = await startPreview(arg('site') || undefined);
console.log('site  ' + server.url + `  （本进程 ${process.pid}，跑完自己收）`);
const results = [];
const note = (name, ok, detail = '') => { results.push({ name, ok }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  ' + detail : '')); };
let shots = 0;

async function open(env, query) {
  await env.pg.send('Page.navigate', { url: server.url + '?bare=1&' + query });
  await env.pg.eval(`(async () => { const t0 = Date.now(); while (!(window.__pp && window.__pp.ready) && Date.now() - t0 < 15000) await new Promise((r) => setTimeout(r, 50));
    try { await document.fonts.ready; } catch {}
    await Promise.all([...document.images].filter((i) => !i.complete).map((i) => new Promise((r) => { i.onload = i.onerror = r; })));
    return !!window.__pp; })()`, { timeout: 30000 });
  await sleep(500);
}
// 在同一页里拨状态（不重新加载）：等过渡走完、图标取完再拍
async function set(env, o, wait = 520) {
  await env.pg.eval(`(async () => { window.__pp.set(${JSON.stringify(o)}); await new Promise((r) => setTimeout(r, 60));
    await Promise.all([...document.images].filter((i) => !i.complete).map((i) => new Promise((r) => { i.onload = i.onerror = r; }))); return 1; })()`, { timeout: 15000 });
  await sleep(wait);
}
async function shot(env, name) {
  await env.g.pointerOut();
  const r = await env.pg.send('Page.captureScreenshot', { format: 'jpeg', quality: 90 }, 45000);
  writeFileSync(join(DIR, name + '.jpg'), Buffer.from(r.data, 'base64'));
  shots++;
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
const base = { drawer: false, pop: false, fold: false, open: '' };

try {
  if (ONLY.has('desk')) await withEdge(DESK, async (env) => {
    await open(env, 'host=claude&scene=run&theme=dark&phone=0');
    for (const [dark, tn] of THEMES) for (const [host, hn] of HOSTS) for (const [scene, sn] of SCENES) {
      await set(env, { ...base, host, scene, dark, phone: false });
      await shot(env, `电脑-${hn}-${tn}-${sn}`);
    }
    for (const [host, hn] of HOSTS) {
      await set(env, { ...base, host, scene: 'need', dark: true, phone: false, fold: true });
      await shot(env, `电脑-${hn}-深色-待处理-文件夹收起`);
      await set(env, { ...base, host, scene: 'need', dark: true, phone: false, pop: true });
      await shot(env, `电脑-${hn}-深色-待处理-芯片的卡`);
      await set(env, { ...base, host, scene: 'seen', dark: true, phone: false });
      await shot(env, `电脑-${hn}-深色-全部回报已读`);
    }
    await set(env, { ...base, host: 'claude', scene: 'idle', dark: false, phone: false, pop: false });
    await shot(env, '电脑-Claude-浅色-没有工作组-无芯片');
    await set(env, { ...base, host: 'codex', scene: 'vacant', dark: true, phone: false });
    await shot(env, '电脑-Codex-深色-规划者空缺');
    await set(env, { ...base, host: 'claude', scene: 'many', dark: true, phone: false });
    await shot(env, '电脑-Claude-深色-成员多于8个');
    await open(env, 'host=claude&scene=need&theme=dark&phone=0&lang=en');
    await shot(env, '电脑-Claude-深色-待处理-英文');
    await set(env, { ...base, host: 'codex', scene: 'need', dark: true, phone: false, pop: true });
    await shot(env, '电脑-Codex-深色-待处理-芯片的卡-英文');
  });

  if (ONLY.has('phone')) await withEdge(PHONE, async (env) => {
    await open(env, 'host=claude&scene=run&theme=dark&phone=1');
    for (const [host, hn] of HOSTS) for (const [scene, sn] of SCENES) {
      await set(env, { ...base, host, scene, dark: true, phone: true, drawer: true });
      await shot(env, `手机-${hn}-深色-${sn}-侧栏`);
      await set(env, { ...base, host, scene, dark: true, phone: true });
      await shot(env, `手机-${hn}-深色-${sn}-对话`);
    }
    for (const [host, hn] of HOSTS) {
      await set(env, { ...base, host, scene: 'need', dark: false, phone: true, drawer: true });
      await shot(env, `手机-${hn}-浅色-待处理-侧栏`);
      await set(env, { ...base, host, scene: 'need', dark: false, phone: true });
      await shot(env, `手机-${hn}-浅色-待处理-对话`);
      await set(env, { ...base, host, scene: 'need', dark: true, phone: true, pop: true });
      await shot(env, `手机-${hn}-深色-待处理-芯片的卡`);
      await set(env, { ...base, host, scene: 'need', dark: true, phone: true, drawer: true, fold: true });
      await shot(env, `手机-${hn}-深色-待处理-侧栏-文件夹收起`);
    }
  });

  // 组员状态（在等的任务、待确认、未回应的答复、断网、停滞）与全组暂停：四页 × 深浅，电脑、手机侧栏、芯片的卡
  if (ONLY.has('states')) {
    const list = [['work', '组员状态'], ['paused', '已暂停'], ['pausedbusy', '已暂停规划者运行中']];
    await withEdge(DESK, async (env) => {
      await open(env, 'host=claude&scene=work&theme=dark&phone=0');
      for (const [host, hn] of HOSTS) for (const [dark, tn] of THEMES) for (const [scene, sn] of list) {
        await set(env, { ...base, host, scene, dark, phone: false });
        await shot(env, `状态-电脑-${hn}-${tn}-${sn}`);
      }
      for (const [scene, sn] of list.slice(0, 2)) { await set(env, { ...base, host: 'claude', scene, dark: false, phone: false, pop: true }); await shot(env, `状态-电脑-Claude-浅色-${sn}-芯片的卡`); }
      await open(env, 'host=claude&scene=work&theme=light&phone=0&lang=en');
      await shot(env, '状态-电脑-Claude-浅色-组员状态-英文');
    });
    await withEdge(PHONE, async (env) => {
      await open(env, 'host=claude&scene=work&theme=dark&phone=1');
      for (const [host, hn] of HOSTS) for (const [dark, tn] of THEMES) for (const [scene, sn] of list) {
        await set(env, { ...base, host, scene, dark, phone: true, drawer: true });
        await shot(env, `状态-手机-${hn}-${tn}-${sn}-侧栏`);
      }
      for (const [scene, sn] of list.slice(0, 2)) { await set(env, { ...base, host: 'claude', scene, dark: true, phone: true, pop: true }); await shot(env, `状态-手机-Claude-深色-${sn}-芯片的卡`); }
      const over = await env.pg.eval(`document.documentElement.scrollWidth - innerWidth`);
      note('手机宽度不横向撑宽（组员状态、已暂停）', over <= 0, String(over));
    });
  }

  if (ONLY.has('gallery')) await withEdge(TALL, async (env) => {
    for (const [host, hn] of HOSTS) for (const [dark, tn] of THEMES) {
      await open(env, `view=gallery&host=${host}&theme=${dark ? 'dark' : 'light'}`);
      await shot(env, `状态一览-${hn}-${tn}`);
    }
    await open(env, 'view=gallery&host=claude&theme=dark&lang=en');
    await shot(env, '状态一览-Claude-深色-英文');
  });

  if (ONLY.has('checks')) await withEdge({ ...DESK, id: 'checks' }, async (env) => {
    const { pg, g } = env;
    const ev = (code, o) => pg.eval(`(async () => { const wait = (ms) => new Promise((r) => setTimeout(r, ms)); const $ = (s) => document.querySelector(s); const $$ = (s) => [...document.querySelectorAll(s)];\n${code} })()`, { timeout: 20000, ...o });
    const P = '0-0000-4000-8000-000000000000';   // 夹具里会话 id 的后半截

    // —— 没开协作的文件夹：与没开协作逐字相同（没有标识、没有芯片）——
    await open(env, 'host=claude&scene=need&theme=dark&phone=0');
    const f0 = await ev(`return JSON.stringify({ badges: $$('.fd-row').map((r) => !!r.querySelector('.sb')), blocks: $$('.fd').map((f) => f.querySelectorAll('.gb').length), chip: !!$('.chip') });`);
    note('协作空间的文件夹有标识与块，没开协作的文件夹没有', f0 === '{"badges":[true,false],"blocks":[1,0],"chip":true}', f0);
    await g.tapSel('.fd:nth-child(3) .ss');
    await sleep(300);
    const f1 = await ev(`return JSON.stringify({ chip: !!$('.chip'), pop: !!$('.pop'), on: $('.ss.on')?.textContent.trim() });`);
    note('打开没开协作的文件夹里的会话：输入框上没有协作芯片', /"chip":false/.test(f1) && /"pop":false/.test(f1), f1);

    // —— 点行：本页的交给页面，别家的跳到那一家的分页 ——
    await open(env, 'host=claude&scene=need&theme=dark&phone=0');
    await g.tapSel('.gb .row[data-sid^="codex:"] .hit');
    await sleep(500);
    const o1 = await ev(`return JSON.stringify(window.__pp.state());`);
    note('点块里别家的成员：经数据来源跳去那一家的分页、落在那条会话上', /"host":"codex"/.test(o1) && new RegExp(`"opened":\\[\\{"agent":"codex","sessionId":"m100000${P}"\\}\\]`).test(o1), o1);
    const o2 = await ev(`return JSON.stringify({ sel: $$('.gb .row.selected').map((r) => r.dataset.sid.slice(0, 8)), top: $('.top-tt').textContent, card: $('.rc')?.dataset.k });`);
    note('落地后：那条会话在块里是选中的，对话开头是转来卡', /"sel":\["codex:m1"\]/.test(o2) && /"card":"in"/.test(o2), o2);
    await g.tapSel('.gb .row[data-sid^="claude:"] .hit');
    await sleep(500);
    const o3 = await ev(`return JSON.stringify(window.__pp.state());`);
    note('从 Codex 页点规划者：跳回 Claude 页', /"host":"claude"/.test(o3) && /"opened":\[\{"agent":"codex"[^\]]*\{"agent":"claude","sessionId":"p1/.test(o3), o3);
    await g.tapSel('.ss');
    await sleep(300);
    const o4 = await ev(`return JSON.stringify({ n: window.__pp.state().opened.length, sel: $$('.gb .row.selected').length, on: $$('.ss.on').length });`);
    note('点本页自己的会话：走页面的打开函数，不经数据来源', o4 === '{"n":2,"sel":0,"on":1}', o4);

    // —— 展开 / 收起工作组；文件夹收起才出计数 ——
    await open(env, 'host=claude&scene=need&theme=dark&phone=0');
    const k0 = await ev(`return $$('.gb .kid').length;`);
    await g.hoverSel('.gb .hd .hit');   // 有悬停的设备上箭头平时不占位
    await sleep(300);
    await g.tapSel('.gb .tg');
    await sleep(500);
    const k1 = await ev(`return $$('.gb .kid').length;`);
    await g.hoverSel('.gb .hd .hit');   // 有悬停的设备上箭头平时不占位
    await sleep(300);
    await g.tapSel('.gb .tg');
    await sleep(500);
    const k2 = await ev(`return $$('.gb .kid').length;`);
    note('工作组收起 / 展开', k0 === 3 && k1 === 0 && k2 === 3, `${k0} → ${k1} → ${k2}`);
    const b0 = await ev(`return $('.fd-row .sb').getAttribute('aria-label') + ' | ' + $$('.fd-row .sb .ct').length;`);
    await g.tapSel('.fd-row');
    await sleep(500);
    const b1 = await ev(`return $('.fd-row .sb').getAttribute('aria-label') + ' | ' + $$('.fd-row .sb .ct').map((c) => c.textContent.trim()).join(',');`);
    note('文件夹展开时只有「和谁共用」；收起时加上计数', b0 === '与 Codex、Antigravity、dimensio 共用 | 0' && b1 === '与 Codex、Antigravity、dimensio 共用，2 项待处理 | 2', `${b0}  →  ${b1}`);

    // —— 芯片的卡：摆位、生长原点、收起 ——
    for (const [host, hn] of HOSTS) {
      await open(env, `host=${host}&scene=need&theme=dark&phone=0`);
      await g.tapSel('.chip');
      await sleep(500);
      const p = JSON.parse(await ev(`const pop = $('.pop'), chip = $('.chip'), col = pop.offsetParent; const a = pop.getBoundingClientRect(), c = chip.getBoundingClientRect(), k = col.getBoundingClientRect();
        const cs = getComputedStyle(col); const padL = parseFloat(cs.paddingLeft), padR = parseFloat(cs.paddingRight);
        return JSON.stringify({ gap: Math.round(c.top - a.bottom), left: Math.round(a.left - c.left), inL: a.left >= k.left + padL - .5, inR: a.right <= k.right - padR + .5, inView: a.top >= 0 && a.right <= innerWidth,
          ox: parseFloat(pop.style.transformOrigin), mid: Math.round(c.left + c.width / 2 - a.left), rows: pop.querySelectorAll('.row').length, tg: pop.querySelectorAll('.tg').length, expanded: chip.getAttribute('aria-expanded') });`));
      note(`芯片的卡（${hn}）：贴在芯片上沿之上 8px、左边对着芯片、不出输入区那一列，原点对着芯片；里面仅有当前工作组`,
        p.gap === 8 && Math.abs(p.left) <= 1 && p.inL && p.inR && p.inView && Math.abs(p.ox - p.mid) <= 1 && p.rows === 4 && p.tg === 0 && p.expanded === 'true', JSON.stringify(p));
    }
    await ev(`document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 5, clientY: 5 })); await wait(400); return 1;`);
    note('点卡外面：收起', await ev(`return !$('.pop') && $('.chip').getAttribute('aria-expanded') === 'false';`));
    await g.tapSel('.chip');
    await sleep(450);
    await ev(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await wait(400); return 1;`);
    note('按 Esc：收起', await ev(`return !$('.pop');`));
    await g.tapSel('.chip');
    await sleep(450);
    await g.tapSel('.pop .row[data-sid^="agy:"] .hit');
    await sleep(600);
    const p2 = await ev(`return JSON.stringify({ pop: !!$('.pop'), host: window.__pp.state().host });`);
    note('点卡里的一行：收起并跳到那条会话', p2 === '{"pop":false,"host":"agy"}', p2);
    // 开到一半再点：原地折返（过渡中的那一拍透明度在两头之间）
    await open(env, 'host=codex&scene=need&theme=dark&phone=0');
    const mid = JSON.parse(await ev(`$('.chip').click(); await wait(90); const a = Number(getComputedStyle($('.pop')).opacity); $('.chip').click(); await wait(60);
      const el = $('.pop'); const b = el ? Number(getComputedStyle(el).opacity) : -1; await wait(500); return JSON.stringify({ a, b, gone: !$('.pop') });`));
    note('芯片的卡开到一半再点：从当前位置折返，不跳变', mid.a > 0 && mid.a <= 1 && mid.b >= 0 && mid.b <= mid.a + .05 && mid.gone, JSON.stringify(mid));

    // —— 转来卡：「展开」量真实的截断；「详情」——
    await open(env, 'view=gallery&host=claude&theme=dark');
    const t0 = JSON.parse(await ev(`const cards = $$('figure').map((f) => ({ cap: f.querySelector('figcaption').textContent, more: [...f.querySelectorAll('.tgl')].map((b) => b.textContent.trim()), clamp: !!f.querySelector('.tx.clamp'),
        over: (() => { const t = f.querySelector('.tx.clamp'); return t ? t.scrollHeight > t.clientHeight + 1 : null; })() }));
      return JSON.stringify(cards.filter((c) => /转来/.test(c.cap)));`));
    const long = t0.find((c) => /纯文本/.test(c.cap)), md = t0.find((c) => /Markdown/.test(c.cap)), short = t0.find((c) => /短的任务说明/.test(c.cap)), plain = t0.find((c) => /不是任务说明/.test(c.cap));
    note('正文被截断的才有「展开」，放得下的没有；有背景 / 工作组的才有「详情」',
      long.over && long.more.join() === '展开,详情' && md.over && md.more.join() === '展开,详情' && short.over === false && short.more.join() === '详情' && plain.more.length === 0, JSON.stringify(t0.map((c) => [c.over, c.more])));
    const t1 = JSON.parse(await ev(`const f = $$('figure').find((x) => /纯文本/.test(x.textContent)); const [more, detail] = f.querySelectorAll('.tgl');
      const h0 = f.querySelector('.tx').clientHeight; more.click(); await wait(80);
      const h1 = f.querySelector('.tx').clientHeight, word = f.querySelector('.tgl').textContent.trim(), clamp = f.querySelector('.tx').classList.contains('clamp');
      detail.click(); await wait(400);
      const dl = f.querySelector('dl'); const rows = dl ? [...dl.querySelectorAll('dt')].map((d) => d.textContent) : [];
      return JSON.stringify({ h0, h1, word, clamp, rows, dd: dl ? dl.textContent.replace(/\\s+/g, ' ').slice(0, 400) : '', leak: /你是工作组|collab\\.board|grp_0000/.test(f.textContent) });`));
    note('点「展开」：正文全出、按钮变成「收起」；点「详情」：工作组、规划者、背景、回报方式各一行，写给模型的组头不出现',
      t1.h1 > t1.h0 && t1.word === '收起' && !t1.clamp && t1.rows.join() === '工作组,规划者,背景,回报' && /结果自动交回规划者/.test(t1.dd) && !t1.leak, JSON.stringify(t1));
    const t2 = await ev(`const f = $$('figure').find((x) => /Markdown/.test(x.textContent)); const tx = f.querySelector('.tx');
      return JSON.stringify({ md: tx.classList.contains('md'), tags: [...new Set([...tx.querySelectorAll('*')].map((e) => e.tagName))].sort().join(','), lines: Math.round(tx.clientHeight / parseFloat(getComputedStyle(tx).lineHeight)) });`);
    note('正文走所在分页的 Markdown 渲染：有标题、列表、代码；收起时两行', /"md":true/.test(t2) && /OL/.test(t2) && /"lines":2/.test(t2), t2);
    const t3 = await ev(`const f = $$('figure').find((x) => /一张卡里几条/.test(x.textContent)); return JSON.stringify({ st: [...f.querySelectorAll('.st')].map((s) => s.textContent + (getComputedStyle(s).color === getComputedStyle(f.querySelector('.hd')).color ? '' : '*')), lk: f.querySelectorAll('.lk').length });`);
    note('回报卡：已完成 / 失败 / 已停止 / 用户发起；只有「失败」带颜色', t3 === '{"st":["已完成","失败*","已停止","用户发起"],"lk":3}', t3);

    // —— 回报：珠子沿树干回到头上的环；成员收成单行、进度加一 ——
    await open(env, 'host=claude&scene=run&theme=dark&phone=0');
    const r1 = JSON.parse(await ev(`const key = window.__pp.act.report('dimensio'); let played = 0, peak = 0;
      for (let i = 0; i < 40; i++) { await wait(16); const b = $('.gb .bead'); const an = b.getAnimations(); if (an.length) played++; peak = Math.max(peak, Number(getComputedStyle(b).opacity)); }
      await wait(700);
      const row = $('.gb .row[data-sid="' + key + '"]');
      return JSON.stringify({ played: played > 5, peak, compact: row.classList.contains('compact'), meta: $('.gb .row.lead .meta').textContent.trim(), chip: $('.chip').textContent.trim(),
        card: $$('.rc[data-k="out"] .row').map((r) => r.dataset.st).join(','), seg: $$('.gb .row.lead .sg').map((s) => s.dataset.tone).join(',') });`));
    note('成员回报：珠子沿树干回到头上的环；那一行收成单行，头行、芯片的进度与派出卡上那一行同时变', r1.played && r1.peak > .5 && r1.compact && r1.meta === '1/3' && r1.chip === '1/3' && r1.card === 'run,run,seen' && r1.seg === 'in,out,out', JSON.stringify(r1));

    // —— 右键一行：本页的交给页面，别家的没有菜单 ——
    await open(env, 'host=codex&scene=need&theme=dark&phone=0');
    const rc = async (sel) => {
      const c = JSON.parse(await ev(`const r = $(${JSON.stringify(sel)}).getBoundingClientRect(); return JSON.stringify({ x: r.left + r.width / 2, y: r.top + r.height / 2 });`));
      await pg.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: c.x, y: c.y });
      await pg.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: c.x, y: c.y, button: 'right', buttons: 2, clickCount: 1 });
      await pg.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: c.x, y: c.y, button: 'right', buttons: 0, clickCount: 1 });
      await sleep(300);
      return ev(`return $('.top-menu')?.textContent || '';`);
    };
    const m0 = await rc('.gb .row[data-sid^="claude:"] .hit');
    const m1 = await rc('.gb .row[data-sid^="codex:"] .hit');
    note('右键块里的行：别家的没有菜单，本页这一家的交给页面', m0 === '' && /^菜单：Codex · m1000000$/.test(m1), `${m0 || '（无）'} / ${m1}`);
    await open(env, 'host=claude&scene=need&theme=dark&phone=0');
    const m2 = await rc('.rc[data-k="out"] .row[data-sid^="agy:"] .hit');
    note('右键派出卡的一行：每一行都交给页面（带着是不是本页这一家的）', /^菜单：Antigravity · m2000000（别家）$/.test(m2), m2);

    // —— 减少动态效果：不演珠子 ——
    await pg.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await open(env, 'host=claude&scene=run&theme=dark&phone=0');
    const r2 = JSON.parse(await ev(`const key = window.__pp.act.report('agy'); let played = 0;
      for (let i = 0; i < 30; i++) { await wait(16); if ($('.gb .bead').getAnimations().length) played++; }
      return JSON.stringify({ played, compact: $('.gb .row[data-sid="' + key + '"]').classList.contains('compact'), still: $$('.gb .row').every((r) => r.classList.contains('still')), rc: $('.rc').classList.contains('still') });`));
    note('减少动态效果：不演珠子，状态直接到位', r2.played === 0 && r2.compact && r2.still && r2.rc, JSON.stringify(r2));
    await pg.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  });

  if (ONLY.has('checks')) await withEdge({ ...PHONE, id: 'checks-phone' }, async (env) => {
    const { pg, g } = env;
    const ev = (code, o) => pg.eval(`(async () => { const wait = (ms) => new Promise((r) => setTimeout(r, ms)); const $ = (s) => document.querySelector(s); const $$ = (s) => [...document.querySelectorAll(s)];\n${code} })()`, { timeout: 20000, ...o });
    for (const [host, hn] of HOSTS) {
      await open(env, `host=${host}&scene=need&theme=dark&phone=1`);
      // 手机上那一排芯片能横向滚（会裁切）：卡不在它里面，整张都在屏幕里
      await g.tapSel('.chip');
      await sleep(550);
      const p = JSON.parse(await ev(`const pop = $('.pop'), a = pop.getBoundingClientRect(), c = $('.chip').getBoundingClientRect();
        const clipped = (() => { for (let el = pop.parentElement; el && el !== document.body; el = el.parentElement) { const o = getComputedStyle(el).overflowX; if (o !== 'visible' && el.getBoundingClientRect().left > a.left + .5) return el.className; } return ''; })();
        return JSON.stringify({ inView: a.left >= 0 && a.right <= innerWidth && a.top >= 0, w: Math.round(a.width), gap: Math.round(c.top - a.bottom), clipped, page: document.scrollingElement.scrollWidth <= innerWidth, inTray: !!pop.closest('.tray') });`));
      note(`手机宽度（${hn}）：芯片的卡整张在屏幕里、不在会裁切的那一排里，页面没有被横向撑宽`, p.inView && p.gap === 8 && !p.clipped && p.page && !p.inTray && p.w <= 357, JSON.stringify(p));
      await ev(`window.__pp.set({ pop: false, drawer: true }); await wait(600); return 1;`);
      const d = JSON.parse(await ev(`const side = $('.side').getBoundingClientRect(); const rows = $$('.gb .row').map((r) => r.getBoundingClientRect());
        return JSON.stringify({ n: rows.length, fit: rows.every((r) => r.left >= side.left - .5 && r.right <= side.right + .5), h: rows.map((r) => Math.round(r.height)).join(','), tt: $$('.gb .tt').every((t) => t.scrollWidth <= t.clientWidth + 1 || getComputedStyle(t).textOverflow === 'ellipsis') });`));
      // 行高同样稿：头行 44、两行的成员 42、已回报的单行 34（标志槽 26 + 上下各 4；样稿的 min-height 30 同样被它撑到 34）
      note(`手机抽屉里的块（${hn}）：四行都在侧栏里，行高是页内的那一档`, d.n === 4 && d.fit && d.h === '44,42,42,34' && d.tt, JSON.stringify(d));
    }
    // 长按本页这一家的行
    await open(env, 'host=agy&scene=need&theme=dark&phone=1&drawer=1');
    await g.longPressSel('.gb .row[data-sid^="agy:"] .hit', { hold: 750 });
    await sleep(400);
    const lp = await ev(`return JSON.stringify({ menu: $('.top-menu')?.textContent || '', opened: window.__pp.state().opened.length });`);
    note('长按块里本页这一家的行：交给页面开菜单，不顺带打开会话', /菜单：Antigravity · m2000000/.test(lp) && /"opened":0/.test(lp), lp);
  });
} finally {
  await server.close();
  const bad = results.filter((r) => !r.ok);
  console.log(`\n截图 ${shots} 张 → ${DIR}`);
  console.log(`自查 ${results.length} 项，未过 ${bad.length} 项` + (bad.length ? '：' + bad.map((b) => b.name).join('；') : ''));
  process.exitCode = bad.length ? 1 : 0;
}
