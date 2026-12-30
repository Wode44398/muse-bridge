// 外壳演练的每一条：{ id, title, on: 档, as?: 身份, run(T, ok) }。对着施工单附录 D「外壳」一张表和 B2b「做完」写的。
// 写法：做一个动作，看画面、返回栈、本机存储。别去读组件里的状态，那样测不出「状态对了但画面没跟上」。
import { sleep } from './session.mjs';
import { fixtures } from './fixtures.mjs';
import { PAGES } from '../../../src/settings/manifest/index.js';

/** 拿来当例子的一页「还没搬的」：排在最后几批的在前面。都搬完了就是空串，用它的几条跟着没有 */
const LEGACY = ['shared/collab', 'agents/studio', 'device/server', 'tail/about'].find((id) => PAGES.some((p) => p.id === id && p.legacy)) || '';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const SETTINGS = (n) => n === 'settings';

/** 用新版打开设置，停在某一页 */
async function fresh(T, address = null, q = '') {
  await T.ev(`localStorage.setItem('bridge-settings-shell', 'new')`);
  await T.load(q);
  await T.open(address);
}
const host = (T) => T.ev('__settingsQa.host.show');
const ui = (T, k) => T.ev(`__settingsQa.ui[${JSON.stringify(k)}]`);
const layers = async (T) => (await T.trace()).filter((n) => n.startsWith('settings'));
/** 设置关干净了：没有残留的返回层，主页的壁纸恢复播放 */
async function closed(T, ok, how) {
  await T.until('!__settingsQa.ui.settingsOpen', '设置关掉', 3000).catch(() => {});
  await sleep(120);
  const left = await T.trace();
  ok(`${how}：设置关掉，返回栈里没有残留，主页不再停帧`, !(await ui(T, 'settingsOpen')) && !left.some((n) => n.startsWith('settings')) && !(await ui(T, 'homeCovered')) && !(await T.count('.ss, .settings.ios, .sd')), left);
}
/** 旧外壳此刻停在哪：手机版是顶栏标题，桌面版是右栏标题；服务器管理盖着时写它的页 */
const oldAt = (T) => T.ev(`(() => { const q = (s) => document.querySelector(s)?.textContent?.replace(/\\s+/g, ' ').trim() || ''; return { phone: q('.settings.ios .panel > .pg.top .bar-title') || q('.settings.ios .detail .pg.top .crumb span'), desk: q('.sd .htitle'), sheet: q('.settings.ios [role="dialog"] h2, .settings.ios .sheet h2') }; })()`);
const edge = (T, dx, { y = 420, from = 6, ms = 200 } = {}) => T.g.swipe({ x: from, y }, { x: from + dx, y }, { ms, steps: 12 });
const search = async (T, s) => { await T.tap('.ss .lk-srch input'); await T.key('ctrl+a'); await T.type(s); await sleep(120); };
const RES = ':is(.ss .side .res, .ss [data-layer="search"])';   // 搜索结果：手机在根页里，宽屏盖在右栏上
const hits = (T) => T.ev(`[...document.querySelectorAll('${RES} .lk-it .lk-lt')].filter(__q.seen).map(__q.name)`);
const lit = (T) => T.ev(`document.querySelector('.ss .side [aria-current="page"] .lk-nl')?.textContent.trim() ?? ''`);
const row = (id) => `.ss .pg.top [data-row="${id}"]`;
const sampler = async (T, address = 'dev/rows') => { await fresh(T, 'device/general'); await T.ev('__settingsQa.sampler()'); await T.open(address); };
/** 旧外壳的源码：选了它的人才下载 */
const OLD_SRC = /\/(components\/Settings\.svelte|components\/admin\/ServerAdmin|desktop\/settings\/SettingsDesktop)/;
const OLD_URLS = ['*settings/oldShell.js*'];
const useOld = (T) => T.ev(`localStorage.setItem('bridge-settings-shell', 'old')`);
const chosen = (T) => T.ev(`localStorage.getItem('bridge-settings-shell')`);
const goBack = (T) => T.tap(`${row('general.oldShell')} .lk-tb`);   // 「关于」页底的「旧版设置 › 返回」
const CLAUDE = 'POST /api/claude/settings';
const res = (T, id) => T.text(`${row(id)} .lk-ms.show`);
const on = (T, id) => T.ev(`document.querySelector(${JSON.stringify(row(id) + ' [role="switch"]')})?.getAttribute('aria-checked')`);
/** 旧外壳进场走完了再点：半路上按钮还在动，点下去落不到它身上 */
const oldStill = (T, sel) => T.until(`(() => { const e = document.querySelector('${sel}'); return e && !e.getAnimations({ subtree: true }).some((a) => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity); })()`, '旧外壳停稳');
/** 当作刚为构建过期刷新过一次：分块取不到时不再整页刷新，看得到失败以后的样子 */
const noReload = (T) => T.ev(`sessionStorage.setItem('bridge-stale-reload', String(Date.now()))`);
const alertBox = (T) => T.count('[role="alertdialog"]');

/* 分页扇变成额度：几家的号池用拨测的夹具，画面逐帧记下来看 */
const pools = async (T) => { for (const f of fixtures()) if (/^b[78]-/.test(f.name)) for (const [at, r] of Object.entries(f.replies)) T.wire.on(at, { body: r.body }); };
const fanned = async (T) => { await T.until(`document.querySelector('.ss .lk-fmk[data-fan="claude"]')`, '分页扇'); await sleep(2200); };   // 自己打开、墨退到位
const tapFan = (id) => `document.querySelector('.ss .lk-fmk[data-fan="${id}"]').click()`;
/** 做一个动作，逐帧记到停稳：fly 正在变；y 水面线；wl 看得见几条线；leaf、mark 点中的那一家的扇面与标各由几处画着；tx 有没有横着推 */
const film = (T, act) => T.ev(`(async () => { const out = [], vis = (e) => { let o = 1; for (let x = e; x && !x.matches?.('.ss'); x = x.parentElement) { const c = getComputedStyle(x); if (c.visibility === 'hidden' || c.display === 'none') return 0; o *= +c.opacity; } return o; };
  const look = () => { const pg = document.querySelector('.ss .pg.fly'), id = pg?.querySelector('.lk-mk') && pg.dataset.layer, wide = !!document.querySelector('.ss.split'), sky = wide ? document.querySelector('.ss .stage > .lk-sky') : [...document.querySelectorAll('.ss .lk-sky')].findLast((e) => vis(e) > .5);
    const seat = [...document.querySelectorAll('.ss .lk-fan:not(.lk-qk) svg > g > g')].filter((g) => +g.getAttribute('opacity') > .97).length;
    out.push({ fly: !!pg, y: sky ? Math.round(sky.getBoundingClientRect().bottom) : -1, wl: [...document.querySelectorAll('.ss .lk-wl')].filter((e) => vis(e) > .5).length, q: document.querySelectorAll('.ss .pg.fly .lk-qk svg > g').length, mark: pg ? [...pg.querySelectorAll('.lk-hd .lk-mk')].filter((e) => e.offsetWidth && vis(e) > .9).length : -1, seat, tx: !!pg && /translateX/.test(pg.style.transform) }); };
  ${act}; let still = 0; for (let i = 0; i < 180 && still < 12; i++) { await new Promise((r) => requestAnimationFrame(r)); look(); const [a, b] = out.slice(-2); still = i > 8 && !out.at(-1).fly && a && b && a.y === b.y ? still + 1 : 0; } return out; })()`, { timeout: 20_000 });
const bad = (f) => f.fly && (f.tx || f.wl > 1 || f.mark > 1);
const smooth = (L) => L.some((f) => f.fly) && !L.some(bad), odd = (L) => L.map((f, i) => [i, f]).filter(([, f]) => bad(f)).slice(0, 4);
const oneWay = (L) => { const d = L.slice(1).map((f, i) => f.y - L[i].y).filter((x) => Math.abs(x) > 1); return d.every((x) => Math.sign(x) === Math.sign(d[0]) && Math.abs(x) <= 60); };
const bars = (T) => T.ev(`document.querySelectorAll('.ss .pg.top .lk-qkt > div').length`);   // 每一格自己没有高度，count() 会当成看不见
/** T.still 看的是横着挪没挪，这一段原地变，要另外等它走完 */
const flown = async (T) => { await sleep(60); await T.until(`!document.querySelector('.ss .pg.fly')`, '扇面与额度之间变完', 4000); await T.still(); };
/** 演完了：没有还在变的层，也没有把透明度、位移留在元素上 */
const tidy = (T) => T.ev(`!document.querySelector('.ss .pg.fly') && ![...document.querySelectorAll('.ss .lk-hd, .ss .lk-hd .lk-mk, .ss .lk-hd .lk-h1 > span, .ss .lk-hd p, .ss .lk-flow > *, .ss .grps > section, .ss .grps > section > *, .ss .lk-float.dock')].some((e) => /opacity|transform/.test(e.getAttribute('style') || ''))`);

export const CASES = [
  /* —— 手机 —— */
  { id: 'default-new', on: 'phone', title: '没选过的人看到新版，旧版不下载；切回旧版记得住，再切过来',
    async run(T, ok) {
      await T.load(''); await sleep(2500);   // 空闲时该取的都取过了
      await T.open(null);
      ok('缺省打开新外壳，同一层设置', await host(T) === 'new' && same(await layers(T), ['settings']), await T.trace());
      ok('没有下载旧外壳', !T.files.some((f) => OLD_SRC.test(f)), T.files.filter((f) => OLD_SRC.test(f)));
      await T.open('tail/about'); await goBack(T);
      await T.until(`document.querySelector('.settings.ios')`, '旧外壳', 20_000);
      ok('「返回旧版设置」换成旧外壳，记下来，只有一层设置', await host(T) === 'old' && await chosen(T) === 'old' && !(await T.count('.ss')) && (await T.trace()).filter(SETTINGS).length === 1, await T.trace());
      await T.load(''); await T.ev('__settingsQa.open(null)'); await T.until(`document.querySelector('.settings.ios')`, '旧外壳', 20_000);
      ok('选过旧版的人，重新打开应用仍是旧版', await host(T) === 'old' && !(await T.count('.ss')));
      await T.ev(`__settingsQa.open('about')`); await sleep(400);
      ok('旧「关于」页底有「使用新版设置」', await T.has('.settings.ios .r', '使用新版设置'));
      await T.tap('.settings.ios .r', '使用新版设置'); await T.still();
      ok('点了换成新外壳，返回栈里只有一层设置', await host(T) === 'new' && await chosen(T) === 'new' && !(await T.count('.settings.ios')) && same(await layers(T), ['settings']), await T.trace());
      for (let i = 0; i < 6; i++) { await T.ev(`__settingsQa.choose('${i % 2 ? 'old' : 'new'}')`); await sleep(i * 25); }
      await sleep(700);
      ok('来回快切六下：最后停在旧版，一套外壳、一层设置', await host(T) === 'old' && await T.count('.settings.ios') === 1 && !(await T.count('.ss')) && (await T.trace()).filter(SETTINGS).length === 1, await T.trace());
      await sleep(700); await T.back();
      await closed(T, ok, '返回');
    } },
  { id: 'agent-open', on: 'phone', title: 'agent 带人打开设置：回执说得出停在哪；服务器管理的老入口落到「服务器」各页',
    async run(T, ok) {
      await T.load('');
      const go = async (name) => { await T.ev(`__settingsQa.open(${JSON.stringify(name)})`); return T.ev('__settingsQa.landed()'); };
      const at = async (name, want) => { const g = await go(name); ok(`${name} → ${want}`, g?.at === want && !!g.title, g); };
      await at('device/notify', 'device/notify'); await at('devices', 'me/devices'); await at('me/account#usage', 'me/account#usage'); await at('root', 'root');
      await at('server/network', 'server/network'); await at('server/data', 'server/overview');
      ok('认不得的名字说得出来', !(await T.ev(`__settingsQa.knows('no-such')`)) && await T.ev(`__settingsQa.knows('agent-api') && __settingsQa.knows('server/health')`));
      for (const [args, want] of [[[], 'server/overview'], [['control', 'lines'], 'server/network'], [['users'], 'server/members'], [['sessions'], 'server/activity#sessions'], [['accounts'], 'agents/claude/accounts']]) {
        await T.ev(`__settingsQa.admin(...${JSON.stringify(args)})`); const g = await T.ev('__settingsQa.landed()');
        ok(`服务器管理 ${args.join(' › ') || '（从头进）'} → ${want}`, g?.at === want && !(await ui(T, 'serverAdminOpen')) && await host(T) === 'new', g);
      }
      await T.ev(`__settingsQa.ui.settingsOpen = false`); await sleep(200); await T.ev(`__settingsQa.admin('devices')`); await T.still();
      ok('设置关着时也一样：打开设置，停在那一页', await T.title() === '全部成员设备' && !(await T.count('.sa-root')), await T.title());
      await useOld(T); await T.load('');
      for (const [name, want] of [['device/notify', 'device/notify'], ['devices', 'me/devices'], ['agents/claude/prompt', 'root'], ['no-such', 'root']]) { const g = await go(name); ok(`用着旧版：${name} → ${want}`, g?.at === want && await host(T) === 'old', g); }
      await T.ev(`__settingsQa.admin('users')`); await T.until(`document.querySelector('.sa-root')`, '服务器管理', 8000);
      ok('用着旧版：照旧叠上服务器管理', await T.ev('__settingsQa.sa.page') === 'users' && await host(T) === 'old');
    } },
  { id: 'push-back', on: 'phone', title: '推入、返回、关闭；转场中不接新的推入；主页停帧',
    async run(T, ok) {
      await fresh(T);
      ok('打开就是根页', await T.title() === '设置');
      ok('根页不溢出', !(await T.ev('__q.overflow()')).length, await T.ev('__q.overflow()'));
      await T.until('__settingsQa.ui.homeCovered', '停帧', 2000).catch(() => {});
      ok('盖住主页后主页停帧', await ui(T, 'homeCovered') === true);
      await T.shot('root');
      const pop0 = await ui(T, 'homePop');
      const c = await T.g.center('.ss .side .lk-nr', { text: '通知' }), d = await T.g.center('.ss .side .lk-nr', { text: '通用' });
      await T.g.tap(c.x, c.y); await sleep(60); await T.g.tap(d.x, d.y); await T.still();
      ok('推入中再点别的不理会', await T.title() === '通知' && await T.count('.ss .pg') === 1);
      ok('返回层仍只有一层', same(await layers(T), ['settings']), await T.trace());
      await T.tap('.ss .pg.top .lk-bkb', undefined); await T.still();
      ok('左上角返回退到根页', await T.title() === '设置' && !(await T.count('.ss .pg')));
      await T.tap('.ss .side .lk-nr', '通用'); await T.still();
      await T.back(); await T.still();
      ok('系统返回退到根页', await T.title() === '设置');
      await T.tap('.ss .side .lk-nr', '通用'); await T.still();
      await T.back(); await T.still();
      await T.tap('.ss .side .lk-nr', '通用'); await sleep(90); await T.back(); await T.still();
      ok('推进来的半路上按返回：折回去', await T.title() === '设置' && !(await T.count('.ss .pg')));
      await T.ev('__settingsQa.sampler()'); await T.open('dev/sub'); await T.back(); await sleep(40); await T.back(); await T.still();
      ok('连按两下返回：退两层，不多不少', await T.title() === '设置' && await ui(T, 'settingsOpen'), await T.title());
      await T.tap('.ss .side .lk-nr', '通用'); await T.still();
      await T.popstate(); await T.still();
      ok('浏览器后退一样', await T.title() === '设置' && await ui(T, 'settingsOpen'));
      await T.popstate();
      await closed(T, ok, '在根页上返回');
      ok('计了一次 homePop', await ui(T, 'homePop') === pop0 + 1);
    } },
  { id: 'edge-swipe', on: 'phone', title: '左缘右滑：跟手、够远才退、半路松手弹回，之后一小会儿的系统返回不算',
    async run(T, ok) {
      await fresh(T, 'device/notify');
      await edge(T, 60, { ms: 500 }); await sleep(600);
      ok('滑一点就松手：弹回原处', await T.title() === '通知');
      await edge(T, 260);
      ok('手势刚结束时的系统返回不理会（同一下划动触发的）', await T.back() === true);
      await T.still();
      ok('滑够远退一页，只退一页', await T.title() === '设置' && await ui(T, 'settingsOpen'));
      await sleep(700);
      await T.open('device/notify'); await sleep(700);
      await edge(T, 260, { from: 120 }); await sleep(500);
      ok('不是从左缘起手的不接管', await T.title() === '通知');
      // 左缘那一条不能盖住内容：竖着滑照样滚，点按照样落到行上
      const y = () => T.ev(`Math.round((document.querySelector('.ss .pg.top .scroll') || document.querySelector('.ss .side .scroll')).scrollTop)`);
      await T.g.swipe({ x: 12, y: 600 }, { x: 14, y: 330 }, { ms: 250, steps: 12 }); await sleep(500); ok('从左缘起手竖着滑：页面照样滚', await y() > 80, await y());
      await T.back(); await T.still(); await sleep(700);
      await T.g.swipe({ x: 12, y: 600 }, { x: 12, y: 400 }, { ms: 250, steps: 12 }); await sleep(600); ok('根页上也一样', await y() > 60, await y());
      const line = await T.ev(`(() => { const e = [...document.querySelectorAll('.ss .side .lk-nr')].find((x) => x.textContent.includes('通用')); e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return b.top + b.height / 2; })()`);
      await T.g.tap(14, line); await T.still(); ok('点行的最左边：进到那一页', await T.title() === '通用', await T.title());
      await T.back(); await T.still(); await sleep(700);
      await edge(T, 280);
      await closed(T, ok, '根页上左缘右滑');
    } },
  { id: 'fan', on: 'phone', title: '点分页扇进一家：扇面变成额度；返回、左缘拖、半路掉头、退到一半点别家，都接得上',
    async run(T, ok) {
      await pools(T); await fresh(T); await fanned(T);
      ok('打开之前没有额度，首页有扇子', !(await T.count('.ss .lk-qk')) && await T.count('.ss .lk-fmk') >= 3);
      const inn = await film(T, tapFan('claude'));
      ok('进到那一家，额度写出来了', await T.title() === 'Claude Code' && (await T.ev(`[...document.querySelectorAll('.ss .pg.top .lk-qkt > div')].map((e) => e.getAttribute('aria-label')).join()`)).startsWith('本周剩余'), await T.ev(`document.querySelector('.ss .pg.top .lk-qkt')?.textContent`));
      ok('一路没有横着推，没有哪一帧缺了、多了那两片扇面或标', smooth(inn), odd(inn)); ok('水面线只往一个方向走，一帧不超过 60', oneWay(inn), inn.map((f) => f.y));
      ok('到位以后收拾干净：不透明、没有留下内联样式', await tidy(T)); await T.shot('fan-in');
      const out = await film(T, `document.querySelector('.ss .pg.top .lk-bkb').click()`);
      ok('返回：收回成扇子，停在根页', await T.title() === '设置' && !(await T.count('.ss .pg')) && smooth(out) && oneWay(out), [odd(out), out.map((f) => f.y)]);
      ok('根页还原：各节、搜索框、标都看得见', await tidy(T) && await T.ev(`[...document.querySelectorAll('.ss .side section, .ss .side .lk-fmk, .ss .side .lk-float.dock')].every((e) => +getComputedStyle(e).opacity > .98)`));
      // 半路按返回，再点同一家：从当前的样子掉头，不多开一层
      await T.ev(tapFan('claude')); await sleep(130); await T.back(); await sleep(70); const turn = await film(T, tapFan('claude'));
      ok('退到一半又点同一家：掉头回去，只有一层', await T.title() === 'Claude Code' && await T.count('.ss .pg') === 1 && smooth(turn), odd(turn));
      await T.ev(`document.querySelector('.ss .pg.top .lk-bkb').click()`); await sleep(110); await T.ev(tapFan('agy')); await T.until(`document.querySelector('.ss .pg.top h1')?.textContent.includes('Antigravity')`, '后点的那一家'); await flown(T);
      ok('退到一半点另一家：进的是后点的，只有一层', await T.title() === 'Antigravity' && await T.count('.ss .pg') === 1 && await bars(T) === 4, await T.title());
      const hit = await T.ev(`(async () => { document.querySelector('.ss .pg.top .lk-bkb').click(); await new Promise((r) => setTimeout(r, 900)); ${tapFan('claude')}; await new Promise((r) => setTimeout(r, 50)); const at = [[60, 420], [200, 500], [340, 560], [340, 130]].map(([x, y]) => document.elementFromPoint(x, y)); const back = document.elementFromPoint(38, 70); return [at.some((e) => e?.closest('.lk-scroll :is(button, a, .lk-it)')), !!back?.closest('.lk-bkb')]; })()`); ok('刚点进去、正文还没显出来时点不到它，返回钮点得到', same(hit, [false, true]), hit); await flown(T);
      await T.ev(`document.querySelector('.ss .pg.top .lk-bkb').click()`); await flown(T); await T.ev(tapFan('agy')); await flown(T);
      await sleep(700); await edge(T, 60, { ms: 500 }); await flown(T); ok('左缘拖一点松手：弹回额度', await T.title() === 'Antigravity' && await tidy(T));
      await edge(T, 280); await flown(T); ok('拖够远：退回扇子，只退一页', await T.title() === '设置' && await ui(T, 'settingsOpen') && await tidy(T)); await sleep(700);
      await film(T, tapFan('claude')); await T.ev(`document.querySelector('.ss .pg.top .scroll').scrollTop = 400`); await sleep(200); await T.back(); await flown(T);
      ok('滚到下面再返回：照样回到扇子，不留东西', await T.title() === '设置' && await tidy(T));
      await T.tap('.ss .side .lk-nr', '通用'); await sleep(140); ok('点普通的行照旧横着推', await T.ev(`/translateX/.test(document.querySelector('.ss .pg.top').style.transform)`)); await T.still(); await T.back(); await T.still();
    } },
  { id: 'fan-calm', on: 'phone', title: '系统开了「减少动态效果」：点分页扇直接到，不演', reducedMotion: true,
    async run(T, ok) {
      await T.pg.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      try { await pools(T); await fresh(T); await fanned(T); const L = await film(T, tapFan('claude')); ok('没有中间的样子', !L.some((f) => f.fly) && await T.title() === 'Claude Code' && await bars(T) === 3, L.length); await T.back(); await T.still(); ok('返回也直接到', await T.title() === '设置' && await tidy(T)); }
      finally { await T.pg.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: '' }] }); }
    } },
  { id: 'scroll-title', on: 'phone', title: '往下滚，返回钮向右长开写上页名',
    async run(T, ok) {
      await fresh(T, 'device/notify');
      const small = () => T.ev(`(() => { const b = document.querySelector('.ss .pg.top .lk-bkb'); return b.offsetWidth > 60 && +getComputedStyle(b.querySelector('.lk-bkt')).opacity > .95 ? b.textContent.trim() : ''; })()`);
      ok('在顶上时返回是一枚圆钮', await small() === '');
      await T.ev(`document.querySelector('.ss .pg.top .scroll').scrollTop = 140`); await sleep(700);
      ok('页名滚走之后长开，写着页名', await small() === '通知', await small());
      await T.shot('scrolled');
    } },
  { id: 'pick-page', on: 'phone', title: '触屏的选择推入一页，选中即试听、留在原处；返回先退它',
    async run(T, ok) {
      await fresh(T, 'device/notify');
      await T.tap(`${row('notify.tone')} .lk-hb`); await T.still();
      ok('推入「提示音」', await T.title() === '提示音');
      await T.tap('.ss .pg.top .lk-pkl [role="radio"]', '水滴'); await sleep(200);
      ok('选了留在这一页，勾跟过去', await T.title() === '提示音' && (await T.text('.ss .pg.top .lk-pkl [aria-checked="true"] .lk-lt')) === '水滴');
      await T.shot('pick');
      await T.back(); await T.still();
      ok('返回到通知页，值已经换了', await T.title() === '通知' && (await T.text(row('notify.tone'))).includes('水滴'));
    } },
  { id: 'keyboard', on: 'phone', title: 'Esc 一次退一层，和返回同一条路；文本框里有字先失焦',
    async run(T, ok) {
      await sampler(T);
      await T.tap(`${row('demo.name')} input`); await T.key('escape'); await sleep(150);
      ok('文本框里按 Esc：只离开输入框', await T.title() === '样例' && await T.ev(`document.activeElement?.tagName`) !== 'INPUT');
      await T.open('dev/draft'); await T.tap('.ss .pg.top textarea'); await T.type('写了一半的字'); await T.key('escape'); await T.still();
      ok('自己不接 Esc 的输入框里写着字：第一下只离开输入框，字还在', await T.title() === '草稿跟着组件走' && await T.ev(`document.activeElement?.tagName`) !== 'TEXTAREA' && await T.ev(`document.querySelector('.ss .pg.top textarea').value`) === '写了一半的字');
      await T.key('escape'); await sleep(300);
      ok('第二下退页，先问', await T.has('.ss .lk-pop', '保存更改？')); await T.tap('.ss .lk-pop .lk-btn', '放弃'); await T.still();
      await T.open('dev/rows');
      await T.tap(`${row('demo.on')} [role="switch"]`); await T.key('escape'); await T.still();
      ok('没在输入时按 Esc：退一层', await T.title() !== '样例');
      await T.open(null);
      while ((await T.title()) !== '设置') { await T.key('escape'); await T.still(); }
      await search(T, '通知');
      await T.key('escape'); await sleep(150);
      ok('搜索框里按 Esc：退出搜索，不关设置', !(await T.ev(`document.querySelector('.ss .lk-srch input').value`)) && await ui(T, 'settingsOpen'));
      await T.key('escape');
      await closed(T, ok, '根页上按 Esc');
    } },
  { id: 'search', on: 'phone', title: '搜索：中英文、旧名字、多个词；结果直接能改；进去再回来还在；清除、没有结果',
    async run(T, ok) {
      await fresh(T);
      await search(T, '横幅');
      ok('结果就是那一行，带路径', (await hits(T))[0] === '横幅' && (await T.text('.ss .side .res .lk-pth')).includes('通知'), await hits(T));
      const was = await T.ev(`document.querySelector('.ss .side [data-row="notify.inApp"] [role="switch"]').getAttribute('aria-checked')`);
      await T.tap('.ss .side [data-row="notify.inApp"] [role="switch"]'); await sleep(300);
      ok('在结果里直接改，写进本机', was === 'true' && (await T.ev(`JSON.parse(localStorage.getItem('bridge-msg-notify')).inApp`)) === false);
      await T.shot('search');
      await T.tap('.ss .side .res .lk-pth'); await T.still();
      ok('点路径进到那一页并高亮那一行', await T.title() === '通知' && await T.count(`${row('notify.inApp')}[data-hit]`) === 1, [await T.title(), await T.count('[data-hit]')]);
      await T.back(); await T.still();
      ok('返回：搜索词和结果还在', (await hits(T))[0] === '横幅');
      await T.back(); await sleep(200);
      ok('再返回：先退出搜索，不关设置', await ui(T, 'settingsOpen') && await T.title() === '设置');
      await search(T, 'notification'); ok('英文搜得到', (await hits(T)).includes('通知'), await hits(T));
      await search(T, '通知 声音'); ok('几个词都要对上', (await hits(T)).includes('声音') && !(await hits(T)).includes('语言'), await hits(T));
      await search(T, '服务器管理'); ok('旧名字搜得到新位置', (await hits(T)).includes('概况'), await hits(T));
      const unmoved = (await T.plan('pages')).find((p) => p.legacy && p.state && !p.arg && !p.go);   // 全搬完就没有了
      if (unmoved) { await search(T, unmoved.title); ok(`没搬的页（${unmoved.title}）标着「旧版」`, await T.has(`${RES} .lk-it em`, '旧版'), await hits(T)); }
      await search(T, '这个词不会有'); ok('没有结果时说明', (await T.text('.ss .side .res .lk-none')) === '没有匹配的设置');
      await T.shot('search-none');
      await T.tap('.ss .side .lk-clr'); await sleep(120);
      ok('清除后回到分组', await T.has('.ss .side .lk-nr', '通用') && await T.title() === '设置' && !(await hits(T)).length);
      // 滚着列表去搜是最常见的走法：搜索框一直在底部
      const box = '.ss .side .scroll', at = () => T.ev(`Math.round(document.querySelector('${box}').scrollTop)`), first = () => T.ev(`Math.round(document.querySelector('${RES} .lk-h2').getBoundingClientRect().top)`);
      await T.ev(`document.querySelector('${box}').scrollTop = 420`); await sleep(120); const from = await at();
      await search(T, '通'); ok('滚下去以后搜：结果从头看起，第一个节名在页名下面', await at() === 0 && await first() > 90, [from, await at(), await first()]);
      await T.ev(`document.querySelector('${box}').scrollTop = 200`); await sleep(120); await search(T, '通知'); ok('换一个词也从头看起', await at() === 0, await at());
      await T.tap('.ss .side .lk-clr'); await sleep(150); ok('清空以后回到原来滚到的地方', from > 200 && await at() === from, [from, await at()]);
    } },
  { id: 'direct', on: 'phone', title: '直达：新地址、对象、旧名字、认不得的；目标行摆到眼前并亮两下；开着时再直达',
    async run(T, ok) {
      await fresh(T, 'device/notify@notify.test');
      ok('到那一行', await T.count(`${row('notify.test')}[data-hit]`) === 1);
      ok('那一行在视野里', await T.ev(`(() => { const b = document.querySelector('${row('notify.test')}').getBoundingClientRect(); return b.top > 60 && b.bottom < innerHeight; })()`));
      await T.ev(`__settingsQa.open({ page: 'device/general', row: 'general.lang' })`); await T.still();
      ok('开着时再直达（对象写法）', await T.title() === '通用' && await T.count(`${row('general.lang')}[data-hit]`) === 1);
      await T.open('notifications'); ok('旧名字', await T.title() === '通知');
      await T.back(); await T.still(); ok('直达后返回：退到根页', await T.title() === '设置');
      // 高亮目标只用一回
      const top = () => T.ev(`Math.round(document.querySelector('.ss .pg.top .scroll').scrollTop)`), lit2 = () => T.count('.ss .pg.top [data-hit]');
      await T.resize(393, 560);
      await T.open('device/notify@notify.test'); await sleep(4600);
      await T.ev(`document.querySelector('.ss .pg.top .scroll').scrollTop = 0`); await sleep(100);
            await T.ev(`document.querySelector('${row('notify.tone')} .lk-hb').click()`); await T.still();
      const was = 0; await T.back(); await T.still(); await sleep(300);
      ok('从选择页返回：不再滚过去，也不再亮', await top() <= was + 60 && !(await lit2()), await top());
      await T.back(); await T.still(); await T.tap('.ss .side .lk-nr', '通知'); await T.still(); await sleep(300);
      ok('隔一会儿从根页再进来：停在页顶', await top() === 0 && !(await lit2()), await top());
      await T.resize(393, 800); await T.back(); await T.still();
      await T.open('no-such-page'); ok('认不得的名字停在根页', await T.title() === '设置' && await host(T) === 'new');
      await T.open('device/none@x'); ok('认不得的地址停在根页', await T.title() === '设置' && await host(T) === 'new');
    } },
  { id: 'legacy', on: 'phone', title: '还没搬的页：从根页、搜索、直达三条路都打开旧版对应的那一页', run: legacyPages },
  { id: 'old-shell', on: 'phone', title: '用旧外壳时，每个新地址都落到对应的旧页', run: oldAddresses },
  { id: 'narrow-words', on: 'phone', title: '窄屏写得全：浏览器拒绝通知时怎么解除、英文的不合格原因与保存失败的原因',
    async run(T, ok) {
      const shown = (sel) => T.ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return e && { t: e.textContent, all: e.scrollWidth <= e.clientWidth + 1 && e.scrollHeight <= e.clientHeight + 1 }; })()`);
      await fresh(T); await T.ev(`Object.defineProperty(Notification, 'permission', { get: () => 'denied', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus'))`); await T.back(); await sleep(500); await T.open('device/notify'); await sleep(200);
      const deny = await T.ev(`[...document.querySelectorAll('.ss .pg.top .lk-sb')].filter((e) => e.textContent.includes('已阻止')).map((e) => [e.textContent, e.scrollHeight <= e.clientHeight + 1 && e.scrollWidth <= e.clientWidth + 1])`);
      ok('说明折行写全', deny.length > 0 && deny.every((x) => x[1]), deny); ok('不溢出', !(await T.ev('__q.overflow()')).length, await T.ev('__q.overflow()')); await T.shot('denied');
      await T.load('lang=en'); await T.open('device/general'); await T.ev('__settingsQa.sampler()'); await T.open('dev/sub');
      await T.tap(`${row('demo.formDay')} input`); await T.type('9999'); await T.key('enter'); await sleep(600);
      const why = await shown(`${row('demo.formDay')} .lk-ms.show > span`); ok('上限写得出来', why?.all && why.t.includes('500'), why); await T.shot('en-range');
      await T.open('dev/rows@demo.fail'); await sleep(500); await T.tap(`${row('demo.fail')} [role="switch"]`); await sleep(1900);
      const no = await shown(`${row('demo.fail')} .lk-ms.show > span`); ok('保存失败的原因写得全', no?.all && no.t.length > 12, no); await T.shot('en-rejected');
      await T.ev('window.__settingsQa.ui.settingsOpen = false'); await T.load('lang=zh');
    } },
  { id: 'resize', on: 'phone', title: '折叠屏展开、合上：同一页不重挂，滚动、焦点、草稿都在，关掉不留东西',
    async run(T, ok) {
      await sampler(T, 'dev/sub');
      await T.tap(`${row('demo.form')} button`, '增加'); await sleep(100);
      await T.ev(`document.querySelector('.ss .pg.top .scroll').__mark = 1`);
      ok('有草稿，保存条出来', (await T.text('.ss .pg.top .lk-sbar > span')) === '1 项未保存的更改');
      await T.resize(752, 835); await sleep(400);
      ok('展开后是双栏，右边还是那一页，没有重挂', await T.count('.ss.split .side .lk-nr') > 3 && await T.title() === '整表保存的子页' && await T.ev(`document.querySelector('.ss .pg.top .scroll').__mark`) === 1);
      ok('草稿还在', (await T.text('.ss .pg.top .lk-sbar > span')) === '1 项未保存的更改');
      ok('不溢出', !(await T.ev('__q.overflow()')).length, await T.ev('__q.overflow()'));
      await T.shot('unfold');
      await T.resize(393, 800); await sleep(400);
      ok('合上后仍是那一页，返回还能一层层退', await T.title() === '整表保存的子页' && await T.ev(`document.querySelectorAll('.ss .pg').length`) === 2);
      await T.back(); await T.still(); ok('退到上一级', await T.title() === '样例');
      // 推入推到一半时展开
      await T.back(); await T.still();
      const c = await T.g.center('.ss .side .lk-nr', { text: '通知' }); await T.g.tap(c.x, c.y); await sleep(50);
      await T.resize(752, 835); await sleep(500);
      ok('推入到一半展开：停在那一页，不歪', await T.title() === '通知' && await T.ev(`document.querySelector('.ss .pg.top').getBoundingClientRect().right`) === 752);
      await T.resize(393, 800); await sleep(300);
      await T.back(); await T.still(); await T.back(); await sleep(300);
      ok('关设置前问草稿', await T.has('.ss .lk-pop', '保存更改？'));
      await T.tap('.ss .lk-pop .lk-btn', '放弃');
      await closed(T, ok, '放弃后');
    } },
  { id: 'resize-root', on: 'phone', title: '根页上展开、合上：搜索框不重挂、键盘不收，滚到哪都还在',
    async run(T, ok) {
      await fresh(T);
      const box = '.ss .side .scroll', at = () => T.ev(`Math.round(document.querySelector('${box}')?.scrollTop ?? -1)`), typing = () => T.ev(`document.activeElement === window.__input && window.__input.isConnected`);
      await T.ev(`document.querySelector('${box}').scrollTop = 300`); await sleep(150);
      await T.resize(800, 800); await sleep(400);
      ok('展开后左栏也停在差不多那一段', await T.count('.ss.split') === 1 && await T.ev(`document.querySelector('.ss .side .lk-scroll').scrollTop`) > 0);
      await T.resize(393, 800); await sleep(400); ok('合上：根页还在原来滚到的地方', await at() === 300, await at());
      await T.tap('.ss .side .lk-nr', '通用'); await T.still(); await T.resize(800, 800); await sleep(400); await T.resize(393, 800); await sleep(400); await T.back(); await T.still();
      ok('推入一页后展开、合上再返回：也在', await T.title() === '设置' && await at() > 100, await at());
      await search(T, '通知'); await T.ev('window.__input = document.activeElement');
      await T.resize(800, 800); await sleep(400); ok('正搜着时展开：还是那个输入框，焦点没掉，结果在右栏', await typing() && await T.title() === '搜索' && (await hits(T)).includes('通知'), await T.ev('document.activeElement?.tagName'));
      await T.resize(393, 800); await sleep(400); ok('合上也一样，结果从头看起', await typing() && (await hits(T)).includes('通知') && await at() === 0);
      await T.back(); await sleep(200); ok('返回退出搜索，回到原来滚到的地方', await at() > 100, await at());
      await T.back(); await closed(T, ok, '返回');
    } },
  { id: 'leave', on: 'phone', title: '未保存的更改：继续编辑、保存、放弃；系统返回先收询问框；左缘手势让路',
    async run(T, ok) {
      await sampler(T, 'dev/sub');
      await T.tap(`${row('demo.form')} button`, '增加');
      await T.ev(`__settingsQa.close()`); await sleep(300);
      ok('关闭时问', await T.has('.ss .lk-pop', '保存更改？'));
      ok('询问框自己登记了返回层', same(await layers(T), ['settings:dialog', 'settings']), await T.trace());
      await T.shot('leave');
      await T.g.tap(196, 160); await sleep(500);
      ok('点遮罩也是继续编辑', !(await T.count('.ss .lk-pop')) && await ui(T, 'settingsOpen'));
      await T.ev(`__settingsQa.close()`); await sleep(300);
      await T.back(); await sleep(200);
      ok('系统返回只收询问框，当作继续编辑', !(await T.has('.ss .lk-pop', '保存更改？')) && await ui(T, 'settingsOpen') && await T.has('.ss .pg.top .lk-sbar', '1 项未保存的更改'));
      await T.back(); await T.still();
      ok('在设置里换页不问，草稿留着', await T.title() === '样例' && !(await T.count('.ss .lk-pop')));
      await T.back(); await T.still(); await edge(T, 280, { y: 130 }); await sleep(600);   // 避开分页扇：它自己认横着划
      ok('有未保存的更改，根页上的左缘手势不接管', await ui(T, 'settingsOpen') && !(await T.count('.ss .lk-pop')));
      await T.back();
      await sleep(300);
      await T.tap('.ss .lk-pop .lk-btn', '保存');
      await closed(T, ok, '保存以后');
      ok('草稿确实存了', await T.ev(`__settingsQa.plan().then((m) => m.cell('demo.form').value)`) === 6);
    } },
  { id: 'leave-away', on: 'phone', title: '跟着组件走的草稿：往里走一层再回来不问；凡是会丢掉它的路都先问', run: leaveAway },
  { id: 'leave-lang', on: 'phone', title: '切换语言会整页重载：有未保存的更改先问',
    async run(T, ok) {
      await sampler(T, 'dev/sub');
      await T.tap(`${row('demo.form')} button`, '增加');
      await T.open('device/general'); await T.tap(`${row('general.lang')} button`, 'English'); await sleep(500);
      ok('先问，还没切', await T.has('.ss .lk-pop', '保存更改？') && await T.ev(`localStorage.getItem('bridge-lang')`) !== 'en');
      await T.tap('.ss .lk-pop .lk-btn', '继续编辑'); await sleep(200);
      ok('继续编辑：语言没变，草稿还在', await T.title() === '通用');
      await T.tap(`${row('general.lang')} button`, 'English'); await sleep(500); await T.tap('.ss .lk-pop .lk-btn', '放弃');
      await T.until(`localStorage.getItem('bridge-lang') === 'en' && document.documentElement.lang.startsWith('en')`, '切成英文', 20_000);
      ok('放弃后切过去', true);
    } },
  { id: 'results', on: 'phone', title: '写操作的五种结果，假回包各造一次（真的写入口、真的请求封装）', run: fiveResults },
  { id: 'confirm', on: 'phone', title: '要确认的项：先问；系统返回、取消都不改；答应了才发', run: confirmFirst },
  { id: 'offline', on: 'phone', title: '断线：没打开过设置也打得开，换服务器的那一页在；本机的照改，存在服务器上的停住；连上就恢复',
    async run(T, ok) {
      await T.load(''); await sleep(1500);
      await T.offline(true);
      await T.ev(`fetch('/healthz').catch(() => {})`);
      await T.open('device/general');
      ok('断线时打得开', await T.title() === '通用' && await host(T) === 'new');
      await T.open('device/server'); ok('「服务器连接」画得出来', await T.title() === '服务器连接' && await T.count(row('connection.route')) === 1); await T.shot('offline-server'); await T.open('device/general');
      await T.tap(`${row('general.fullRes')} [role="switch"]`); await sleep(300);
      ok('本机的项照改', await T.ev(`JSON.parse(localStorage.getItem('bridge-prefs')).fullResMedia`) === true);
      await T.back(); await T.still(); await T.shot('offline');
      ok('根页还列得出来', await T.count('.ss .side .lk-nr') >= 6);
      ok('离线条不盖住页名', await T.ev(`(() => { const a = document.querySelector('.offline-banner').getBoundingClientRect(), b = [...document.querySelectorAll('.ss .lk-hd .lk-h1')].find(__q.seen).getBoundingClientRect(); return a.height > 0 && b.top >= a.bottom - 1; })()`));
      await T.offline(false);
      await T.back(); await closed(T, ok, '断线时返回');
    } },
  { id: 'offline-real', on: 'phone', title: '真断网时进页：标旧数据、停住；连上后自己重读，入口补齐，不用退出再进', run: offlineReal },
  { id: 'offline-search', on: 'phone', title: '断线时搜到的行：停住并写明旧数据；连上后自己重读；只是没读到的能重新读取', run: offlineSearch },
  { id: 'offline-typing', on: 'phone', title: '正在输入时断线：写了一半的字留着，不当作提交；连上以后自己保存', run: offlineTyping },
  { id: 'offline-server', on: 'phone', title: '断线时，存在服务器上的项标旧数据、点不动；连上后重新读',
    async run(T, ok) {
      await sampler(T);
      const id = 'claude.promptSuggestions', sw = `${row(id)} [role="switch"]`;
      await T.until(`document.querySelector(${JSON.stringify(sw)})`, '注册表的行');
      ok('连着时改得动', !(await T.ev(`document.querySelector(${JSON.stringify(sw)}).disabled`)));
      await T.ev('__settingsQa.ui.offline = true'); await sleep(200);
      ok('断线后点不动', await T.ev(`document.querySelector(${JSON.stringify(sw)}).disabled`) === true);
      ok('值照画', ['true', 'false'].includes(await on(T, id)));
      await T.ev('__settingsQa.ui.offline = false'); await sleep(200);
      ok('连上后又能改', await T.ev(`document.querySelector(${JSON.stringify(sw)}).disabled`) === false);
    } },
  { id: 'bundle-fail', on: 'phone', title: '选了旧版、旧外壳下载不下来：这一次用新版并提示；等待时按返回算不开了',
    async run(T, ok) {
      await useOld(T);
      await T.pg.send('Network.setBlockedURLs', { urls: OLD_URLS });
      try {
        await T.load(''); await noReload(T);
        await T.ev('__settingsQa.open(null)'); await T.still();
        ok('用新外壳并提示', await host(T) === 'new' && await T.has('body *', '无法加载旧版设置，已打开新版'));
        ok('开关没有被改掉', await chosen(T) === 'old');
        await T.shot('bundle-fail');
        await sleep(700); await T.back(); await closed(T, ok, '返回');
      } finally { await T.pg.send('Network.setBlockedURLs', { urls: [] }); }
      await T.pg.send('Network.setBlockedURLs', { urls: OLD_URLS }); await T.load(''); await sleep(1500);   // 空闲时那一次先让它取空
      await T.pg.send('Network.setBlockedURLs', { urls: [] });
      await latency(T, 900);
      await T.ev(`void __settingsQa.open(null)`); await sleep(200);
      ok('还在下载时没有画面，返回层已经登记', await host(T) === '' && same(await layers(T), ['settings']), await T.trace());
      await T.back(); await latency(T, 0); await sleep(2500);
      ok('等的时候按返回：不开了，下载完也不冒出来', !(await ui(T, 'settingsOpen')) && await host(T) === '' && !(await layers(T)).length, await T.trace());
    } },
  { id: 'bundle-slow', on: 'phone', title: '旧外壳下得慢：切换时新的留在原处；要开时有提示，去了别的分页、按 Esc 就不开了', run: bundleSlow },
  { id: 'bundle-away', on: 'phone', title: '下载旧外壳时人去了别的页、正在写字：下载完不换，写了一半的字还在，提示可用', run: bundleAway },
  { id: 'unread', on: 'phone', title: '没读到的不画成「关闭」：骨架、读取失败加重试；扩展的适配层第一次进页就轮询，取不到能重试', run: unreadRows },
  { id: 'whole', on: 'phone', title: '整份名单一起提交：只有那一项变空心，没写成只画在它上面，重试改的还是它', run: wholeList },
  { id: 'form-save', on: 'phone', title: '整表保存：保存时才问确认；保存期间接着填的不丢', run: formSave },
  { id: 'focus', on: 'phone', title: '焦点跟着页走：进页落在标题，返回还给那一行；弹层有名字', run: focusFollows },
  { id: 'add-page', on: 'phone', title: '「添加分页」停到管理插件的「分页」；「关于」有没看过的更新日志时画点', run: addPage },
  { id: 'plugin-jump', on: 'phone', title: '从插件页面跳进设置再返回：直接收起，不留返回层；一步收起只认第一次',
    async run(T, ok) {
      // 没有插件要过权限时「页面权限」不出：给一份名单
      T.wire.on('GET /api/plugins/grants', { body: { plugins: [{ plugin: 'sketch-board', pluginName: '示例画板', declared: [{ id: 'page.files', label: '读写你选择的文件' }], granted: {} }] } });
      await fresh(T, 'device/notify');
      await T.ev('__settingsQa.ui.settingsOpen = false');   // lib/nav.js 的原生返回就是这样关的，不经过外壳
      await closed(T, ok, '直接置假');
      await T.ev(`__settingsQa.unlegacy(['plugins/manage', 'plugins/detail'])`);
      for (const [how, open, title] of [['页面权限', `__settingsQa.grants()`, '页面权限'], ['插件详情', `__settingsQa.detail('studio')`, '插件详情']]) {
        await T.ev(open); await T.still();
        ok(`应用页直达「${how}」`, await T.title() === title && await host(T) === 'new', await T.title());
        await T.back(); await closed(T, ok, `「${how}」上第一次返回一步收起`);
      }
      await T.ev(`__settingsQa.detail('studio')`); await T.still();
      await T.tap('.ss .pg.top .lk-bkb', undefined);
      await closed(T, ok, '左上角返回也一步收起');
      await T.open('device/notify'); await T.ev(`__settingsQa.detail('studio')`); await T.still();
      await T.back(); await T.still();
      ok('设置本来就开着时，返回退到上一级而不是关掉', await ui(T, 'settingsOpen') && await T.title() === '管理插件', await T.title());
    } },
  { id: 'restart', on: 'phone', title: '重启对话框：对话结束后、取消等待、立即、临时地址被拒、没有手段、等服务器回来', run: restartFlows },
  { id: 'live-preview', on: 'phone', title: '拖带预览的滑块：设置页退开、主页露出来，松手才写、页面回来',
    async run(T, ok) {
      await sampler(T, 'dev/rows@demo.live'); await sleep(700);
      const c = await T.g.center(`${row('demo.live')} [role="slider"]`);
      // 手指想滚页面、只是落在滑块上：不许改值，预览也不许动
      const heard = () => T.ev('__demo.live.length');
      await T.g.tap(c.x + c.w * .35, c.y); await sleep(250); ok('点一下轨道：不改值，不出预览', await heard() === 0 && await T.ev(`__settingsQa.plan().then((m) => m.cell('demo.live').value)`) === 60 && !(await T.count('.ss.previewing')));
      await T.ev(`window.__pv = 0; window.__po = new MutationObserver(() => { if (document.querySelector('.ss.previewing')) window.__pv++; }); window.__po.observe(document.querySelector('.ss'), { attributes: true })`);
      const top0 = await T.ev(`document.querySelector('.ss .pg.top .scroll').scrollTop`);
      await T.g.swipe({ x: c.x - 30, y: c.y }, { x: c.x - 28, y: c.y - 160 }, { ms: 260, steps: 12 }); await sleep(500);
      ok('从滑块上竖着滑：页面滚，值和预览都不动', await heard() === 0 && await T.ev('window.__pv') === 0 && Math.abs(await T.ev(`document.querySelector('.ss .pg.top .scroll').scrollTop`) - top0) > 40, [await heard(), await T.ev('window.__pv')]);
      await T.ev(`window.__po.disconnect(); document.querySelector('.ss .pg.top .scroll').scrollTop = ${top0}`); await sleep(200);
      const pt = (x) => ({ x, y: c.y, id: 1, radiusX: 4, radiusY: 4, force: 1 });
      const x0 = c.x - c.w / 2 + c.w * 0.6;
      await T.pg.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt(x0)] });
      for (const dx of [10, 25, 40]) { await T.pg.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [pt(x0 + dx)] }); await sleep(40); }
      ok('拖动时设置页退开，主页恢复作画', await T.count('.ss.previewing') === 1 && await ui(T, 'homeCovered') === false);
      await sleep(250);
      const seen = (sel) => T.ev(`(() => { let e = document.querySelector(${JSON.stringify(sel)}), o = getComputedStyle(e).visibility === 'hidden' ? 0 : 1; for (; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return o; })()`);
      ok('只留正在拖的那一行', await seen(row('demo.live')) === 1 && await seen(row('demo.live') + ' .lk-lb') === 1 && await seen(row('demo.pct')) === 0 && await seen('.ss .pg.top h1') === 0);
      const during = await T.ev(`__settingsQa.plan().then((m) => m.cell('demo.live').value)`);
      await T.shot('previewing');
      await T.pg.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(1800);
      const after = await T.ev(`__settingsQa.plan().then((m) => m.cell('demo.live').value)`);
      ok('拖动时没写，松手才写', during === 60 && after > 60, { during, after });
      ok('松手后页面回来，又停帧', !(await T.count('.ss.previewing')) && await ui(T, 'homeCovered') === true);
    } },
  { id: 'gone', on: 'phone', title: '开着时那一页没了：退到看得见的上级，不空转',
    async run(T, ok) {
      await fresh(T, 'device/notify');
      await T.open('me/devices');
      ok('在「我的设备」', await T.title() === '我的设备');
      await T.ev(`Object.assign(__settingsQa.me, { kind: 'none', user: '', uid: '' })`); await sleep(400);
      ok('退出登录后回到根页', await T.title() === '设置' && await T.count('.ss .pg') === 0, await T.title());
      ok('管理员的组也撤了', !(await T.has('.ss .side', '服务器管理')) && await T.has('.ss .side', '登录'));
    } },
  { id: 'single', on: 'phone', title: '只开一个分页：没有主页，按钮和页名跟着变',
    async run(T, ok) {
      T.wire.on('GET /api/auth', { body: await authBody(T, (b) => { b.agents = ['claude']; }) });
      await fresh(T);
      ok('设置打得开', await T.title() === '设置' && (await T.plan('who')).single === true);
      ok('没有「主页布局」', (await T.plan('pages')).find((p) => p.id === 'device/home').state === false);
      await T.shot('single');
      await T.back(); await closed(T, ok, '返回');
      ok('还在那个分页上', await ui(T, 'screen') === 'claude');
    } },
  { id: 'hosted', on: 'phone', title: '平台托管的实例：接管了的几页不出，多出「数据与备份」的位置',
    async run(T, ok) {
      T.wire.on('GET /api/auth', { body: await authBody(T, (b) => { b.features = { ...b.features, fleet: { controlled: ['network', 'update', 'members', 'listen', 'feedback'] } }; }) });
      await fresh(T);
      const see = (await T.plan('pages')).filter((p) => p.state).map((p) => p.id);
      ok('网络、更新与分发、成员、反馈都不出', !['server/network', 'server/dist', 'server/members', 'server/policy', 'server/feedback', 'server/health'].some((x) => see.includes(x)), see.filter((x) => x.startsWith('server/')));
      ok('概况还在', see.includes('server/overview'));
      await T.shot('hosted');
    } },

  /* —— 安卓 App —— */
  { id: 'android', on: 'android', title: '关着通知仍能开「后台运行」；插件面板交给原生；系统返回一层层退',
    async run(T, ok) {
      await fresh(T, 'device/notify');
      await T.tap(`${row('notify.on')} [role="switch"]`); await sleep(400);
      ok('关掉接收通知后，只剩开关和「后台运行」', same(await T.ev(`[...document.querySelectorAll('.ss .pg.top [data-row]')].map((e) => e.dataset.row)`), ['notify.on', 'notify.battery']));
      await T.shot('notify-off');
      await T.tap(`${row('notify.battery')} button`, '开启');
      ok('点「开启」请求系统授权', await T.ev(`__android.calls.some((c) => c[0] === 'requestIgnoreBattery')`));
      await T.ev(`__android.S.battery = true; document.dispatchEvent(new Event('visibilitychange'))`); await sleep(200);
      ok('授权回来画成状态，没有按钮', (await T.text(row('notify.battery'))).includes('开启') && !(await T.count(`${row('notify.battery')} button`)));
      await T.tap(`${row('notify.on')} [role="switch"]`); await sleep(400);
      await T.tap(`${row('notify.tone')} .lk-hb`); await T.still();
      await T.tap('.ss .pg.top .lk-pkl [role="radio"]', '手机提示音'); await sleep(200);
      ok('「手机提示音」交给系统的选择器，值先不变', await T.ev(`__android.calls.some((c) => c[0] === 'pickNoticeTone')`) && !(await T.text('.ss .pg.top .lk-pkl [aria-checked="true"] .lk-lt')).includes('手机'));
      await T.back(); await T.still(); await T.back(); await T.still(); await T.back();
      await closed(T, ok, '系统返回三下');
      // 字段照 src/routes/plugins.mjs 的两个接口
      T.wire.on('GET /api/plugins/panels', { body: { panels: [{ id: 'demo', name: 'demo', title: '示例面板', titleEn: '', icon: '', page: 'web/index.html' }] } });
      T.wire.on('POST /api/plugins/ticket', { body: { ticket: 'x'.repeat(24), page: '/plugins/demo/web/index.html' } });
      await fresh(T);
      const opened = () => T.ev(`__android.calls.filter((c) => c[0] === 'openPluginPage').length`);
      await T.tap('.ss .side .lk-nr', '示例面板'); await sleep(500);
      ok('根页点插件面板：交给原生，设置停在原处', await opened() === 1 && await T.title() === '设置' && await host(T) === 'new');
      await search(T, '示例面板'); await T.tap(`${RES} .lk-hb`); await sleep(500); ok('从搜索点也一样', await opened() === 2);
      await T.ev(`__settingsQa.open('plg-demo')`); await sleep(500); ok('旧名字直达也一样，不换旧外壳', await opened() === 3 && await host(T) === 'new');
    } },

  /* —— 电脑网页 —— */
  { id: 'wide', on: 'web', title: '双栏：左栏一棵树、右栏首页；选中跟着走；子页就地展开；返回与 Esc',
    async run(T, ok) {
      await fresh(T);
      ok('左栏常驻，右栏是首页', await T.count('.ss.split .side .lk-nr') > 6 && await T.count('.ss .pg.top[data-layer="home"] .lk-fmk') > 0);
      ok('不溢出', !(await T.ev('__q.overflow()')).length, await T.ev('__q.overflow()'));
      await T.shot('home');
      await T.ev('__settingsQa.me.pluginUpdates = 2'); await sleep(100);
      ok('有更新的插件时「管理插件」上有待处理的记号', (await T.ev(`[...document.querySelectorAll('.ss .side .lk-nr')].find((e) => e.textContent.includes('管理插件')).querySelector('.lk-ks') ? 'key' : ''`)) === 'key');
      // 水面只有一条，扇轴不许离开它：逐帧看扇子看得见的时候，水面在不在 318
      const sea = (act) => T.ev(`(async () => { const out = []; let on = true; const f = () => { const h = document.querySelector('.ss .pg[data-layer="home"]'), b = h?.querySelector('.lk-fan'), s = document.querySelector('.ss .stage > .lk-sky');
        const a = b ? +getComputedStyle(h).opacity * +getComputedStyle(b.parentElement).opacity : 0; out.push([+a.toFixed(2), Math.round(s.getBoundingClientRect().bottom), document.querySelectorAll('.ss .lk-fan .lk-wl').length]); if (on) requestAnimationFrame(f); }; requestAnimationFrame(f); ${act}; await new Promise((r) => setTimeout(r, 1500)); on = false; return out; })()`);
      const press = (sel, text) => `[...document.querySelectorAll('${sel}')].find((e) => e.textContent.includes('${text}')).click()`, dry = (L) => L.filter(([a, y, n]) => n || (a > .05 && Math.abs(y - 318) > 3));
      await T.until(`+getComputedStyle(document.querySelector('.ss .lk-fan').parentElement).opacity > .98`, '扇子出来');
      const away = await sea(press('.ss .side .lk-nr', '通知')); ok('离开首页：扇子淡完了水面才退', !dry(away).length && away.at(-1)[1] > 690 && away.some(([a]) => a > .5), dry(away).slice(0, 4));
      const home = await sea(press('.ss .side .lk-shome', '设置')); ok('回到首页：水面到位了扇子才出来，线只有一条', !dry(home).length && home.at(-1)[0] === 1 && home.at(-1)[1] === 318, dry(home).slice(0, 4));
      await T.tap('.ss .side .lk-nr', '通知'); await T.still();
      ok('点左栏换右栏，左栏选中跟着', await T.title() === '通知' && await lit(T) === '通知', await lit(T));
      await T.shot('notify');
      await T.ev('__settingsQa.sampler()'); await T.open('dev/rows@demo.to'); await sleep(200);
      await T.tap(`${row('demo.to')} .lk-hb`); await T.still();
      ok('子页在右栏里换，左栏里就地展开并选中它', await T.title() === '整表保存的子页' && await lit(T) === '整表保存的子页', await lit(T));
      ok('左栏里有的页没有返回钮', !(await T.count('.ss .pg.top .lk-hd .lk-fbtn')));
      await T.back(); await T.still();
      ok('返回退到上级，滚动位置还在', await T.title() === '样例' && await T.ev(`document.querySelector('.ss .pg.top .scroll').scrollTop`) > 100);
      await T.key('escape');
      await closed(T, ok, '一级页上按 Esc');
      await T.open('device/general');
      await T.tap('.ss .side button.off');
      await closed(T, ok, '左栏顶上的按钮');
    } },
  { id: 'fan-wide', on: 'web', title: '宽屏点分页扇：同一条水面；半路点左栏别的页；没有额度的一家水面退走；从左栏进的自己长出来',
    async run(T, ok) {
      await pools(T); await fresh(T); await fanned(T);
      const inn = await film(T, tapFan('claude')); ok('扇面变成额度，水面不动', await T.title() === 'Claude Code' && smooth(inn) && inn.every((f) => Math.abs(f.y - 318) < 2), [odd(inn), inn.map((f) => f.y)]); await T.shot('fan-wide');
      const out = await film(T, `document.querySelector('.ss .side .lk-shome').click()`); ok('回首页：收回成扇子，不再自己打开一次', smooth(out) && await T.count('.ss .pg.top[data-layer="home"] .lk-fmk') >= 3 && await tidy(T), odd(out));
      const dim = await T.ev(`!!document.querySelector('.ss .lk-fmk[data-fan="studio"]')`) ? 'studio' : 'dimensio'; const dry = await film(T, tapFan(dim)); ok('没有额度的一家：不画图，水面退到窗口外', !(await T.count('.ss .pg.top .lk-qk')) && dry.at(-1).y > 690 && oneWay(dry), dry.map((f) => f.y));
      const press = (x) => T.ev(`[...document.querySelectorAll('.ss .side .lk-nr')].find((e) => e.textContent.includes('${x}')).click()`);
      await T.ev(`document.querySelector('.ss .side .lk-shome').click()`); await flown(T); await sleep(300);
      await T.ev(tapFan('claude')); await sleep(140); await press('通知'); await flown(T); await sleep(400); ok('半路点左栏别的页：到那一页，不留东西', await T.title() === '通知' && await T.count('.ss .pg') === 1 && await tidy(T), await T.title());
      await T.ev(`document.querySelector('.ss .side .lk-shome').click()`); await flown(T); await sleep(500); await film(T, tapFan('claude')); await T.ev(`document.querySelector('.ss .side .lk-shome').click()`); await sleep(120); await T.ev(tapFan('agy')); await sleep(60); await press('通知'); await sleep(1200); ok('上一家没退完就点了一家、紧接着又点左栏：以后点的为准', await T.title() === '通知' && await T.count('.ss .pg') === 1 && await tidy(T), await T.title());
      await press('Codex'); await T.still(); await sleep(1100); const c = await T.ev(`[...document.querySelectorAll('.ss .pg.top .lk-qkt > div')].map((e) => +getComputedStyle(e).opacity)`); ok('从左栏进：额度自己长出来', c.length >= 1 && c.every((o) => o > .98), c);
      await T.open('agents/claude/accounts'); await sleep(900); ok('「账号」页也是额度，没有拱', await bars(T) === 3 && !(await T.count('.ss .pg.top .lk-bridge'))); ok('不溢出', !(await T.ev('__q.overflow()')).length, await T.ev('__q.overflow()')); await T.shot('accounts');
    } },
  { id: 'wide-search', on: 'web', title: '宽屏搜索：结果盖在右栏上、左栏不动；下拉、分段用鼠标的样子',
    async run(T, ok) {
      await fresh(T, 'device/general');
      await search(T, '提示音'); await sleep(300);
      ok('结果盖在右栏上，左栏不动', await T.title() === '搜索' && (await hits(T)).includes('提示音') && await T.count('.ss .side .lk-nr') > 6, await hits(T));
      ok('结果放得下', !(await T.ev('__q.overflow()')).length, await T.ev('__q.overflow()'));
      const res = '.ss [data-layer="search"] .scroll'; await search(T, '通'); await T.ev(`document.querySelector('${res}').scrollTop = 300`); await sleep(100); const moved = await T.ev(`document.querySelector('${res}').scrollTop`);
      await search(T, '提示音'); ok('换一个词：结果从头看起', moved > 40 && await T.ev(`document.querySelector('${res}').scrollTop`) === 0, moved);
      await T.shot('search');
      const pickOf = (box) => `${box} [data-row="notify.tone"] .lk-hb`;
      await T.tap(pickOf(RES)); await sleep(350); await T.tap('.lk-mn [role="option"]', '清脆'); await sleep(500);
      ok('在结果里直接改', await T.ev(`JSON.parse(localStorage.getItem('bridge-msg-notify')).tone`) === 'ding');
      await T.back(); await sleep(400);
      ok('返回先退出搜索，右栏还是原来那一页', await T.title() === '通用' && !(await T.ev(`document.querySelector('.ss .lk-srch input').value`)), await T.title());
      await search(T, '提示音'); await sleep(200); await T.tap(`${RES} [data-row="notify.tone"] .lk-pth`); await T.still();
      ok('点路径换右栏并高亮，搜索收起', await T.title() === '通知' && await T.count(`${row('notify.tone')}[data-hit]`) === 1, await T.title());
      await T.tap(pickOf('.ss .pg.top')); await sleep(400);
      ok('下拉没有跑出窗口', await T.ev(`(() => { const b = document.querySelector('.lk-mn').getBoundingClientRect(); return b.right <= innerWidth && b.bottom <= innerHeight; })()`));
      await T.key('escape'); await sleep(400);
      ok('下拉开着时 Esc 只收下拉', await T.title() === '通知' && !(await T.count('.lk-mn')));
      await T.ev('__settingsQa.sampler()'); await T.open('dev/rows@demo.tz');
      ok('值不在选项里：照样写着它，不停在第一项', (await T.text(`${row('demo.tz')} .lk-vl`)) === 'Asia/Example' && !(await T.count(`${row('demo.seg2')} [aria-checked="true"]`)), await T.text(`${row('demo.tz')} .lk-vl`));
      ok('下拉、分段念得出是哪一项', (await T.ev(`document.querySelector('${row('demo.tz')} .lk-hb').getAttribute('aria-label')`)).startsWith('时区') && await T.ev(`document.querySelector('${row('demo.seg2')} [role="radiogroup"]').getAttribute('aria-label')`) === '分段');
      ok('不溢出', !(await T.ev('__q.overflow()')).length, await T.ev('__q.overflow()'));
      await T.shot('unlisted'); await T.open('dev/rows@demo.accounts'); await T.shot('accounts');
      ok('账号列表：每个号三格用量，点开一行才出动作', await T.count(`${row('demo.accounts')} .lk-qb`) === 6 && !(await T.has(`${row('demo.accounts')} .lk-tb`, '上移')));
      await T.tap(row('demo.accounts:a')); await sleep(400); ok('点开以后动作在行下', await T.has(`${row('demo.accounts')} .lk-tb`, '上移'));
      ok('既有用量又有开关的：开关在点开的一行里，没有丢', await T.count(`${row('demo.accounts')} [role="switch"]`) === 0); await T.tap(row('demo.accounts:b')); await sleep(400); ok('点开后看得见、是开着的', await T.count(`${row('demo.accounts')} [role="switch"]`) === 1 && await T.ev(`document.querySelector('${row('demo.accounts')} .lk-fold.open [role="switch"]').getAttribute('aria-checked')`) === 'true');
      await T.shot('accounts-open');
      await T.open('device/notify'); await T.tap('.ss .side .lk-srch input'); await sleep(100); await T.tap('.ss .side .lk-nr', '通用'); await T.still(); await T.key('escape');
      await closed(T, ok, '点过搜索框又没填字：Esc 一下就关');
    } },
  { id: 'results-wide', on: 'web', title: '写操作的五种结果（鼠标的控件）', run: fiveResults },
  { id: 'requests', on: 'web', title: '取数：打开设置、进页、逐字搜索，同样的接口不重复问；网络页不跟着概况轮询；不碰 dimensio 的接口', run: askOnce },
  { id: 'leak', on: 'phone', title: '反复进出设置：卸掉的界面不留在内存里', run: noLeak },
  { id: 'server-group', on: 'web', title: '「服务器」一组：列出各页；服务器管理叠在上面，关掉回到原来那一页',
    async run(T, ok) {
      await fresh(T, 'device/notify');
      await T.tap('.ss .side .srv .lk-nr'); await sleep(900);
      ok('点「服务器」进概况，底下的页就地展开', await T.title() === '概况' && await T.count('.ss .side .srv .lk-nk') > 3, await T.title());
      const over = (await T.plan('pages')).filter((p) => p.legacy && p.state && !p.arg && String(p.old).startsWith('admin:'));   // 全搬完以后没有要叠上去的
      if (!over.length) return;
      await T.tap('.ss .side .lk-nk', over[0].title); await T.until('__settingsQa.ui.serverAdminOpen', '服务器管理打开', 4000);
      ok('叠在新外壳上面，新外壳没有关', await host(T) === 'new' && await T.count('.sa-root') === 1);
      await sleep(500); await T.shot('server-admin');
      await T.key('escape'); await sleep(600);
      ok('Esc 只关服务器管理，底下还是原来那一页', !(await ui(T, 'serverAdminOpen')) && await T.title() === '概况', await T.title());
      await T.tap('.ss .side .lk-nk', over.at(-1).title); await T.until('__settingsQa.ui.serverAdminOpen', '服务器管理打开', 4000); await sleep(500);
      await T.back(); await sleep(600);
      if (await ui(T, 'serverAdminOpen')) { await T.back(); await sleep(600); }
      ok('系统返回也一样', !(await ui(T, 'serverAdminOpen')) && await T.title() === '概况' && same(await layers(T), ['settings']), await T.trace());
    } },
  { id: 'restart-wide', on: 'web', title: '待重启：首页、根页有横条，对话框在宽屏上', run: restartFlows },

  /* —— 桌面客户端 —— */
  { id: 'client', on: 'client', title: '桌面客户端：Ctrl+, 开关、后退前进、托盘互相跟着变、开机启动没改成会还原',
    async run(T, ok) {
      await fresh(T, 'device/notify');
      await T.ev(`__settingsQa.ui.settingsOpen = false`); await sleep(200);
      await T.key('ctrl+,'); await T.still(); ok('Ctrl+, 打开', await host(T) === 'new');
      await T.key('ctrl+,'); await closed(T, ok, 'Ctrl+, 再按一次');
      await T.open('device/notify');
      await T.ev(`__dmock.push('agent', { notify: false })`); await sleep(200);
      ok('托盘里关掉，这里跟着变', await on(T, 'notify.on') === 'false' && await T.ev(`localStorage.getItem('bridge-notify')`) === '0');
      await T.tap(`${row('notify.on')} [role="switch"]`); await sleep(250);
      ok('这里打开，托盘那份也写了', await T.ev(`JSON.stringify(__dmock.calls.filter((c) => c[0] === 'agent.setNotify').at(-1))`) === '["agent.setNotify",true]');
      await T.tap('.ss .side .lk-nr', '通用'); await T.still();
      const btn = (t) => `.ss .side button[aria-label="${t}"]`;
      await T.tap(btn('后退')); await T.still(); ok('后退', await T.title() === '通知');
      ok('不能再退时后退点不动', await T.ev(`document.querySelector('${btn('前进')}').disabled`) === false);
      await T.tap(btn('前进')); await T.still(); ok('前进', await T.title() === '通用' && await T.ev(`document.querySelector('${btn('前进')}').disabled`) === true);
      // 拖动区里点什么都没反应：只有顶上那一条能算，里面的按钮要挖出来
      await T.ev(`document.documentElement.dataset.wco = '1'`);
      const drag = (sel) => T.ev(`getComputedStyle(document.querySelector(${JSON.stringify(sel)})).webkitAppRegion`);
      ok('标题栏拖动区只有顶上一条', await T.ev(`document.querySelectorAll('.ss .drag').length`) === 1 && await drag('.ss .drag') === 'drag' && await drag('.ss .side .top button') === 'no-drag' && await drag('.ss .pg.top') !== 'drag' && await drag('.ss .pg.top .scroll') !== 'drag');
      await T.ev(`delete document.documentElement.dataset.wco`);
      ok('没有版本行、没有 bridge-client 字样', !(await T.ev(`document.querySelector('.ss').textContent.includes('bridge-client')`)));
      await T.ev(`BridgeDesktop.autostart.set = async () => ({ ok: false, error: '注册表被组策略锁定', supported: true, enabled: true })`);
      const was = await on(T, 'general.autostart');
      await T.tap(`${row('general.autostart')} [role="switch"]`); await sleep(500);
      ok('没改成：开关还原，写明原因', await on(T, 'general.autostart') === was && /保存失败，已还原.*组策略/.test(await res(T, 'general.autostart') || ''), await res(T, 'general.autostart'));
      await T.shot('autostart-failed');
      await T.ev('__settingsQa.sampler()'); await T.open('dev/sub');
      await T.tap(`${row('demo.form')} button`, '增加'); await T.ev('document.activeElement.blur()');
      await T.key('ctrl+,'); await sleep(300);
      ok('有草稿时 Ctrl+, 先问', await T.has('.ss .lk-pop', '保存更改？'));
      await T.tap('.ss .lk-pop .lk-btn', '放弃'); await closed(T, ok, '放弃后');
    } },
  { id: 'client-legacy', on: 'client', title: '还没搬的页（桌面）', run: legacyPages },
  { id: 'client-old', on: 'client', title: '用旧外壳时的新地址（桌面）', run: oldAddresses },
  { id: 'client-switch', on: 'client', title: '旧桌面设置里的入口：切过去、切回来',
    async run(T, ok) {
      await useOld(T); await T.load(''); await T.ev(`__settingsQa.open('connect')`); await oldStill(T, '.sd'); await sleep(1200);   // 各组数据陆续到，页底的入口会往下挪
      await T.tap('.sd button', '使用新版设置'); await T.still();
      ok('换成新外壳，只有一层设置', await host(T) === 'new' && !(await T.count('.sd')) && same(await layers(T), ['settings']), await T.trace());
      await T.open('device/general');
      await T.ev('__settingsQa.ui.offline = true'); await sleep(200);
      ok('服务器断线：归客户端管的「登录 Windows 时打开」照样能改', await T.ev(`document.querySelector('${row('general.autostart')} [role="switch"]').disabled`) === false);
      await T.ev('__settingsQa.ui.offline = false');
      await T.open('tail/about'); await goBack(T);
      await T.until(`document.querySelector('.sd')`, '旧桌面设置回来');
      ok('换回来，只有一层设置', !(await T.count('.ss')) && (await T.trace()).filter(SETTINGS).length === 1, await T.trace());
      await sleep(300); await T.back(); await closed(T, ok, '返回');
    } },
  { id: 'client-devices-off', on: 'client', title: '服务器关了「我的设备」功能：仍能添加设备，仍能设此电脑的权限',
    async run(T, ok) {
      T.wire.on('GET /api/auth', { body: await authBody(T, (b) => { b.plugins = { ...b.plugins, off: [...(b.plugins?.off || []), 'devices'] }; }) });
      await fresh(T); await sleep(800);
      const st = Object.fromEntries((await T.plan('pages')).map((p) => [p.id, p.state]));
      ok('两页都在', st['me/devices'] === true && st['device/control'] === true, [st['me/devices'], st['device/control']]);
      await T.open('me/devices'); ok('没有设备列表和端口转发，只有「添加设备」', !(await T.count('.ss .pg.top [data-row]')) && await T.has('.ss .lk-fpill', '添加设备')); await T.shot('devices-off');
    } },

  /* —— 宽屏触屏 —— */
  { id: 'wide-touch', on: 'wide', title: '宽屏触屏：双栏，选择推入右栏的一页，左缘手势不接管',
    async run(T, ok) {
      await fresh(T, 'device/notify');
      ok('双栏加触屏', await T.count('.ss.split') === 1 && (await T.plan('who')).touch === true);
      await T.tap(`${row('notify.tone')} .lk-hb`); await sleep(300);
      ok('选择页在右栏里', await T.title() === '提示音' && await T.has('.ss .side .lk-nr', '通知'));
      ok('选择页有返回', await T.count('.ss .pg.top .lk-hd .lk-fbtn') === 1);
      await T.shot('pick');
      await T.tap('.ss .pg.top .lk-hd .lk-fbtn'); await sleep(300); ok('退回通知页', await T.title() === '通知');
      await T.tap(`${row('notify.tone')} .lk-hb`); await sleep(300); await T.tap('.ss .side .lk-nr', '通用'); await sleep(300);
      ok('选择页开着时点左栏：换过去', await T.title() === '通用');
      await search(T, '提示音'); await T.tap(`${RES} [data-row="notify.tone"] .lk-hb`); await T.still();
      ok('搜索结果里点开选择页', await T.title() === '提示音');
      await T.back(); await sleep(300); ok('返回先退选择页，搜索还在', await T.title() === '搜索' && (await hits(T)).includes('提示音'), await T.title());
      await T.back(); await sleep(300); ok('再返回才退出搜索', !(await T.ev(`document.querySelector('.ss .lk-srch input').value`)) && await ui(T, 'settingsOpen'));
      await edge(T, 400); await sleep(500);
      ok('左缘右滑不接管', await T.title() === '通用' && await ui(T, 'settingsOpen'));
      await T.back(); await closed(T, ok, '一级页上返回');
    } },

  /* —— 身份 —— */
  { id: 'guest', on: 'phone', as: 'guest', title: '未登录：看得见登录、Claude Code、本机的几组，改得了本机的',
    async run(T, ok) {
      await fresh(T);
      const see = (await T.plan('pages')).filter((p) => p.state).map((p) => p.id);
      ok('有登录，没有账户、共用、服务器', see.includes('me/login') && !see.some((x) => /^(me\/account|shared\/|server\/|plugins\/)/.test(x)), see);
      ok('根页不画扇子，各分页照常列成行', !(await T.count('.ss .side .lk-fan')) && await T.has('.ss .side .lk-nr', 'Claude Code')); await T.shot('guest');
      await T.open('device/general'); await T.tap(`${row('general.fullRes')} [role="switch"]`); await sleep(200);
      ok('本机的项改得动', await T.ev(`JSON.parse(localStorage.getItem('bridge-prefs')).fullResMedia`) === true);
      await T.open('tail/about'); ok('「返回旧版设置」也给他', await T.count(row('general.oldShell')) === 1);
      await T.open('me/account'); ok('账户的新地址：看不见就停在根页', await T.title() === '设置' && await host(T) === 'new');
      await T.open('account'); ok('旧名字 account 落到登录', await T.title() === '登录' && await host(T) === 'new', await T.title());
    } },
  { id: 'guest-old', on: 'phone', as: 'guest', title: '未登录的人看旧版：没有「使用新版设置」',
    async run(T, ok) { await useOld(T); await T.load(''); await T.ev(`__settingsQa.open('about')`); await T.until(`document.querySelector('.settings.ios')`, '旧外壳'); await sleep(800); ok('没有入口', !(await T.has('.settings.ios .r', '使用新版设置'))); } },
  { id: 'member', on: 'phone', as: 'member', title: '成员：看不到服务器一组，管理员的地址退回看得见的地方',
    async run(T, ok) {
      await fresh(T);
      const see = (await T.plan('pages')).filter((p) => p.state).map((p) => p.id);
      ok('有账户、我的设备，没有服务器和管理插件', see.includes('me/account') && see.includes('me/devices') && !see.some((x) => /^(server\/|plugins\/manage)/.test(x)), see);
      await T.shot('member');
      await T.open('server/overview'); ok('直达服务器概况：停在根页', await T.title() === '设置' && !(await ui(T, 'serverAdminOpen')) && await host(T) === 'new');
      T.ev(`document.title`);
      ok('没有去问管理接口', !T.wire.log.some((q) => /^\/api\/admin\//.test(q.path)), [...new Set(T.wire.log.filter((q) => /^\/api\/admin\//.test(q.path)).map((q) => q.path))]);
      await T.ev(`localStorage.setItem('bridge-settings-shell', 'old')`); await T.load(''); await T.ev(`__settingsQa.open('about')`); await T.until(`document.querySelector('.settings.ios')`, '旧外壳'); await sleep(800);
      ok('成员在旧版里也换得回来', await T.has('.settings.ios .r', '使用新版设置'));
      await T.ev(`__settingsQa.ui.settingsOpen = false`); await sleep(200);
      await T.ev(`__settingsQa.open('server/health')`); await sleep(500);
      ok('回执不说到了那一页', (await T.ev('__settingsQa.landed()'))?.at === 'root');
      for (const x of ['server/policy', 'server/files', 'policy']) { await T.ev(`__settingsQa.ui.settingsOpen = false`); await sleep(200); await T.ev(`__settingsQa.open('${x}')`); const g = await T.ev('__settingsQa.landed()'); ok(`旧版里 ${x}：看不到的不算到位`, g?.at === 'root', g); }
      await T.ev(`__settingsQa.ui.settingsOpen = false`); await sleep(200); await T.ev(`__settingsQa.open('server/health')`); await sleep(500);
      ok('旧版里直达管理员的地址：开首页，不叠服务器管理', await ui(T, 'settingsOpen') && !(await ui(T, 'serverAdminOpen')), await oldAt(T));
    } },
  { id: 'trusted', on: 'phone', as: 'trusted', title: '完全信任：比成员多几页，仍没有服务器',
    async run(T, ok) { await fresh(T); const see = (await T.plan('pages')).filter((p) => p.state).map((p) => p.id); ok('有调用策略，没有服务器', see.includes('agents/claude/dispatch') && !see.some((x) => x.startsWith('server/')), see); await T.shot('trusted'); } },
  { id: 'admin', on: 'phone', as: 'admin', title: '管理员（多用户）：成员、注册与额度都在；换人后重来',
    async run(T, ok, { I }) {
      await fresh(T); await sleep(1200);
      const see = async () => (await T.plan('pages')).filter((p) => p.state).map((p) => p.id);
      const a = await see();
      ok('服务器一组齐', ['server/overview', 'server/members', 'server/policy', 'server/network', 'server/health', 'server/devices'].every((x) => a.includes(x)), a.filter((x) => x.startsWith('server/')));
      await T.shot('admin');
      await T.back(); await closed(T, ok, '返回');
      await T.login('member', I.accounts); await T.load(''); await T.open(null);
      const b = await see();
      ok('同一台设备换成成员：上一个人的入口没有留下', !b.some((x) => /^(server\/|plugins\/manage)/.test(x)) && !(await T.has('.ss .side .lk-nr', '概况')), b);
    } },
];

/** 当前的登录信息改一处，给假回包用 */
async function authBody(T, edit) { const b = await T.ev(`fetch('/api/auth').then((r) => r.json())`); edit(b); return b; }

/** 没搬的页在旧外壳里该停在哪：清单里的旧位置 → 画面上写着的标题 */
const OLD_TITLE = {
  account: /^(账户|登录)$/, devices: /设备/, 'page-grants': /^页面权限$/, claude: /Claude/, dispatch: /子 agent 调用策略/, 'ag-agy': /Antigravity/, 'ag-codex': /Codex/, 'ag-dimensio': /dimensio/, 'dm-dispatch': /子 agent 调用策略/, studio: /Media Studio/,
  'model-hub': /^模型中心$/, extensions: /扩展/, 'ext:module': /扩展/, 'ext:skill': /扩展/, 'ext:connector': /扩展/, 'ext:plugin': /扩展/, collab: /协作/, agentapi: /Agent 接入/,
  general: /^通用/, appearance: /^外观$/, flux: /外观|流体壁纸/, home: /^主页/, notify: /^通知$|^通用/, shortcuts: /快捷键/, connection: /^关于$|连接/, phone: /手机操控/, connect: /连接/, 'connect#changelog': /连接|更新日志/,
  policy: /额度|成员/, 'srv-folder': /默认文件夹/, feedback: /反馈|^设置$/, about: /^关于$|连接与更新/,
};
/** 落对了没有。根页、首页的标题说明落空了 */
async function landed(T, old) {
  const v = await oldAt(T), got = v.desk || v.phone;
  if (old === 'feedback' && !v.desk) return [await T.has('.settings.ios *', '反馈'), v];
  const re = OLD_TITLE[old.replace(/^(ext:[a-z]+)\/.*/, '$1').replace(/^collab:.*/, 'collab')];
  return [!!re?.test(got), v];
}
const reset = async (T) => { await T.ev('__settingsQa.ui.serverAdminOpen = false; __settingsQa.ui.settingsOpen = false'); await T.until(`!document.querySelector('.ss, .settings.ios, .sd, .sa-root')`, '都关掉', 4000); };

async function legacyPages(T, ok) {
  await fresh(T); await sleep(1500);   // 探针都答完，根页列全
  const all = (await T.plan('pages')).filter((p) => p.legacy && p.state && !p.go);
  await reset(T);
  const bad = [];
  let n = 0;
  /** 点进去以后：服务器管理叠在新外壳上，其余换成旧外壳 */
  const arrived = async (p, how) => {
    n++;
    if (p.old.startsWith('admin:')) {
      const good = await T.until('__settingsQa.ui.serverAdminOpen', '服务器管理', 3000).catch(() => false);
      const want = p.old.slice(6).split('/')[0], got = await T.ev('__settingsQa.sa.page');
      if (!good || await host(T) !== 'new' || got !== want) { bad.push(`${how} ${p.id}：${good ? '' : '没打开；'}外壳 ${await host(T)}，停在 ${got}`); return; }
      const under = await T.title();
      await T.ev('__settingsQa.ui.serverAdminOpen = false'); await sleep(60);
      if (await host(T) !== 'new' || await T.title() !== under || !(await ui(T, 'settingsOpen'))) bad.push(`${how} ${p.id}：关掉服务器管理后没回到原处`);
      return;
    }
    await T.until(`document.querySelector('.settings.ios, .sd')`, '旧外壳', 4000).catch(() => {});
    await sleep(250);
    const [good, v] = await landed(T, p.old), left = (await T.trace()).filter(SETTINGS).length;
    if (!good || await host(T) !== 'old' || await T.count('.ss') || left !== 1) bad.push(`${how} ${p.id} → ${p.old}：停在 ${JSON.stringify(v)}，外壳 ${await host(T)}，设置 ${left} 层`);
  };
  for (const p of all) { await T.ev(`__settingsQa.open(${JSON.stringify(p.id)})`); await arrived(p, '直达'); await reset(T); }
  ok(`直达：${all.length} 页都对`, !bad.length, bad.splice(0));

  const roots = [];
  await T.open(null);
  const listed = await T.ev(`[...document.querySelectorAll('.ss .side .lk-nr .lk-nl, .ss .side .lk-fmk')].filter(__q.seen).map((e) => (e.getAttribute('aria-label') || e.textContent).split('，')[0].trim())`);
  for (const p of all.filter((x) => listed.includes(x.title) || x.id === 'me/account')) {
    if (!(await T.count('.ss'))) await T.open(null);
    await T.tap(await T.has('.ss .side .lk-fmk', p.title) ? '.ss .side .lk-fmk' : '.ss .side :is(.lk-nr, .lk-nk)', p.title);
    await arrived(p, '根页'); roots.push(p.id); await reset(T);
  }
  ok(`从根页点：列着的 ${roots.length} 页都对`, !bad.length && (roots.length > 0 || !all.length), bad.splice(0));

  let m = 0;
  for (const p of all.filter((x) => !x.id.startsWith('agents/') || !x.parent)) {
    await T.open(null); await search(T, p.title);
    const spot = await T.ev(`(() => { const e = [...document.querySelectorAll('${RES} .lk-it')].find((x) => __q.name(x.querySelector('.lk-lt')) === ${JSON.stringify(p.title)}); if (!e) return false; e.querySelector('.lk-hb').click(); return true; })()`);
    if (!spot) { bad.push(`搜索 ${p.id}：「${p.title}」没有出现在结果里`); await reset(T); continue; }
    m++; await arrived(p, '搜索'); await reset(T);
  }
  ok(`从搜索点：${m} 页都对`, !bad.length, bad.splice(0));

  if (!LEGACY) return;
  await T.ev(`__settingsQa.open('${LEGACY}')`); await T.until(`document.querySelector('.settings.ios, .sd')`, '旧外壳'); await sleep(900);
  await T.back(); await sleep(900);
  if (await ui(T, 'settingsOpen')) await T.back();   // 旧手机外壳里直达的那一页下面还垫着根页
  await closed(T, ok, '旧页返回');
  await T.open(null); ok('下一次打开又是新版', await host(T) === 'new');
}

async function oldAddresses(T, ok) {
  await useOld(T); await T.load('');
  const pages = await T.plan('pages'), bad = [], none = [];
  // 旧桌面设置里「额度与注册」只在多用户时才有；新版单用户也有总并发上限和时区
  const solo = T.id === 'client' && !(await T.ev('!!__settingsQa.me.features?.multiUser'));
  for (const p of pages.filter((x) => !x.arg)) {
    await T.ev(`__settingsQa.open(${JSON.stringify(p.id)})`);
    await T.until(`document.querySelector('.settings.ios, .sd')`, '旧外壳', 4000);
    await sleep(p.old?.startsWith('admin:') ? 120 : 260);
    if (await host(T) !== 'old') bad.push(`${p.id}：换成了新外壳`);
    if (p.old?.startsWith('admin:')) {
      const got = await T.ev('__settingsQa.sa.page');
      if (!(await ui(T, 'serverAdminOpen')) || got !== p.old.slice(6).split('/')[0]) bad.push(`${p.id} → ${p.old}：停在 ${got}`);
    } else if (!p.old || p.state === false || (solo && p.old === 'policy')) none.push(p.id);
    else { const [good, v] = await landed(T, p.old); if (!good) bad.push(`${p.id} → ${p.old}：停在 ${JSON.stringify(v)}`); }
    await reset(T);
  }
  ok(`${pages.length - none.length} 个新地址都落到对应的旧页`, !bad.length, bad);
  ok(`旧版没有、或这个身份看不见的 ${none.length} 个只开旧版，不报错`, none.length < 25, none);
  for (const [addr, re] of [['plugins/detail:studio', /扩展/], ['shared/collab-space:' + encodeURIComponent('e:/a#b:c@d'), /协作|a#b:c@d/], ['device/notify@notify.sound', /通知|通用/]]) {
    await T.ev(`__settingsQa.open(${JSON.stringify(addr)})`); await sleep(500);
    const v = await oldAt(T); ok(`带参数、带行的地址 ${addr}`, re.test(v.desk || v.phone), v); await reset(T);
  }
}

async function confirmFirst(T, ok) {
  await T.ev(`fetch('/api/claude/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"patch":{"allowBypass":null}}' })`);   // 上一遍可能留着开
  await sampler(T, 'dev/rows@claude.allowBypass'); await sleep(500);
  const id = 'claude.allowBypass', from = T.wire.log.length, n = () => T.wire.since(from, (q) => `${q.method} ${q.path}` === CLAUDE).length, n0 = 0;
  const was = await on(T, id);
  await T.tap(`${row(id)} [role="switch"]`); await sleep(500);
  ok('开启前先问', await alertBox(T) === 1 && was === 'false');
  await T.shot('confirm');
  await T.back(); await sleep(500);
  ok('系统返回：只收确认框，不改，设置还在', await alertBox(T) === 0 && await on(T, id) === 'false' && await T.title() === '样例' && n() === n0, { 确认框: await alertBox(T), 标题: await T.title(), 请求: n() - n0 });
  await T.tap(`${row(id)} [role="switch"]`); await sleep(500); await T.key('escape'); await sleep(500);
  ok('Esc 也一样', await alertBox(T) === 0 && await T.title() === '样例' && n() === n0);
  await T.tap(`${row(id)} [role="switch"]`); await sleep(500); await T.tap('[role="alertdialog"] button', '允许'); await sleep(900);
  ok('答应了才发，生效', n() === n0 + 1 && await on(T, id) === 'true');
  await T.tap(`${row(id)} [role="switch"]`); await sleep(900);
  ok('关闭不问', await alertBox(T) === 0 && await on(T, id) === 'false' && n() === n0 + 2);
}

/** 用 Claude Code 注册表的一个开关，走真的写入口和请求封装，只有服务器是假的 */
async function fiveResults(T, ok) {
  await sampler(T, 'dev/rows@claude.promptSuggestions'); await sleep(700);
  const id = 'claude.promptSuggestions', sw = `${row(id)} [role="switch"]`;
  await T.until(`document.querySelector(${JSON.stringify(sw)})`, '注册表的行');
  const now = () => on(T, id), hollow = async () => (await T.count(`${row(id)} .lk-sw.pend`)) === 1;
  const was = await now(), other = was === 'true' ? 'false' : 'true';

  let off = T.wire.on(CLAUDE, { wait: 900, pass: true });
  await T.tap(sw); await sleep(250);
  ok('正在保存：新值先画成空心', await hollow() && await now() === other);
  await T.shot('saving'); await sleep(1300);
  ok('已保存：变实，没有多余的字', !(await hollow()) && await now() === other && !(await res(T, id))?.includes('失败'), await res(T, id)); off();
  await T.shot('saved');
  await T.tap(sw); await sleep(900); ok('改回去', await now() === was);

  off = T.wire.on(CLAUDE, { status: 403, body: { error: '你无权修改此设置' } });
  await T.tap(sw); await T.until(`document.querySelector(${JSON.stringify(row(id) + ' .lk-ms.err.show')})`, '失败的提示', 6000);
  ok('服务器拒绝：旧值，写明原因，带重试', await now() === was && !(await hollow()) && /保存失败，已还原：你无权修改此设置重试/.test(await res(T, id)), await res(T, id));
  await T.shot('refused'); off();
  await T.tap(`${row(id)} .lk-ms button`, '重试'); await sleep(900);
  ok('重试成功', await now() === other && !(await res(T, id))?.includes('失败')); await T.tap(sw); await sleep(900);

  // 请求发出去断了，重读回来的是旧值：确认没生效
  off = T.wire.on(CLAUDE, { fail: true });
  await T.tap(sw); await sleep(700);
  ok('断了以后先核对，不急着下结论', await hollow());
  await T.until(`document.querySelector(${JSON.stringify(row(id) + ' .lk-ms.err.show')})`, '核对完', 9000);
  ok('重读后确认没生效：已还原', await now() === was); off();
  await T.tap(`${row(id)} .lk-ms button`, '重试'); await sleep(900); await T.tap(sw); await sleep(900);

  // 写进去了，回应丢了：重读看到新值，算成功
  off = T.wire.on(CLAUDE, (q) => { fetch(q.origin || '', {}).catch(() => {}); return { fail: true }; });
  const off2 = T.wire.on('GET /api/claude/settings', { fail: true });
  await T.tap(sw);
  await T.until(`document.querySelector(${JSON.stringify(row(id) + ' .lk-sw.unsure')})`, '尚未核实', 12_000); await sleep(200);   // 字比控件晚几帧淡进来
  ok('重读也失败：尚未核实，带重新读取', /尚未核实重新读取/.test(await res(T, id)), await res(T, id));
  await T.shot('unverified'); off(); off2();
  await T.ev('__settingsQa.ui.offline = false');
  await T.tap(`${row(id)} .lk-ms button`, '重新读取'); await sleep(900);
  ok('读到了就是准的', await now() === was && !(await res(T, id)), await res(T, id));

  off = T.wire.on(CLAUDE, { hang: true });
  await T.tap(sw);
  await T.until(`document.querySelector(${JSON.stringify(row(id) + ' .lk-ms.show')})?.textContent.includes('仍在处理')`, '仍在处理', 36_000);
  ok('过了 30 秒：仍在处理，画着新值的空心', /仍在处理/.test(await res(T, id)) && await hollow());
  await T.shot('waiting'); off();
}

/** 假服务器的字段照真接口录的（fixtures/b2b-restart.json）；重启接口的几种回答对着 src/runtime/service-control.mjs 的 requestRestart() 写 */
async function restartFlows(T, ok) {
  const fx = fixtures().find((f) => f.name === 'b2b-restart').replies;
  for (const [at, r] of Object.entries(fx)) T.wire.on(at, { body: r.body });
  let svc = fx['GET /api/admin/service'].body, refuse = null, checking = false;
  let born = Date.now() - 3600_000;   // 运行时长要像真的一样往上走：外壳也靠它认服务器回来没有
  const info = () => ({ ...svc, uptimeSec: Math.round((Date.now() - born) / 1000) });
  T.wire.on('GET /api/admin/service', () => ({ body: info() }));
  T.wire.on('POST /api/admin/service/restart', (q) => {
    if (refuse) return { status: 409, body: { error: refuse } };
    if (checking) return { body: { ok: true, restart: svc.restart, checking: true } };
    if (q.body.mode === 'idle') { svc = { ...svc, restart: { ...svc.restart, pending: true, since: 1, reason: 'restart', live: svc.liveTurns } }; return { body: { ok: true, restart: svc.restart, live: svc.liveTurns } }; }
    if (q.body.mode === 'cancel') { svc = { ...svc, restart: { ...svc.restart, pending: false } }; return { body: { ok: true, restart: svc.restart } }; }
    setTimeout(() => { svc = { ...svc, pid: 5000, liveTurns: 0 }; born = Date.now(); }, 3000);
    return { body: { ok: true, restart: { ...svc.restart, going: true, reason: 'restart' } } };
  });
  const sent = () => T.wire.since(0, (q) => q.path === '/api/admin/service/restart').map((q) => q.body.mode);
  // 手机：根页「服务器」一组里的一行，确认从底部升起；宽屏：首页「服务器」一节里的一行，确认就在它下面展开。内容是同一份
  const PEND = '.ss :is(.side, .pg.top[data-layer="home"]) .lk-it:has(.lk-ks)', BOX = '.ss .rs', btn = `${BOX} .lk-btn`, said = () => T.text(BOX), opened = async () => (await T.count(BOX)) > 0;
  // 提示条浮在底部，正好压着要点的地方：等它走了再点
  const calm = () => T.until(`!document.querySelector('.lt-inner')`, '提示条收起', 12_000);
  const ring = async (text = '重新启动') => { await calm(); await T.tap(`${PEND} .lk-tb`, text); await T.until(`[...document.querySelectorAll('${btn}.pri')].some(__q.seen)`, '读完'); await sleep(450); };
  const closedBox = async () => { await sleep(500); return !(await opened()); };
  await fresh(T);
  await T.until(`[...document.querySelectorAll('${PEND}')].some(__q.seen)`, '待重启的提示', 8000);
  ok('根页或首页提示待重启', /1 项更改在重启后生效/.test(await T.text(PEND)), await T.text(PEND));
  await T.shot('pending');
  await ring();
  ok('写明几轮对话、断开多久、临时地址会变', /等待进行中的 2 轮对话/.test(await said()) && /中断 2 轮对话/.test(await said()) && /断开数秒/.test(await said()) && /临时地址/.test(await said()), await said());
  await sleep(900); ok('读到以后变高了：按钮也在看得见的地方', await T.ev(`(() => { const b = [...document.querySelectorAll('${btn}.pri')].find(__q.seen).getBoundingClientRect(); return b.bottom <= innerHeight - 8; })()`));
  ok('缺省选的是不打断对话的那一种', (await T.text(`${BOX} [aria-checked="true"]`)).startsWith('对话结束后'));
  ok('确认登记了返回层', same(await layers(T), ['settings:dialog', 'settings']), await T.trace());
  await T.shot('dialog');
  await T.back(); ok('返回先收确认', await closedBox() && await ui(T, 'settingsOpen'));
  await ring(); await T.tap(btn, '重新启动');
  ok('对话结束后：发 idle，确认收起', await closedBox() && same(sent(), ['idle']), sent());
  ok('叫它的那一处换成正在等什么', (await T.text(`${PEND} .lk-tb`)) === '等待 2 轮对话结束…', await T.text(`${PEND} .lk-tb`));
  await ring('等待 2 轮');
  ok('再打开写着已安排', /已安排在对话结束后重新启动/.test(await said()), await said());
  await T.shot('dialog-waiting');
  await T.tap(btn, '取消等待'); await sleep(400);
  ok('取消等待：发 cancel，回到两个选择', same(sent(), ['idle', 'cancel']) && await T.count(`${BOX} [role="radio"]`) === 2);
  checking = true; await T.tap(btn, '重新启动');
  ok('服务器还在核对有没有对话：收起确认，不干等', await closedBox()); checking = false;
  await ring();
  refuse = '当前经临时地址连接，重新启动后地址会改变，请在服务器本机上操作。';
  const now = async () => { await calm(); if (await T.has(`${BOX} [role="radio"]`, '立即')) await T.tap(`${BOX} [role="radio"]`, '立即'); await T.tap(`${btn}.pri`); };
  await now(); await sleep(500);
  ok('被拒绝时照原话写在确认里', (await T.text(`${BOX} .lk-why`)) === refuse, await T.text(`${BOX} .lk-why`));
  await T.shot('dialog-refused'); refuse = null;
  // 发之前还要再数一遍轮数，这时关掉就是取消
  const n0 = sent().length, slow = T.wire.on('GET /api/admin/service', () => ({ wait: 2000, body: info() }));
  await now(); await sleep(400);
  ok('还在数轮数：按钮写着正在核对，另一个是取消', await T.has(btn, '正在核对') && !/可以关闭此窗口/.test(await said()) && await T.has(btn, '取消') && !(await T.has(btn, '关闭')), await said());
  await T.shot('dialog-count');
  await T.tap(btn, '取消'); await sleep(2600); slow();
  ok('这时关掉就是取消：没有发出去', sent().length === n0 && !(await opened()), sent());
  await ring(); await now(); await sleep(500);
  ok('重启中：写着正在重启，不能再点一次', await T.has(btn, '正在重启') && await T.ev(`[...document.querySelectorAll('${btn}')].find((b) => b.textContent.includes('正在重启')).getAttribute('aria-busy')`) === 'true', await said());
  await T.back(); ok('重启中能收起，不挡着人', await closedBox() && await ui(T, 'settingsOpen'));
  await T.ev(`__settingsQa.restart()`); await sleep(500); ok('再打开看到的还是正在重启', await T.has(btn, '正在重启')); await T.tap(btn, '关闭');
  await T.until(`[...document.querySelectorAll('body *')].some((e) => e.textContent === '已重启服务器')`, '换了进程号才算回来', 15_000);
  ok('服务器回来后用提示条说', true);

  // 对话框开着时设置被别处关掉：下次打开不能带着上次的轮数自己冒出来
  const call = async () => { await T.ev(`void __settingsQa.restart()`); await T.until(`[...document.querySelectorAll('${btn}.pri')].some(__q.seen)`, '读完'); await sleep(450); };
  await call();
  ok('没有对话在跑', /当前没有运行中的对话/.test(await said()));
  await T.ev('__settingsQa.ui.settingsOpen = false'); await sleep(300); await T.open('device/notify');
  ok('设置被别处关掉再打开：确认没有留着', !(await opened()) && same(await layers(T), ['settings']), await T.trace());
  const n = sent().length;
  await call();
  svc = { ...svc, liveTurns: 3 };
  await now(); await sleep(500);
  ok('点「立即」时轮数变多了：不发，先改文案再问一次', sent().length === n && /已增加，请重新确认.*中断 3 轮对话/.test(await said()), await said());
  await T.shot('dialog-more'); await T.back(); await sleep(200);
  svc = { ...svc, supervisor: null };
  await T.ev(`__settingsQa.restart()`); await T.until(`/本机/.test(document.querySelector('${BOX}')?.textContent || '')`, '说明'); await sleep(300);
  ok('没有手段时只说明，给关闭', !(await T.has(btn, '重新启动')) && await T.has(btn, '关闭'));
}

const type = async (T, text) => { await T.tap('.ss .pg.top textarea'); await T.key('ctrl+a'); await T.type(text); await T.ev('document.activeElement.blur()'); };
const box = (T) => T.has('.ss .lk-pop', '保存更改？');
/** 草稿登记在 dev/draft 的面板里，跟着组件走 */
async function leaveAway(T, ok) {
  await sampler(T, 'dev/draft'); await type(T, '改过');
  ok('头图代替大标题，标题留给读屏', await T.count('.ss .pg.top [data-hero="dev/draft"]') === 1 && await T.title() === '草稿跟着组件走');
  await T.tap('.ss .pg.top button', '往里走一层'); await T.still();
  ok('往里走不问', await T.title() === '整表保存的子页' && !(await box(T)));
  await T.back(); await T.still();
  ok('从里面返回也不问，草稿还在', !(await box(T)) && await T.title() === '草稿跟着组件走' && await T.ev(`document.querySelector('.ss .pg.top textarea').value`) === '改过');
  await T.tap('.ss .pg.top .tabs [role="tab"]', '别的'); await sleep(300);
  ok('换到别的标签会卸掉它：先问', await box(T)); await T.tap('.ss .lk-pop .lk-btn', '继续编辑'); await sleep(200);
  for (const [how, go] of [['直达还没搬的页（旧名字）', `__settingsQa.open('claude')`], ...(LEGACY ? [['直达还没搬的页（新地址）', `__settingsQa.open('${LEGACY}')`]] : []), ['直达首页', `__settingsQa.open('root')`], ['直达认不得的名字', `__settingsQa.open('no-such')`], ['直达已搬的页', `__settingsQa.open('device/notify')`], ['「返回旧版设置」', `(document.activeElement?.blur(), __settingsQa.choose('old'))`]]) {
    T.ev(`void ${go}`); await T.until(`document.querySelector('.ss .lk-pop')`, '询问框', 8000).catch(() => {}); await sleep(300);   // 旧外壳要先取到手才问
    const asked = await box(T);
    ok(`${how}：先问，还停在原处`, asked && await host(T) === 'new' && await T.title() === '草稿跟着组件走', await T.title());
    if (asked) { await T.tap('.ss .lk-pop .lk-btn', '继续编辑'); await sleep(700); }   // 等焦点回到文本框：还在路上时失焦不算数
    ok(`${how}：继续编辑就不走，草稿还在`, await host(T) === 'new' && await T.ev(`document.querySelector('.ss .pg.top textarea')?.value`) === '改过' && await T.ev(`localStorage.getItem('bridge-settings-shell')`) === 'new');
  }
  if (!LEGACY) return;
  T.ev(`void __settingsQa.open('${LEGACY}')`); await sleep(400); await T.tap('.ss .lk-pop .lk-btn', '放弃');
  await T.until(`document.querySelector('.settings.ios')`, '旧外壳');
  ok('放弃以后换到旧版那一页', await host(T) === 'old');
}

async function offlineReal(T, ok) {
  await sampler(T); await sleep(1500);
  const id = 'claude.promptSuggestions', dis = () => T.ev(`document.querySelector('${row(id)} [role="switch"]')?.disabled`);
  await T.until(`document.querySelector('${row(id)} [role="switch"]')`, '注册表的行');
  await T.back(); await T.still();
  const full = await T.count('.ss .side .lk-nr');
  await T.offline(true); await T.ev(`fetch('/healthz').catch(() => {})`); await sleep(300);
  await T.open(`dev/rows@${id}`); await sleep(1200);
  ok('断网时进页：停住，标着旧数据', await dis() === true && await T.has('.ss .pg.top .alert', '的数据') && !(await T.count('.ss .pg.top .alert button')));
  const from = T.wire.log.length;
  await T.offline(false);
  await T.until('!__settingsQa.ui.offline', '认出连上了', 40_000);
  await T.until(`document.querySelector('${row(id)} [role="switch"]')?.disabled === false`, '自己恢复', 8000).catch(() => {});
  ok('连上后自己重读，开关能动了', await dis() === false && T.wire.since(from, (q) => q.path === '/api/claude/settings').length > 0);
  await T.back(); await T.still(); await sleep(600);
  ok('根页的入口没有少', await T.count('.ss .side .lk-nr') === full, [await T.count('.ss .side .lk-nr'), full]);
  // 没有断线、只是这一次没读到：页顶给「重试」
  const off = T.wire.on('GET /api/claude/settings', { status: 502, body: {} });
  await T.open('device/general'); await T.open(`dev/rows@${id}`); await sleep(900);
  ok('没断线、只是没读到：页顶有「重试」', await T.has('.ss .pg.top .alert button', '重试') && await dis() === true);
  off(); await T.tap('.ss .pg.top .alert button', '重试'); await sleep(900);
  ok('点了就恢复', await dis() === false);
}

async function offlineSearch(T, ok) {
  await sampler(T); await T.back(); await T.still();
  const GET = 'GET /api/claude/settings', r = '.ss .side [data-row="claude.promptSuggestions"]', dis = () => T.ev(`document.querySelector('${r} [role="switch"]')?.disabled`);
  await T.offline(true); await T.ev(`fetch('/healthz').catch(() => {})`);
  await search(T, '输入建议'); await T.until('__settingsQa.ui.offline', '认出断线了'); await sleep(900);
  ok('断线时：停住，写明是旧数据，不给没有用的按钮', await dis() === true && (await T.text(`${r} .lk-ms`)) === '旧数据', await T.text(`${r}`));
  await T.shot('offline-search');
  const from = T.wire.log.length;
  await T.offline(false); await T.until('!__settingsQa.ui.offline', '认出连上了', 40_000); await T.until(`document.querySelector('${r} [role="switch"]')?.disabled === false`, '自己恢复', 4000).catch(() => {});
  ok('连上后自己重读，开关能动', await dis() === false && T.wire.since(from, (q) => `${q.method} ${q.path}` === GET).length > 0);
  const off = T.wire.on(GET, { status: 502, body: {} });
  await search(T, '输入建'); await search(T, '通用'); await search(T, '输入建议'); await sleep(900);
  ok('没断线、只是没读到：行上有「重新读取」', await dis() === true && /旧数据\s*重新读取/.test(await T.text(`${r} .lk-ms`) || ''), await T.text(`${r}`));
  off(); await T.tap(`${r} .lk-ms button`, '重新读取'); await sleep(900);
  ok('点了就恢复', await dis() === false && !(await T.count(`${r} .lk-ms.show button`)));
}

async function offlineTyping(T, ok) {
  await sampler(T, 'dev/rows@claude.branchPrefix'); await sleep(700);
  const id = 'claude.branchPrefix', box = (r) => T.ev(`document.querySelector('${row(r)} input')?.value`), focused = (r) => T.ev(`document.activeElement === document.querySelector('${row(r)} input')`);
  const saves = () => T.wire.since(0, (q) => `${q.method} ${q.path}` === CLAUDE).map((q) => q.body);
  const was = await box(id), off = (v) => T.ev(`__settingsQa.ui.offline = ${v}`);
  const write = async (r, s) => { await T.tap(`${row(r)} input`); await T.key('ctrl+a'); await T.type(s); };
  await write(id, 'abc'); await off(true); await sleep(250);
  ok('断线那一下：字还在，光标也还在', await box(id) === 'abc' && await focused(id), await box(id));
  await T.type('d'); await T.ev('document.activeElement.blur()'); await sleep(250);
  ok('离开输入框：字留着，写明尚未保存，没有当作提交', await box(id) === 'abcd' && (await res(T, id)) === '尚未保存' && !saves().length, [await box(id), await res(T, id), saves()]);
  await T.shot('offline-typing');
  await off(false); await sleep(900);
  ok('连上以后字还在，由人自己保存', await box(id) === 'abcd' && /尚未保存\s*保存/.test(await res(T, id)) && !saves().length, [await box(id), await res(T, id)]);
  await T.tap(`${row(id)} .lk-ms button`, '保存'); await sleep(900);
  ok('点了才发', same(saves(), [{ patch: { branchPrefix: 'abcd' } }]) && await box(id) === 'abcd' && !(await res(T, id))?.includes('尚未保存'), [saves(), await box(id), await res(T, id)]);
  await write(id, 'zzz'); await off(true); await T.ev('document.activeElement.blur()'); await off(false); await sleep(900);
  await T.tap(`${row(id)} input`); await sleep(100);
  ok('点回去接着写的还是那几个字', await box(id) === 'zzz');
  await T.key('escape'); await sleep(200);
  ok('Esc 放弃：回到原来的值', await box(id) === 'abcd' && !/尚未保存/.test(await res(T, id) || ''), await box(id));
  await T.ev(`fetch('/api/claude/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"patch":{"branchPrefix":null}}' })`);
  // 数字框一样
  await T.open('dev/rows@demo.limit'); await write('demo.limit', '12'); await off(true); await T.ev('document.activeElement.blur()'); await sleep(250);
  const cell = () => T.ev(`__settingsQa.plan().then((m) => m.cell('demo.limit').value)`);
  ok('数字框：留着，没有提交', await box('demo.limit') === '12' && await cell() === null && (await res(T, 'demo.limit')) === '尚未保存', [await box('demo.limit'), await res(T, 'demo.limit')]);
  await off(false); await sleep(200); await T.tap(`${row('demo.limit')} .lk-ms button`, '保存'); await sleep(1700);
  ok('数字框：连上后保存', await cell() === 12 && was !== undefined);
  // 整表保存的行本来就进草稿
  await T.open('dev/sub'); await write('demo.formDay', '9'); await off(true); await T.ev('document.activeElement.blur()'); await sleep(200);
  ok('整表保存的行：照旧进草稿', (await T.text('.ss .pg.top .lk-sbar > span')) === '1 项未保存的更改' && await box('demo.formDay') === '9');
  await off(false); await T.tap('.ss .pg.top .lk-sbar button', '还原');
}

const latency = (T, ms) => T.pg.send('Network.emulateNetworkConditions', { offline: false, latency: ms, downloadThroughput: -1, uploadThroughput: -1 });
async function bundleAway(T, ok) {
  const done = () => T.until('!__settingsQa.host.fetching', '下载完', 30_000);
  const start = async () => { await T.ev(`localStorage.removeItem('bridge-settings-shell')`); await T.load(''); await T.ev('window.__here = 1'); await T.open('tail/about'); };
  const go = async () => { await latency(T, 700); await goBack(T); await T.until('__settingsQa.host.fetching', '开始下载'); };
  try {
    await start(); await go();
    await T.open('device/general', false); await sleep(500); await latency(T, 0); await done(); await sleep(400);
    ok('去了别的页：不换，提示可用，不记下选择', await host(T) === 'new' && await T.title() === '通用' && await T.has('body *', '旧版设置已可用') && await chosen(T) === null, [await host(T), await T.title(), await chosen(T)]);
    await T.shot('away');
    await T.open('tail/about'); await goBack(T); await T.until(`document.querySelector('.settings.ios')`, '旧外壳', 4000);
    ok('回来再点一下就换', await host(T) === 'old' && await chosen(T) === 'old');

    await start(); await go();
    await T.open('tail/feedback', false); await sleep(700);
    const area = '.ss .pg.top textarea';
    await T.tap(area); await T.type('写了一半的反馈'); await latency(T, 0); await done(); await sleep(400);
    ok('写着字：不换，字还在', await host(T) === 'new' && await T.ev(`document.querySelector('${area}')?.value`) === '写了一半的反馈', await host(T));

    // 走开以后才取失败：不能为它整页刷新，刷新会带走写了一半的字
    await start(); await T.pg.send('Network.setBlockedURLs', { urls: ['*components/settings/ios/RootPages.svelte*'] }); await go();
    await T.open('device/general', false); await sleep(300); await latency(T, 0); await done(); await sleep(1500);
    ok('走开以后才取失败：不刷新，留在原处', await T.ev('window.__here') === 1 && await host(T) === 'new' && await T.title() === '通用', await T.ev('window.__here'));
  } finally { await T.pg.send('Network.setBlockedURLs', { urls: [] }); await latency(T, 0); }
}

async function bundleSlow(T, ok) {
  await T.load(''); await noReload(T); await T.open('tail/about');
  const block = (on) => T.pg.send('Network.setBlockedURLs', { urls: on ? OLD_URLS : [] });
  try {
    await block(true);
    await goBack(T); await sleep(1500);
    ok('取不到：新设置留在原处，说明原因，开关没改', await host(T) === 'new' && await T.title() === '关于' && await T.has('body *', '无法加载旧版设置，请稍后重试') && await chosen(T) === null);
    await block(false); await latency(T, 700);
    await goBack(T); await sleep(300);
    ok('正在取：新设置还在', await host(T) === 'new' && await T.ev('__settingsQa.host.fetching'));
    await T.shot('fetching'); await latency(T, 0);
    await T.until(`__settingsQa.host.show === 'old'`, '换过去', 30_000); ok('取到了才换', await chosen(T) === 'old');
  } finally { await block(false); await latency(T, 0); }
  // 开关已经是旧版、还没下好
  await block(true); await T.load(''); await sleep(1500);
  await block(false); await latency(T, 900);
  await T.ev(`void __settingsQa.open('device/notify')`); await sleep(700);
  ok('等着的时候有提示，不挡住底下', await host(T) === '' && await T.has('[role="status"]', '正在加载设置'));
  await T.shot('waiting');
  await T.key('escape'); await sleep(150);
  ok('等着的时候按 Esc：不开了', !(await ui(T, 'settingsOpen')) && !(await layers(T)).length, await T.trace());
  await T.ev(`void __settingsQa.open('device/notify')`); await sleep(300);
  const was = await ui(T, 'screen');
  await T.ev(`__settingsQa.ui.screen = ${JSON.stringify(was === 'home' ? 'claude' : 'home')}`); await sleep(200);
  ok('去了别的分页：不开了，要去的那一页也不留给下次', !(await ui(T, 'settingsOpen')) && !(await layers(T)).length);
  await latency(T, 0); await sleep(2500);
  ok('下载完也不会突然盖上来', await host(T) === '');
  await T.ev(`__settingsQa.open(null)`); await T.until(`document.querySelector('.settings.ios')`, '旧外壳', 8000); await sleep(400);
  ok('下次打开停在首页', (await oldAt(T)).phone === '设置' || !(await oldAt(T)).phone, await oldAt(T));
}

async function unreadRows(T, ok) {
  await sampler(T);
  ok('还在读：标签照常，值是一截点线，不画开关', !(await T.count(`${row('demo.reading')} [role="switch"]`)) && await T.count('.ss .pg.top [data-sec="unread"] .lk-ghost') === 2);
  ok('读取失败：页顶说明并给重试，那一行写「—」，不画成「关闭」', !(await T.count(`${row('demo.sad')} [role="switch"]`)) && (await T.text(`${row('demo.sad')} .lk-vl`)) === '—' && await T.has('.ss .pg.top .alert', '读取失败'));
  await T.open('dev/rows@unread'); await T.shot('unread');
  await T.tap('.ss .pg.top .alert button', '重试'); await T.until(`document.querySelector('${row('demo.sad')} [role="switch"]')`, '读到了', 4000);
  ok('重试后画出真的值', await on(T, 'demo.sad') === 'true');
  await T.open('dev/ext'); await sleep(700);
  ok('扩展取不到：读取失败加重试，不是一直空着', /读取失败.*重试/.test(await T.text('.ss .pg.top .alert') || ''), await T.text('.ss .pg.top'));
  await T.ev('__demo.extFail = false'); await T.tap('.ss .pg.top .alert button', '重试');
  await T.until(`document.querySelector('${row('demo.extOn')} [role="switch"]')`, '扩展进来了', 4000);
  const n = () => T.ev(`Number(document.querySelector('${row('demo.ext')} .lk-vl').textContent)`), n0 = await n(); await sleep(700);
  ok('第一次进页就在轮询', await T.ev('__demo.opens') === 1 && await n() > n0, [n0, await n()]);
  await T.back(); await T.still(); await sleep(100);
  ok('离开就收尾', await T.ev('__demo.closes') === 1);
}

async function wholeList(T, ok) {
  await sampler(T, 'dev/rows@demo.agents'); await sleep(500);
  const id = (x) => `demo.agents:${x}`, sw = (x) => `${row(id(x))} [role="switch"]`, dis = (x) => T.ev(`document.querySelector('${sw(x)}').disabled`), hollow = (x) => T.count(`${row(id(x))} .lk-sw.pend`);
  await T.ev('__demo.refuse = true');
  await T.tap(sw('codex')); await sleep(300);
  ok('正在保存：只有那一项变空心，别的项点不动、值不变', await hollow('codex') === 1 && !(await hollow('claude')) && !(await hollow('agy')) && await dis('claude') && await dis('agy') && await on(T, id('claude')) === 'true');
  await T.shot('whole-saving');
  await T.until(`document.querySelector('${row(id('codex'))} .lk-ms.err.show')`, '没写成', 5000);
  ok('没写成：只画在那一项上', await T.count(`${row('demo.agents')} .lk-ms.err.show`) === 1 && await on(T, id('codex')) === 'true' && !(await dis('claude')));
  await T.shot('whole-failed');
  await T.ev('__demo.refuse = false'); await T.tap(`${row(id('codex'))} button`, '重试'); await sleep(1600);
  ok('重试改的还是它，别的项没动', same(await Promise.all(['claude', 'codex', 'agy'].map((x) => on(T, id(x)))), ['true', 'false', 'false']) && !(await T.count(`${row('demo.agents')} .lk-ms.show`)));
}

async function formSave(T, ok) {
  await sampler(T, 'dev/sub');
  const plus = () => T.tap(`${row('demo.form')} button`, '增加'), bar = () => T.text('.ss .pg.top .lk-sbar > span'), val = (k) => T.ev(`__settingsQa.plan().then((m) => m.cell('${k}').value)`);
  await plus(); await T.tap(`${row('demo.formOn')} [role="switch"]`); await sleep(200);
  ok('填的时候不问', await alertBox(T) === 0 && await bar() === '2 项未保存的更改');
  await T.tap('.ss .pg.top .lk-sbar button', '保存'); await sleep(500);
  ok('保存时先问确认', await alertBox(T) === 1); await T.shot('form-confirm');
  await T.key('escape'); await sleep(500);
  ok('不答应：一项都没存，草稿还在', await val('demo.form') === 5 && await val('demo.formOn') === false && await bar() === '2 项未保存的更改');
  await T.tap('.ss .pg.top .lk-sbar button', '保存'); await sleep(500); await T.tap('[role="alertdialog"] button', '开放'); await sleep(250);
  await plus(); await sleep(1200);
  ok('保存期间又加了一：先存上的是 6，新填的 7 还在草稿里', await val('demo.form') === 6 && await val('demo.formOn') === true && await bar() === '1 项未保存的更改' && (await T.text(`${row('demo.form')} .lk-stv b`)) === '7', [await val('demo.form'), await bar()]);
  await T.tap('.ss .pg.top .lk-sbar button', '保存'); await sleep(1300);
  ok('再存一次就都存上了', await val('demo.form') === 7 && !(await T.count('.ss .pg.top .lk-sbar')));
}

async function focusFollows(T, ok) {
  await fresh(T);
  const at = () => T.ev(`(() => { const e = document.activeElement; return e === document.body ? 'BODY' : e.tagName + ' ' + (e.getAttribute('data-row') || e.getAttribute('aria-label') || e.textContent.trim().slice(0, 12)); })()`);
  await sleep(200); ok('打开设置：焦点在标题上', await at() === 'H1 设置', await at());
  await T.ev(`[...document.querySelectorAll('.ss .side .lk-nr')].find((e) => e.textContent.includes('通知')).focus()`);
  await T.key('enter'); await T.still(); await sleep(100);
  ok('键盘回车进页：焦点在新页标题', await at() === 'H1 通知', await at());
  await T.ev(`document.querySelector('${row('notify.tone')} .lk-hb').focus()`); await T.key('enter'); await T.still(); await sleep(100);
  ok('选择页也是', await at() === 'H1 提示音', await at());
  await T.key('escape'); await T.still(); await sleep(100);
  ok('返回：还给当初那一行', (await at()).startsWith('BUTTON 提示音'), await at());
  await T.key('escape'); await T.still(); await sleep(100);
  ok('退到根页也是', (await at()).startsWith('BUTTON') && (await at()).includes('通知'), await at());
  await T.ev('__settingsQa.sampler()'); await T.open('dev/rows'); await T.tap(`${row('demo.rename')} .lk-hb`); await sleep(400);
  ok('弹层有标题，读屏念得出', await T.ev(`document.querySelector('.ss .lk-pop').getAttribute('aria-label')`) === '重命名设备' && (await T.text('.ss .lk-pop h2')) === '重命名设备' && (await T.text('.ss .lk-pop')).includes('弹层的正文'));
  await T.shot('sheet'); await T.back(); await sleep(300);
  ok('关掉以后焦点回到那一行', (await at()).includes('重命名'), await at());
}

async function addPage(T, ok) {
  T.wire.on('GET /api/app/changelog', { body: { latest: { code: 999 }, newer: 3 } });
  await T.ev(`localStorage.setItem('bridge-settings-shell', 'new'); localStorage.setItem('bridge.changelog.seen:' + location.origin, '900')`);
  await T.load(''); await T.open(null); await sleep(600);
  ok('「关于」画待处理的记号，不写件数', await T.ev(`(() => { const e = [...document.querySelectorAll('.ss .side .lk-nr')].find((x) => x.querySelector('.lk-nl').textContent.trim() === '关于'); return !!e.querySelector('.lk-ks'); })()`));
  await T.shot('about-dot');
  await T.tap('.ss .side .lk-nr', '添加分页'); await T.still(); await sleep(1800);
  const top = await T.ev(`(() => { const h = document.querySelector('.ss .pg.top [data-sec="pages"]'); return h ? Math.round(h.getBoundingClientRect().top) : null; })()`);
  ok('停在管理插件的「分页」那一节，不是页顶', top !== null && top < 420, top);
  await T.shot('add-page');
}

/** 一段时间里问过两次以上的接口。探针和账号池各问一次账号名单，是已知的 */
const twice = (T, from) => { const n = {}; for (const q of T.wire.since(from, (x) => x.method === 'GET')) n[q.path + q.search] = (n[q.path + q.search] || 0) + 1; return Object.entries(n).filter(([k, v]) => v > (k === '/api/admin/claude-accounts' ? 2 : 1)); };
async function askOnce(T, ok) {
  await T.ev(`localStorage.setItem('bridge-settings-shell', 'new')`); await T.load(''); await sleep(4000);   // 主页自己开机那一轮先走完
  let from = T.wire.log.length;
  await T.open(null); await sleep(2500);
  ok('打开设置：没有哪个接口问了两遍', !twice(T, from).length, twice(T, from));
  await sleep(1500); from = T.wire.log.length;
  for (const s of ['对', '对话', '对话字', '对话字号', '模', '模型', '账号', '通知']) await search(T, s);
  await sleep(800);
  ok('逐字搜索：没有哪个接口问了三遍以上', !twice(T, from).filter(([, v]) => v > 2).length, twice(T, from));
  ok('打开和搜索都不碰 dimensio 的接口', !T.wire.log.some((q) => q.path.startsWith('/api/harness/api')));
  await T.back(); await T.open('server/network'); await sleep(2500); from = T.wire.log.length;
  await sleep(11_500);
  ok('停在网络页：不重读概况的资源与对话', !T.wire.since(from, (q) => /\/api\/admin\/(service|active)$/.test(q.path)).length, T.wire.since(from, () => true).map((q) => q.path));
}

/**
 * 卸掉的界面还被谁拿着的话，节点只增不减：一整棵手机版的设置一千五百多个节点。先各进两次，让缓存、懒加载的都到位再量。
 * 外观页不在里面：开发构建会把 {@const} 提前读一遍，那一页只在开发构建里漏，正式构建量过是零
 */
async function noLeak(T, ok) {
  await fresh(T); await T.ev('__settingsQa.ui.settingsOpen = false'); await sleep(400);
  const nodes = async () => { for (let i = 0; i < 4; i++) { await T.pg.send('HeapProfiler.collectGarbage'); await sleep(150); } return (await T.pg.send('Performance.getMetrics')).metrics.find((m) => m.name === 'Nodes').value; };
  const once = (p) => T.ev(`(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); __settingsQa.open(${JSON.stringify(p)}); await w(900); __settingsQa.ui.settingsOpen = false; await w(300); })()`);
  await T.pg.send('Performance.enable'); await T.pg.send('HeapProfiler.enable');
  for (const p of ['device/notify', 'server/overview', 'agents/claude', 'server/members', 'server/network', 'agents/agy/tools']) {
    await once(p); await once(p);
    const a = await nodes(); for (let i = 0; i < 4; i++) await once(p);
    const per = Math.round((await nodes() - a) / 4);
    ok(`${p}：开关一次不多留节点`, per < 200, `每次多 ${per} 个`);
  }
}
