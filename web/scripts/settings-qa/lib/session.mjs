// 拨测与外壳演练共用：起实例、起无头浏览器、按档仿真、拦请求、在设置里点来点去。
// 浏览器同一时间只开一个：几个一起跑会把机器烧热，也会互相抢前台，动画走不完。
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { HERE as PQA, QA_ROOT, pidFile, readJson, sleep } from '../../preview-qa/lib/paths.mjs';
import { instanceName, sameRepo } from '../../preview-qa/lib/instance.mjs';
import { newSession } from '../../preview-qa/gestures.mjs';

export { sleep };

/** 拨测按类名找的几样，都是控件自己的，换控件（settings/ui.js）时只改这里 */
export const SEL = {
  line: '.lk-hb',                      // 整行可点的那个按钮
  reset: '.lk-rst button',             // 「恢复默认」：鼠标停在行上才出
  option: '.lk-mn [role="option"]',    // 行内下拉弹出来的选项
  pick: '.lk-pkl [role="radio"]',      // 触屏上推入的选择页
  folded: '.lk-sec > .lk-it > .lk-hb[aria-expanded="false"]:not([aria-haspopup])',
  ask: '[role="alertdialog"]',         // 行下的确认（手机从底部升起）
};
const DEV = path.join(PQA, 'dev.mjs');

const PHONE_UA = 'Mozilla/5.0 (Linux; Android 16; SM-S9370) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.7570.0 Mobile Safari/537.36';
const touch = { touch: true, mobile: true, ua: PHONE_UA, theme: 'light' }, mouse = { touch: false, mobile: false, theme: 'light' };
/** 档：query 加在地址后面；android 装安卓桥的桩 */
export const PROFILES = {
  phone: { title: '手机网页 393×800', w: 393, h: 800, dpr: 2, sat: 32, sab: 16, ...touch },
  android: { title: '安卓 App 393×800', w: 393, h: 800, dpr: 2, sat: 32, sab: 16, android: true, ...touch },
  web: { title: '电脑网页 1081×704', w: 1081, h: 704, dpr: 1, ...mouse },
  client: { title: '桌面客户端 1081×704', w: 1081, h: 704, dpr: 1, query: 'dmock', ...mouse },
  wide: { title: '宽屏触屏 1081×704', w: 1081, h: 704, dpr: 1.5, ...touch },
};

/** 本工作树的实例：在跑就用它，没有就起一个。started 为真的由调用方收掉 */
export function instance({ auth = false, ttl = 60 } = {}) {
  const name = instanceName({ auth });
  const dev = (...args) => execFileSync(process.execPath, [DEV, ...args, ...(auth ? ['--auth'] : [])], { encoding: 'utf8', windowsHide: true });
  const alive = () => { const i = readJson(pidFile(name)); if (!i || !sameRepo(i.repo)) return null; try { process.kill(i.backend.pid, 0); process.kill(i.vite.pid, 0); return i; } catch { return null; } };
  let info = alive();
  const started = !info;
  if (!info) { const out = dev('start', '--ttl', String(ttl)); info = alive(); if (!info) throw new Error('实例没起来：\n' + out.slice(-800)); }
  return { ...info, started, accounts: auth ? readJson(info.auth) : null, stop: () => dev('stop') };
}

// 安卓桥的桩：只有设置用得到的几个方法，照 MainActivity 的 @JavascriptInterface。别的方法没有就是 undefined，和旧 App 一样
const ANDROID = `(() => {
  const calls = [], keep = {};
  const rec = (n) => (...a) => { calls.push([n, ...a]); };
  const S = { battery: false, canInstall: false, update: { state: 'none' }, control: false, access: false, ime: false, shell: false,
    policy: { estopKey: true, keyFilter: true, appScope: 'all', allowed: [{ pkg: 'com.example.notes', label: '示例记事本' }, { pkg: 'com.example.maps', label: '' }] } };
  const flip = (n, k, v) => () => { calls.push([n]); S[k] = v; };
  window.__android = { calls, S };
  window.AndroidStore = { get: (k) => keep[k] ?? null, set: (k, v) => { keep[k] = v; }, remove: (k) => { delete keep[k]; },
    postSessionNotice: rec('postSessionNotice'), noticeAlert: rec('noticeAlert'), previewNoticeTone: rec('previewNoticeTone'), previewNoticeVibe: rec('previewNoticeVibe'), pickNoticeTone: rec('pickNoticeTone'),
    openNotificationSettings: rec('openNotificationSettings'), isIgnoringBattery: () => S.battery, requestIgnoreBattery: rec('requestIgnoreBattery'),
    startAgentWatch: rec('startAgentWatch'), stopAgentWatch: rec('stopAgentWatch'), openPluginPage: rec('openPluginPage'),
    appVersionCode: () => 1000, appVersionName: () => '11.87', appInfo: () => JSON.stringify({ code: 1000, name: '11.87', firstInstall: Date.UTC(2026, 6, 14, 12), lastUpdate: Date.UTC(2026, 11, 20, 12), sdk: 36, release: '16', brand: 'Example', model: 'Phone', canInstall: S.canInstall }),
    updateState: () => JSON.stringify(S.update), autoFetchUpdate: (url, code) => { calls.push(['autoFetchUpdate', code]); S.update = { state: 'downloading', code, pct: 0 }; },
    cancelUpdate: () => { calls.push(['cancelUpdate']); S.update = { state: 'none' }; }, installPending: rec('installPending'), openInstallPermission: rec('openInstallPermission'),
    startPhoneControl: flip('startPhoneControl', 'control', true), stopPhoneControl: flip('stopPhoneControl', 'control', false), isPhoneControlRunning: () => S.control,
    isAccessibilityEnabled: () => S.access, openAccessibilitySettings: rec('openAccessibilitySettings'), isBridgeImeEnabled: () => S.ime, isBridgeImeDefault: () => false, openImeSettings: rec('openImeSettings'), showImePicker: rec('showImePicker'), openAppDetails: rec('openAppDetails'),
    startFloatingShell: flip('startFloatingShell', 'shell', true), stopFloatingShell: flip('stopFloatingShell', 'shell', false), isFloatingShellRunning: () => S.shell,
    getPhonePolicy: () => JSON.stringify(S.policy), setPhoneEstopKey: (v) => { calls.push(['setPhoneEstopKey', v]); S.policy.estopKey = v; }, setPhoneAppScope: (v) => { calls.push(['setPhoneAppScope', v]); S.policy.appScope = v; },
    removePhoneAllowedApp: (p) => { calls.push(['removePhoneAllowedApp', p]); S.policy.allowed = S.policy.allowed.filter((a) => a.pkg !== p); } };
})();`;

/** 挂在页面里的小工具 */
const PAGE = `window.__q = {
  /** 一行的标签：不带后面的小签，搜索词加粗拆开的也拼回来 */
  name: (e) => { const c = e.cloneNode(true); c.querySelectorAll('em').forEach((x) => x.remove()); return c.textContent.trim(); },
  asking: () => [...document.querySelectorAll('[role="alertdialog"]')].find((e) => __q.seen(e)) || null,
  top: () => document.querySelector('.ss .pg.top') || document.querySelector('.ss .side:not(.gone)'),
  seen: (e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[inert]'); },
  hash: (o) => JSON.stringify(o),
  store: () => Object.fromEntries(Object.keys(localStorage).sort().map((k) => [k, localStorage.getItem(k)])),
  /** 横向溢出、被裁掉又没有渐隐的字；第二行与出错的原因折满三行还放不下的也算（触屏上没有别的办法看全）：量的是当前这一页。行自己左右各外扩 12，在页边里 */
  overflow: () => { const out = [], root = document.querySelector('.ss'), w = innerWidth; if (!root) return out;
    for (const box of [document.querySelector('.ss .pg.top .scroll'), document.querySelector('.ss .side:not(.gone) .scroll')]) {
      if (!box || !__q.seen(box)) continue;
      if (box.scrollWidth > box.clientWidth + 1) out.push('横向能滚 ' + (box.scrollWidth - box.clientWidth) + 'px');
      const r = box.getBoundingClientRect();
      for (const e of box.querySelectorAll('button, .lk-it, .lk-rw, .lk-lt, .lk-sb, .lk-ms.err > span, .lk-nl, h1, h2, input, textarea')) { if (!__q.seen(e) || e.closest('.lk-cds, .lk-fmk')) continue; const b = e.getBoundingClientRect();
        if (b.right > r.right + 1 || b.left < r.left - 1) { out.push('伸出去：' + (e.textContent || e.tagName).trim().slice(0, 24)); }
        else if (e.matches('.lk-sb:not(.lk-pth), .lk-ms.err > span') && e.scrollHeight > e.clientHeight + 1) out.push('说明没写全：' + e.textContent.trim().slice(0, 24));
        else if (e.matches('.lk-lt, .lk-nl') && !('ov' in e.dataset) && e.scrollWidth > e.clientWidth + 1) out.push('被裁：' + e.textContent.trim().slice(0, 24)); } }
    return [...new Set(out)].slice(0, 8); },
};`;

const json = (v) => JSON.stringify(v);

export async function browse(id, { base, query = '', theme, lang, android, reducedMotion = false, shots = '', size } = {}) {
  const P = { ...PROFILES[id], ...(theme ? { theme } : {}), ...(size ? { w: size[0], h: size[1] } : {}), reducedMotion };
  // 触摸仿真里从左缘右滑，浏览器自己也会后退一次，和设置的手势混在一起分不清；真机的系统返回用 back()、popstate() 单独来。
  // 同名开关只认最后一个，preview-qa 那几个也要抄上
  const s = await newSession(P, { extraArgs: ['--disable-features=OverscrollHistoryNavigation,Translate,msEdgeTranslate,msImplicitSignin,msEdgeSyncConsent,msSignInPromo,EdgeSidebar,msUndersideButton'] });
  const { pg, g, edge } = s;
  if (P.android || android) await pg.send('Page.addScriptToEvaluateOnNewDocument', { source: ANDROID });
  await pg.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE });
  await pg.send('Network.enable');

  /* —— 请求 —— rules 从后往前问，第一个给答复的算；都不管的照常发出去 */
  const wire = { log: [], rules: [] };
  const hung = [];
  const reply = async (p, r) => {
    if (r.wait) await sleep(r.wait);
    if (r.hang) { hung.push(p.requestId); return; }
    if (r.fail) { await pg.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'ConnectionFailed' }); return; }
    if (r.pass) { await pg.send('Fetch.continueRequest', { requestId: p.requestId }); return; }
    const text = typeof r.body === 'string' ? r.body : JSON.stringify(r.body ?? {});
    await pg.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: r.status || 200, responseHeaders: [{ name: 'Content-Type', value: typeof r.body === 'string' ? 'text/plain' : 'application/json' }], body: Buffer.from(text).toString('base64') });
  };
  edge.conn.on('Fetch.requestPaused', (p, sid) => {
    if (sid !== pg.sessionId) return;
    const u = new URL(p.request.url), method = p.request.method;
    let body = p.request.postData ?? null;
    try { body = JSON.parse(body); } catch {}
    const q = { method, path: u.pathname, search: u.search, body, at: Date.now() };
    let r = null;
    for (const f of [...wire.rules].reverse()) { r = f(q); if (r) break; }
    wire.log.push({ ...q, ...(r && !r.pass ? { faked: r.hang ? 'hang' : r.fail ? 'fail' : r.status || 200 } : {}) });
    reply(p, r || { pass: true }).catch(() => {});
  });
  await pg.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*', requestStage: 'Request' }] });
  /** 加一条规则，回撤掉它的函数。at 写「方法 路径」，路径可以以 * 结尾；同一个路径按参数分两份的，写上那个参数（…/dispatch?scope=dimensio） */
  wire.on = (at, r) => {
    const [m, whole] = at.split(' '), [p, only = ''] = whole.split('?');
    const f = (q) => (q.method === m && (p.endsWith('*') ? q.path.startsWith(p.slice(0, -1)) : q.path === p) && q.search.includes(only) ? (typeof r === 'function' ? r(q) : r) : null);
    wire.rules.push(f);
    return () => { wire.rules = wire.rules.filter((x) => x !== f); };
  };
  wire.since = (n, only = (q) => q.method !== 'GET') => wire.log.slice(n).filter(only);

  // 下载过的源码：performance 只记得住前 250 条，开发构建里远不够
  const files = [];
  edge.conn.on('Network.requestWillBeSent', (p, sid) => { if (sid === pg.sessionId) files.push(new URL(p.request.url).pathname); });

  let n = 0;
  const T = {
    id, P, pg, g, wire, files, logs: pg.logs, shots: [],
    ev: (src, o) => pg.eval(src, o),
    /** 等一个表达式为真 */
    async until(src, what = src, ms = 8000) {
      const ok = await pg.eval(`(async () => { const t0 = performance.now(); for (;;) { let v; try { v = await (${src}); } catch {} if (v) return v; if (performance.now() - t0 > ${ms}) return null; await new Promise((r) => setTimeout(r, 40)); } })()`, { timeout: ms + 6000 });
      if (!ok) throw new Error('等不到：' + what);
      return ok;
    },
    /** 打开一个地址，等应用起来 */
    async load(q = '', { ready = `window.__settingsQa && !document.documentElement.hasAttribute('data-boot') && __settingsQa.ui.booted` } = {}) {
      files.length = 0;
      const u = new URL(base);
      const [search, hash] = q.split('#');
      u.search = [P.query, query, search, lang ? 'lang=' + lang : ''].filter(Boolean).join('&');
      if (hash) u.hash = hash;
      for (let i = 0; ; i++) {
        try { await pg.send('Page.navigate', { url: u.href }, 90_000); await T.until(ready, '应用起来', 60_000); break; }
        catch (e) { if (i) throw e; await sleep(2000); }   // vite 头一次见到某个依赖会整页重载
      }
      await T.warm();
    },
    async reload() { await pg.eval(`(() => { window.__stale = true; location.reload(); })()`).catch(() => {}); await T.until(`!window.__stale && window.__settingsQa && __settingsQa.ui.booted && !document.documentElement.hasAttribute('data-boot')`, '重载完', 60_000); await T.warm(); },
    // 新文档上的第一下输入，命中测试会落到 <html> 上；先动一次鼠标就正常
    async warm() { await sleep(300); await pg.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 }); await sleep(100); await g.pointerOut(); },
    async open(address, ready = true) {
      await pg.eval(`__settingsQa.open(${json(address)})`);
      if (ready) await T.still();
    },
    /** 新外壳挂上了、动画停了 */
    async still() {
      await sleep(90);   // 点一下到动画起步之间有一小段是静止的
      await T.until(`document.querySelector('.ss.settled:not(.closing)')`, '新外壳出现', 20_000);
      await pg.eval(`(async () => { let last = '', n = 0; for (let i = 0; i < 120 && n < 8; i++) { await new Promise((r) => requestAnimationFrame(r)); const k = [...document.querySelectorAll('.ss .pg, .ss .side, .ss .panel, .ss .lk-pop')].map((e) => { const b = e.getBoundingClientRect(); return b.left.toFixed(1) + ',' + b.top.toFixed(1) + ',' + (+getComputedStyle(e).opacity).toFixed(2); }).join('|'); n = k === last ? n + 1 : 0; last = k; } })()`, { timeout: 20_000 });
    },
    tap: (sel, text, o = {}) => g.tapSel(sel, { text: text ?? null, timeout: 5000, ...o }),
    key: (k) => g.key(k),
    type: (s) => pg.send('Input.insertText', { text: s }),
    /** 系统返回：App 的原生通道。浏览器的后退走 T.popstate */
    back: async () => { const r = await pg.eval('window.__bridgeBack()'); await sleep(60); return r; },
    popstate: async () => { await pg.eval('history.back()'); await sleep(250); },
    /** 返回栈，从上到下的名字 */
    trace: () => pg.eval(`window.__bridgeBackTrace().layers.filter((l) => l.live).map((l) => l.name)`),
    title: () => pg.eval(`(__q.top()?.querySelector('h1')?.textContent || '').trim()`),
    text: (sel) => pg.eval(`document.querySelector(${json(sel)})?.textContent?.replace(/\\s+/g, ' ').trim() ?? null`),
    has: (sel, text) => pg.eval(`[...document.querySelectorAll(${json(sel)})].some((e) => __q.seen(e) && (${json(text ?? '')} === '' || (e.textContent || '').includes(${json(text ?? '')}) || (e.getAttribute('aria-label') || '').includes(${json(text ?? '')})))`),
    count: (sel) => pg.eval(`[...document.querySelectorAll(${json(sel)})].filter(__q.seen).length`),
    plan: (fn, ...args) => pg.eval(`__settingsQa.plan().then((m) => m.${fn}(${args.map((x) => (x === undefined ? 'undefined' : json(x))).join(', ')}))`),
    async resize(w, h) { await pg.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: P.dpr, mobile: !!P.mobile, screenWidth: w, screenHeight: h }); await sleep(250); },
    async offline(on) { await pg.send('Network.emulateNetworkConditions', { offline: on, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }); },
    /** 截图，回文件路径 */
    async shot(name) {
      if (!shots) return '';
      await g.pointerOut();
      await sleep(80);
      mkdirSync(shots, { recursive: true });
      const r = await pg.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 }, 45_000);
      const file = path.join(shots, `${id}-${String(++n).padStart(2, '0')}-${name}.jpg`);
      writeFileSync(file, Buffer.from(r.data, 'base64'));
      T.shots.push(file);
      return file;
    },
    /** 登录成某个角色（带登录的实例）：member | trusted | admin | guest */
    async login(role, accounts) {
      await pg.eval(`fetch('/api/logout', { method: 'POST' }).then(() => { for (const k of ['bridge-token']) localStorage.removeItem(k); })`);
      if (role === 'guest') return;
      const a = accounts[role];
      const ok = await pg.eval(`fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', ${a.token ? `Authorization: ${json('Bearer ' + a.token)}` : ''} }, body: ${json(json(a.token ? {} : { username: a.name, password: a.password }))} }).then((r) => r.ok)`);
      if (!ok) throw new Error(`登录不上：${role}`);
    },
    async close() { for (const id of hung) pg.send('Fetch.failRequest', { requestId: id, errorReason: 'Aborted' }).catch(() => {}); await s.close(); },
  };
  return T;
}

/** 截图放哪：系统临时目录，不进仓库 */
export const outDir = (name) => path.join(QA_ROOT, name, new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19));

/** 记一条条检查。全过才回 0 */
export function tally({ quiet = false } = {}) {
  let bad = 0, all = 0;
  const lines = [];
  return {
    get bad() { return bad; }, get all() { return all; }, lines,
    head(s) { console.log('\n' + s); lines.push('# ' + s); },
    ok(name, pass, note = '') { all++; if (!pass) bad++; const l = `${pass ? ' ✓' : ' ✗'} ${name}${!pass && note !== '' ? '  ' + (typeof note === 'string' ? note : JSON.stringify(note)) : ''}`; if (!quiet) console.log(l); lines.push(l); return pass; },
    note(s) { if (!quiet) console.log(' · ' + s); lines.push(' · ' + s); },
  };
}
