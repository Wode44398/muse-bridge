#!/usr/bin/env node
// 多孔桥控件的交互回归：真浏览器里走一遍陈列页（/?look）。渲染成什么由 look/render.test.js 看，这里只看要真指针、真键盘、真排版才出得来的。
//   node web/scripts/look-qa/run.mjs [--only 名字,名字] [--shots <目录>] [--url http://127.0.0.1:5173/]
// 不给 --url 就自己起一份 vite（只听本机、随机端口、预构建缓存在临时目录、不要后端），跑完连浏览器一起收；9 分钟到点自己退出。
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { newSession, sleep } from '../preview-qa/gestures.mjs';
import { WEB, parseArgs } from '../preview-qa/lib/paths.mjs';

const a = parseArgs(process.argv.slice(2)), only = a.only ? new Set(String(a.only).split(',')) : null, shots = a.shots ? path.resolve(String(a.shots)) : '';
const desk = { w: 1081, h: 704, dpr: 1, touch: false, mobile: false, theme: 'light' }, phone = { w: 393, h: 852, dpr: 2, touch: true, mobile: true, theme: 'light' };

// 页面里用的几个取数函数
const LIB = `window.$$ = (s, r = document) => [...r.querySelectorAll(s)]; window.box = (e) => { const b = (typeof e === 'string' ? document.querySelector(e) : e)?.getBoundingClientRect(); return b && { x: b.x, y: b.y, w: b.width, h: b.height, r: b.right, b: b.bottom }; };
  window.row = (l) => $$('.lk-it').find((e) => e.querySelector('.lk-lt')?.textContent === l); window.bays = () => $$('.lk-bridge > svg > g').filter((g) => g.querySelector('.lk-ink, .lk-ln')).map((g) => +(+getComputedStyle(g).opacity).toFixed(2));
  window.focused = () => { const e = document.activeElement; return e === document.body ? 'BODY' : e.getAttribute('aria-label') || e.textContent.trim() || e.className; };`;

/** 一条：名字、哪一档、开哪一页、怎么走。ok(说法, 真假, 实际值) 记一笔，不中断 */
const CASES = [
  ['指着的东西没了', desk, 'members&n=9', async ({ ev, g, ok, wait }) => {
    await g.tapSel('.lk-hit', { text: '溪流' }); await wait(`!!document.querySelector('.lk-bkb')`); await sleep(1300);
    await g.tapSel('.lk-bkb'); await sleep(2500);
    const b = await ev('bays()'); ok('打开一孔再返回，各孔都不变暗', b.length >= 8 && b.every((o) => o === 1), b); ok('名单里没有一行停在高亮', await ev(`$$('.lk-rw.hov').length`) === 0);
    const act = await g.hoverSel('.lk-note .lk-tb', { text: '重新启动' }); await g.tap(act.x, act.y); await sleep(2600);   // 办完那件事，引出线从指针底下撤走
    ok('引出线从指针底下撤走，各孔都不变暗', (await ev('bays()')).every((o) => o === 1), await ev('bays()'));
  }],
  ['桥上的对话', desk, 'overview', async ({ ev, g, ok }) => {
    const c = await ev(`(() => { const b = box($$('.lk-wk')[2]); return { x: b.x + b.w / 2, y: b.y + b.h / 2 }; })()`); await g.hover(c.x, c.y);
    await sleep(500); ok('指着一轮对话，三孔不变淡', (await ev('bays()')).every((o) => o === 1), await ev('bays()'));
    ok('别的对话变淡、名单里那一行跟着亮', await ev(`$$('.lk-wk').filter((e) => +getComputedStyle(e).opacity < .5).length`) === 2 && await ev(`$$('.lk-it.hov').length`) === 1);
    await ev(`$$('.lk-tb').find((e) => e.textContent.includes('换一轮')).click()`); await sleep(2600);
    ok('指着的那轮结束后，其余的恢复', await ev(`$$('.lk-wk').every((e) => +getComputedStyle(e).opacity > .95)`), await ev(`$$('.lk-wk').map((e) => getComputedStyle(e).opacity)`));
    const r = await g.hoverSel('.lk-it', { text: '整理十二月' }); await sleep(400); ok('指着名单里的一行，桥上别的对话变淡', r && await ev(`$$('.lk-wk').filter((e) => +getComputedStyle(e).opacity < .5).length`) === 1);
  }],
  ['下拉收起时不碰底下', desk, 'rows', async ({ ev, g, ok, wait }) => {
    await g.tapSel('.lk-hb[aria-label^="选择，"]'); await wait(`!!document.querySelector('.lk-mn')`); await sleep(500);
    ok('读屏知道下拉开着', await ev(`$$('.lk-hb[aria-label^="选择，"]')[0].getAttribute('aria-expanded')`) === 'true');
    const sw = `$$('.lk-hb[role=switch]')[0]`, c = await ev(`(() => { const b = box(${sw}); return { x: b.x + 60, y: b.y + b.h / 2 }; })()`), was = await ev(`${sw}.getAttribute('aria-checked')`);
    await g.tap(c.x, c.y); await sleep(700); ok('点外面只收起菜单，开关不动', await ev(`!document.querySelector('.lk-mn') && ${sw}.getAttribute('aria-checked') === '${was}'`));
    await g.tap(c.x, c.y); await sleep(300); ok('下一次点按照常', await ev(`${sw}.getAttribute('aria-checked')`) !== was);
  }],
  ['鼠标的长下拉', desk, 'rows', async ({ ev, g, ok, wait }) => {
    await g.tapSel('.lk-hb[aria-label^="选项很多"]'); await wait(`!!document.querySelector('.lk-mn')`); await sleep(600);
    const m = await ev(`box('.lk-mn')`), last = () => ev(`box($$('.lk-mn [role=option]').at(-1))`), still = async () => Math.abs((await ev(`box('.lk-mn')`)).y - m.y) < 1; ok('菜单整块在看得见的地方', m.y >= 0 && m.b <= 704, m);
    await g.wheel(m.x + 40, m.y + 200, { dy: 200, ticks: 8 }); await sleep(300); ok('滚轮在里面滚到最后一项，菜单不动', (await last()).b <= m.b + 1 && await still(), [await last(), m]);
    await g.key('home'); await sleep(700); ok('Home 滚回第一项', (await ev(`box($$('.lk-mn [role=option]')[0])`)).y >= m.y - 1 && await still()); await g.key('end'); await sleep(700); ok('End 滚到最后一项', (await last()).b <= m.b + 1 && await still());
    await g.key('enter'); await sleep(900); ok('回车选中', await ev('focused()') === '选项很多，第 30 项', await ev('focused()'));
  }],
  ['Esc 归最上面那层', desk, 'rows&layer', async ({ ev, g, ok, wait }) => {
    await ev(`window.__esc = 0; addEventListener('keydown', (e) => { if (e.key === 'Escape') window.__esc++; })`);
    const layers = () => ev('+document.documentElement.dataset.layers || 0');
    await ev(`$$('.lk-hb[aria-label^="选择，"]')[0].focus()`); await g.key('enter'); await wait(`!!document.querySelector('.lk-mn')`); await sleep(400); ok('下拉登记了返回层', await layers() === 1);
    await g.key('escape'); await sleep(700); ok('给了返回层，Esc 照样收起下拉，焦点回到那一行', await ev(`!document.querySelector('.lk-mn')`) && (await ev('focused()')).startsWith('选择，') && await layers() === 0, await ev('focused()'));
    await ev(`$$('.lk-it.danger .lk-hb')[0].focus()`); await g.key('enter'); await sleep(700); ok('行下的确认打开、登记了返回层', await ev(`!!document.querySelector('.lk-fold.open .lk-askb')`) && await layers() === 1);
    ok('焦点进到确认里，读屏报得出问的是什么', await ev(`document.activeElement.matches('.lk-askb[role=alertdialog]')`), await ev('focused()')); await g.key('tab'); ok('接着按 Tab 到第一个能选的', await ev(`!!document.activeElement.closest('.lk-askb') && document.activeElement.tagName === 'BUTTON'`), await ev('focused()'));
    await g.key('escape'); await sleep(500); ok('Esc 收起确认，焦点在叫出它的那一行', await ev(`!document.querySelector('.lk-fold.open .lk-askb')`) && await ev('focused()') === '停用或移除' && await layers() === 0, await ev('focused()'));
    ok('收起自己的一层时，外壳收不到这次 Esc', await ev('window.__esc') === 0, await ev('window.__esc')); await g.key('escape'); ok('没有层时 Esc 归外壳', await ev('window.__esc') === 1);
  }],
  ['弹层的 Esc', desk, 'layers&layer', async ({ ev, g, ok, wait }) => {
    await ev(`$$('.lk-hb')[0].focus()`); await g.key('enter'); await wait(`!!document.querySelector('.lk-pop')`); await sleep(500); await g.key('escape'); await sleep(700);
    ok('Esc 关掉弹层，焦点回到叫出它的那一行', await ev(`!document.querySelector('.lk-pop')`) && (await ev('focused()')).startsWith('表单'), await ev('focused()'));
  }],
  ['键盘走一个来回', desk, 'members&n=9', async ({ ev, g, ok }) => {
    await ev(`$$('.lk-hit').find((e) => e.ariaLabel.startsWith('石桥')).focus()`); await g.key('enter'); await sleep(1500);
    ok('推近之后焦点在返回上', (await ev('focused()')) === '返回', await ev('focused()')); await g.key('enter'); await sleep(1800); ok('返回之后焦点在原来那一孔', (await ev('focused()')).startsWith('石桥'), await ev('focused()'));
  }],
  ['键盘放大其他', desk, 'members&n=60', async ({ ev, g, ok }) => {
    await ev(`$$('.lk-hit').find((e) => e.ariaLabel.startsWith('其他')).focus()`); await g.key('enter'); await sleep(1800); const at = await ev('focused()'); ok('放大之后焦点在那几位里的第一孔', await ev(`document.activeElement.classList.contains('lk-hit')`) && !at.startsWith('其他'), at);
    await ev(`$$('.lk-tb').find((e) => e.textContent.includes('显示全部')).focus()`); await g.key('enter'); await sleep(1800); ok('显示全部之后焦点回到「其他」', (await ev('focused()')).startsWith('其他'), await ev('focused()'));
  }],
  ['平板宽的账号表', { ...desk, w: 820, h: 1000 }, 'accounts', async ({ ev, ok }) => {
    const n = await ev(`$$('.lk-ur:not(.th) .lk-nmc b').map((e) => Math.round(box(e).w))`); ok('账号名都看得见', n.length === 5 && n.every((w) => w > 20), n);
    ok('状态写到名字下面，状态那一列收起', await ev(`$$('.lk-ur:not(.th)').every((e) => !e.querySelector('.lk-us') || getComputedStyle(e.querySelector('.lk-us')).display === 'none') && $$('.lk-ur .lk-us2').some((e) => box(e).h > 0)`));
    ok('重置时间不折行', await ev(`$$('.lk-qb em').every((e) => box(e).h < 20)`)); ok('没有横向溢出', await ev(`$$('.lk-scroll').every((e) => e.scrollWidth <= e.clientWidth + 1)`));
  }],
  ['折叠屏展开的账号表', { ...desk, w: 740, h: 860 }, 'accounts', async ({ ev, ok }) => {
    const r = await ev(`$$('.lk-ur:not(.th):not(.bad)').map((e) => ({ n: Math.round(box(e.querySelector('.lk-nmc b')).w), us: box(e.querySelector('.lk-us')).w > 0, em: [...e.querySelectorAll('.lk-qb em')].map((x) => box(x)) }))`);
    ok('照手机的样子排：名字、状态都看得见', r.length > 0 && r.every((x) => x.n > 20 && x.us), r.map((x) => [x.n, x.us]));
    ok('几条重置时间各占一行，不叠在一起', r.every((x) => x.em.every((b, i) => !i || b.y >= x.em[i - 1].b - 1)));
  }],
  ['零与读不到', desk, 'overview&zero', async ({ ev, ok }) => {
    await sleep(900); const s = await ev(`$$('.lk-bridge > svg > g').filter((g) => g.querySelector('.lk-ink, .lk-ln')).map((g) => [+(g.querySelector('.lk-moon')?.getAttribute('opacity') ?? 0), (g.nextElementSibling?.querySelector('.lk-ink, .lk-ln') ? null : g.nextElementSibling?.querySelector('.lk-pc'))?.textContent ?? '', g.querySelectorAll('.lk-rip').length])`);
    ok('占用为 0：月亮外圈照画、写 0%', s[1]?.[0] > .15 && s[1][1] === '0%' && s[1][2] === 0, s); ok('读不到：都不画', !(s[2]?.[0] > .01) && s[2]?.[1] === '', s);
  }],
  ['触屏的长下拉', phone, 'rows', async ({ ev, g, ok, wait }) => {
    await g.tapSel('.lk-hb[aria-label^="选项很多"]'); await wait(`!!document.querySelector('.lk-mn')`); await sleep(700);
    const m = await ev(`box('.lk-mn')`), x = m.x + m.w / 2; for (let i = 0; i < 4; i++) { await g.swipe({ x, y: m.b - 90 }, { x, y: m.y + 60 }, { ms: 200 }); await sleep(350); } await sleep(500);
    const z = await ev(`box($$('.lk-mn [role=option]').at(-1))`); ok('手指滚得到最后一项', z.b <= m.b + 1, { 最后一项: z.b, 菜单: m.b }); ok('滚动不算选中，菜单还开着', await ev(`!!document.querySelector('.lk-mn')`));
    await g.tap(x, z.y + z.h / 2); await sleep(900); ok('点最后一项就选中', await ev(`$$('.lk-hb[aria-label^="选项很多"]')[0].ariaLabel`) === '选项很多，第 30 项', await ev(`$$('.lk-hb[aria-label^="选项很多"]')[0].ariaLabel`));
  }],
  ['手机放大其他', phone, 'members&n=60', async ({ ev, g, ok }) => {
    await sleep(500); const c = await ev(`(() => { const b = box($$('.lk-hit').find((e) => e.ariaLabel.startsWith('其他'))); return { x: b.x + b.w / 2, y: b.y + b.h * .5 }; })()`), top = () => ev(`(() => { const s = box('.lk-resw').b, d = Math.min(...$$('.lk-bridge path.lk-dk').map((e) => box(e)).filter((b) => b.w > 0).map((b) => b.y)); return Math.round(d - s); })()`);
    await g.tap(c.x, c.y); const seen = []; for (const ms of [120, 300, 600, 1400]) { await sleep(ms); seen.push(await top()); } ok('桥面一路都在三条读数下面', seen.every((d) => d > 4), seen);
    ok('放大到其他那几位', await ev(`$$('.lk-tb').some((e) => e.textContent.includes('显示全部'))`));
  }],
  ['手机展开的一行', phone, 'controls', async ({ ev, ok }) => {
    const r = await ev(`(() => { const f = document.querySelector('.lk-pf'); f.scrollIntoView({ block: 'center' }); return { input: box(f.querySelector('input')), seg: box(f.querySelector('.lk-sg')), btn: box(f.querySelector('.lk-btn')) }; })()`);
    ok('分段在上，输入与动作在下', r.seg.b <= r.input.y && Math.abs(r.input.y + r.input.h / 2 - r.btn.y - r.btn.h / 2) < 4, r); ok('输入框够宽', r.input.w > 180, r.input.w);
  }],
  ['手机的表', { ...phone, w: 360, h: 780 }, 'lines', async ({ ev, ok }) => {
    const L = await ev(`$$('.lk-nmc b').map((e) => ({ t: e.textContent, over: e.scrollWidth > e.clientWidth + 1, fade: 'ov' in e.dataset }))`); ok('放不下的名字右缘渐隐', L.some((x) => x.over) && L.every((x) => x.over === x.fade), L);
    ok('毫秒数右对齐', new Set(await ev(`$$('.lk-qt').map((e) => Math.round(box(e).r))`)).size === 1);
  }],
  ...[['three', 3], ['four', 4], ['odd', 3]].flatMap(([n, k]) => [[360, phone], [393, phone], [1081, desk], [720, desk]].map(([w, d]) => [`额度·${n}·${w}`, { ...d, w }, `accounts&n=${n}`, async ({ ev, ok }) => {
    await sleep(1500);   // 长出来
    const c = await ev(`$$('.lk-qkt > div').map((e) => { const b = $$('b', e)[0], r = document.createRange(); r.selectNodeContents(b); const s = $$('span', e)[0]; return { n: b.textContent, x: box(e).x, nr: box(r).r, sr: Math.max(...[...s.childNodes].map((x) => { const q = document.createRange(); q.selectNodeContents(x); return box(q).r; })), sb: box(s).b, o: +getComputedStyle(e).opacity }; })`);
    ok('几项都写出来了', c.length === k && c.every((x) => x.o > .98), c); ok('读数、名称不压到旁边那一项，也不出屏幕', c.every((x, i) => Math.max(x.nr, x.sr) <= (c[i + 1]?.x ?? w - 4)), c);
    ok('字不压到下面的内容', await ev(`box($$('.lk-todo, .lk-flow')[0]).y`) >= Math.max(...c.map((x) => x.sb)) - 1, c.map((x) => x.sb));
  }])),
  ['手机的账号表', phone, 'accounts', async ({ ev, ok }) => {
    ok('账号表四行排法：两条尺寸线各占一行', await ev(`(() => { const r = $$('.lk-ur:not(.th)')[1], q = $$('.lk-qb', r).map(box); return q.length === 2 && q[1].y >= q[0].b && q[0].w > 250; })()`));
  }],
  ...[[1081, 704], [817, 704], [720, 900]].map(([w, h]) => [`分页扇·宽 ${w}`, { ...desk, w, h }, 'root', async ({ ev, g, ok }) => {
    // 页头浮在扇子上面：标和扇面都不能被它挡住
    const L = await ev(`$$('.lk-fmk').map((e) => ({ id: e.dataset.fan, ...box(e) }))`), head = await ev(`(() => { const L = $$('.lk-ttl h1 > span, .lk-ttl p > span').map((e) => { const r = document.createRange(); r.selectNodeContents(e); return box(r); }); return { r: Math.max(...L.map((b) => b.r)), b: Math.max(...L.map((b) => b.b)) }; })()`);
    ok('标不压着页名与状态', L.length === 5 && L.every((m) => m.x > head.r + 4 || m.y > head.b + 4), [head, L]);
    for (const m of L) { await g.tapSel(`.lk-fmk[data-fan="${m.id}"]`); await sleep(150); const l = await ev('window.__fan || []'); await ev('window.__fan = []'); ok(`点 ${m.id} 的标：打开它，只一次`, l.join() === m.id, l); }
    await sleep(1800); await g.hover(L[2].x + L[2].w / 2, L[2].b + 60); await sleep(450); ok('指着扇面：别家淡下去', await ev(`$$('.lk-fmk').filter((e) => +getComputedStyle(e).opacity > .9).length`) === 1); await g.hover(6, h - 6); await sleep(450); ok('移开都亮回来', await ev(`$$('.lk-fmk').every((e) => +getComputedStyle(e).opacity > .9)`));
  }]),
  ...[360, 393].map((w) => [`分页扇·${w}`, { ...phone, w }, 'root', async ({ ev, g, ok }) => {
    // 指着哪一家由位置算：滑着的时候只亮指下那一家，松手收回去
    const L = await ev(`$$('.lk-fmk').map((e) => ({ id: e.dataset.fan, ...box(e) }))`), at = await ev(`box('.lk-fan')`); ok('五家的标都在屏幕里、互不相压', L.length === 5 && L.every((m) => m.x >= 4 && m.r <= w - 4) && L.every((m, k) => !k || m.x >= L[k - 1].r - 1), L);
    const hot = () => ev(`$$('.lk-fmk').filter((e) => +getComputedStyle(e).opacity > .9).map((e) => e.dataset.fan).join()`), mid = L[1].y + 74;
    ok('平时都亮着', (await hot()).split(',').length === 5, await hot());
    const held = g.swipe({ x: 80, y: mid + 40 }, { x: w - 90, y: mid + 40 }, { ms: 900 }); await sleep(420); const mids = await hot(); await held; await sleep(500);
    const opened = async () => { const l = await ev('window.__fan || []'); await ev('window.__fan = []'); return l; };
    ok('滑着的时候只亮指下那一家', mids.split(',').length === 1, mids); const s1 = await opened(); ok('滑过一段再松手：打开松手的那一家，只一次', s1.length === 1 && s1[0] === 'studio', s1); await sleep(1600); ok('松手都亮回来', (await hot()).split(',').length === 5, await hot());
    await g.tapSel('.lk-fmk[data-fan="codex"]'); await sleep(200); const s2 = await opened(); ok('点标：只打开一次', s2.join() === 'codex', s2); await sleep(1600);
    await g.tap(w / 2, L[2].b + 50); await sleep(200); const s3 = await opened(); ok('点扇面：打开那一家，只一次', s3.join() === 'agy', s3); await sleep(1600);
    await g.tap(at.x + 24, at.y + at.h - 30); await sleep(200); const s4 = await opened(); ok('点扇子外面的空处：不打开', !s4.length, s4);
    await g.swipe({ x: w / 2, y: L[2].b + 110 }, { x: w / 2 + 3, y: L[2].b + 10 }, { ms: 260 }); await sleep(400); const s5 = await opened(); ok('在扇面上竖着滑：不打开', !s5.length, s5);
    ok('画面上不写字', await ev(`$$('.lk-fan')[0].innerText.trim() === ''`)); ok('不撑宽页面', await ev(`$$('.lk-scroll')[0].scrollWidth <= innerWidth`), at);
  }]),
  ['触屏的滑块', phone, 'rows', async ({ ev, g, ok }) => {
    await ev(`$$('.lk-sld')[0].scrollIntoView({ block: 'center' })`); await sleep(200);
    const now = () => ev(`$$('.lk-sld')[0].ariaValueNow`), c = await ev(`box($$('.lk-sld')[0])`), y = c.y + c.h / 2, was = await now();
    await g.tap(c.x + c.w * .1, y); await sleep(250); ok('点轨道不改值', await now() === was, await now());
    await g.swipe({ x: c.x + c.w * .2, y }, { x: c.x + c.w * .2 + 2, y: y - 120 }, { ms: 220 }); await sleep(400); ok('竖着滑不改值', await now() === was, await now());
    const d = await ev(`box($$('.lk-sld')[0])`); await g.swipe({ x: d.x + d.w * .3, y: d.y + d.h / 2 }, { x: d.x + d.w * .3 + 50, y: d.y + d.h / 2 }, { ms: 260 }); await sleep(400); ok('横着拖才改，从原来的值接着走', +await now() > +was && +await now() < 100, [was, await now()]);
  }],
  ['手机的概况', phone, 'overview', async ({ ev, ok }) => {
    ok('没有给点按的对话标不是按钮', await ev(`$$('.lk-wk').length > 0 && $$('.lk-wk').every((e) => e.tagName !== 'BUTTON' && !!e.getAttribute('aria-label'))`));
    const s = await ev(`$$('.lk-wk').map((e) => { const c = getComputedStyle(e, '::after'); return [box(e).w - parseFloat(c.left) - parseFloat(c.right), box(e).h - parseFloat(c.top) - parseFloat(c.bottom)].map(Math.round); })`); ok('可点区不小于 44', s.every(([w, h]) => w >= 44 && h >= 44), s);
  }],
];

const stamp = Date.now(), fails = []; let server = null, tmp = '', live = null;
const bye = setTimeout(() => { console.error('9 分钟到点，退出'); shut().finally(() => process.exit(3)); }, 9 * 60_000); bye.unref();
async function shut() { try { await live?.close(); } catch {} live = null; try { await server?.close(); } catch {} server = null; if (tmp) try { rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }); } catch {} }
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => shut().finally(() => process.exit(130)));
async function boot() {
  if (a.url) return String(a.url);
  tmp = mkdtempSync(path.join(tmpdir(), 'look-qa-')); process.env.STUDIO_QA_VITE_CACHE = path.join(tmp, 'vite'); process.chdir(WEB);
  // 工作树里的 node_modules 是指回主目录的联接，vite 按真实路径核对能不能读
  const allow = ['node_modules', '../node_modules'].flatMap((r) => { try { return [realpathSync(path.join(WEB, r))]; } catch { return []; } });
  const { createServer } = await import('vite');
  server = await createServer({ configFile: path.join(WEB, 'scripts/studio-qa/vite.qa.mjs'), root: WEB, clearScreen: false, logLevel: 'silent', server: { port: 0, host: '127.0.0.1', open: false, hmr: false, watch: null, fs: { allow } } });
  await server.listen(); return `http://127.0.0.1:${server.httpServer.address().port}/`;
}
try {
  const url = await boot(); if (shots) mkdirSync(shots, { recursive: true });
  let warm = false;
  for (const [name, cfg, page, run] of CASES) {
    if (only && ![...only].some((s) => name.includes(s))) continue;
    live = await newSession({ ...cfg, id: name }); const { pg, g } = live, ev = (s) => pg.eval(s), bad = [];
    const ok = (what, pass, got) => { console.log(`  ${pass ? '过' : '不过'}　${what}${pass || got === undefined ? '' : '　实际：' + JSON.stringify(got)}`); if (!pass) bad.push(what); };
    const wait = async (expr, ms = 8000) => { const t0 = Date.now(); while (!(await ev(expr))) { if (Date.now() - t0 > ms) throw new Error('等不到 ' + expr); await sleep(60); } };
    console.log(`${name}（${cfg.w}×${cfg.h}）`);
    try {
      await pg.send('Page.navigate', { url: url + '?look=' + page + '&light' });
      await wait(`!!document.querySelector('.look .lk-h1, .look .lk-h2')`, warm ? 20000 : 90000); warm = true; await ev(LIB); await sleep(600);
      await run({ ev, g, pg, ok, wait });
      const err = pg.logs.filter((l) => !/favicon|Failed to load resource|WebSocket/.test(l.text)); ok('控制台没有报错', !err.length, err.slice(0, 3));
    } catch (e) { ok('走得完', false, e.message); }
    if (shots) try { const { data } = await pg.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(path.join(shots, name + '.png'), Buffer.from(data, 'base64')); } catch {}
    await live.close(); live = null; if (bad.length) fails.push(`${name}：${bad.join('；')}`);
  }
} finally { await shut(); clearTimeout(bye); }
console.log(fails.length ? `\n${fails.length} 组不过：\n` + fails.join('\n') : `\n全部通过，用时 ${Math.round((Date.now() - stamp) / 1000)} 秒`);
process.exit(fails.length ? 1 : 0);
