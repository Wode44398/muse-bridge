// 多条公网线路（lib/server.js raceLines / candidates / baseFollowsPublic）的整段行为，用真的 server.js 跑：
// 起两个本机 HTTP 服务当「同一台服务器的两条线路」（同一把私钥、hello 签名绑各自的 Host），全局 fetch 把
// https://main.test / https://hk.test 改写到它们上；页面环境用最小桩装成离线壳（apk）。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { generateKeyPairSync, sign } from 'node:crypto';

const MAIN = 'https://main.test', HK = 'https://hk.test';
const SRV_ID = 'srv_' + '0123456789abcdef0123';
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const pubJwk = publicKey.export({ format: 'jwk' });

// 一条线路 = 一个本机端口；delay 模拟慢，down 模拟连不上（直接掐断连接）
function line(host) {
  const st = { host, delay: 0, down: false, hits: 0 };
  const srv = http.createServer((req, res) => {
    st.hits++;
    if (st.down) { req.socket.destroy(); return; }
    const u = new URL(req.url, 'http://x');
    const send = (code, body, type = 'application/json') => setTimeout(() => { res.writeHead(code, { 'Content-Type': type, 'Access-Control-Allow-Origin': '*' }); res.end(body); }, st.delay);
    if (u.pathname === '/healthz') return send(200, 'ok', 'text/plain');
    if (u.pathname === '/api/app/hello') {
      const n = u.searchParams.get('n') || '';
      const sig = sign('sha256', Buffer.from('bridge-hello:v2:' + n + ':' + SRV_ID + ':' + host), { key: privateKey, dsaEncoding: 'ieee-p1363' });
      return send(200, JSON.stringify({ ok: true, id: SRV_ID, alg: 'ES256', v: 2, host, sig: sig.toString('base64url') }));
    }
    send(404, '{}');
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => { st.port = srv.address().port; st.close = () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(r); }); resolve(st); }));
}
const main = await line('main.test');
const hk = await line('hk.test');
const realFetch = globalThis.fetch;
globalThis.fetch = (url, init) => {
  const s = String(url);
  for (const [o, l] of [[MAIN, main], [HK, hk]]) if (s.startsWith(o)) return realFetch('http://127.0.0.1:' + l.port + s.slice(o.length), init);
  return Promise.reject(new TypeError('unroutable ' + s));
};

// —— 离线壳的最小页面环境 ——
const mem = new Map();
const listeners = { window: {}, document: {} };
const on = (bag) => (ev, cb) => { (bag[ev] ||= []).push(cb); };
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
globalThis.location = { hostname: 'appassets.androidplatform.net', origin: 'https://appassets.androidplatform.net', pathname: '/app/index.html', search: '' };
globalThis.window = { addEventListener: on(listeners.window) };
globalThis.document = { hidden: false, addEventListener: on(listeners.document) };
mem.set('bridge-server', MAIN);

const S = await import('./server.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const address = (alt = [HK]) => ({ id: SRV_ID, pub: { x: pubJwk.x, y: pubJwk.y }, publicOrigin: MAIN, kind: 'fixed', alt });
// 等这一轮测完（raceLines 兑现时只保证「可以放心用当前线路了」，慢的那条可能还没回来）
async function settle() { for (let i = 0; i < 400 && S.lineState().busy; i++) await sleep(25); await sleep(20); }

test.after(async () => { await main.close(); await hk.close(); globalThis.fetch = realFetch; });

test('只有一条线路（没配备用线路）：什么都不测、不换', async () => {
  S.adoptServerAddress(address([]));
  await S.raceLines();
  assert.equal(S.getServerBase(), MAIN);
  assert.equal(S.lineState().lines.length, 1);
  assert.equal(S.lineState().auto, false);
  assert.equal(main.hits + hk.hits, 0, '没有备用线路时不该多发任何请求');
});

test('学到备用线路：两条都通、差不多快 → 留在原线路；设置页拿得到两条的实测', async () => {
  S.adoptServerAddress(address());
  await settle();
  assert.equal(S.getServerBase(), MAIN);
  const st = S.lineState();
  assert.equal(st.auto, true);
  assert.deepEqual(st.lines.map((l) => [l.origin, l.ok, l.active]), [[MAIN, true, true], [HK, true, false]]);
  assert.ok(st.lines.every((l) => l.ms > 0));
});

test('另一条明显更快 → 换过去；之后主线路再报上来也不被拉回去', async () => {
  main.delay = 700; hk.delay = 0;
  const t0 = Date.now();
  await S.raceLines();                    // 兑现时已经可以放心用当前线路
  const waited = Date.now() - t0;
  assert.equal(S.getServerBase(), HK, '当前线路 400ms 没应答、另一条已通：当场换');
  assert.ok(waited < 650, '不必等慢的那条测完，实际等了 ' + waited + 'ms');
  await settle();
  assert.equal(S.getServerBase(), HK);
  assert.equal(mem.get('bridge-server'), HK, '写进了持久存储（原生服务从这里读）');
  S.adoptServerAddress(address());        // 服务器照常报主地址
  assert.equal(S.getServerBase(), HK, 'base 停在备用线路上时不改写回主地址');
  main.delay = 0;
});

test('两条差不多：不来回跳', async () => {
  main.delay = 0; hk.delay = 60;
  await S.raceLines(); await settle();
  assert.equal(S.getServerBase(), HK, '主线路只快几十毫秒，不换');
  hk.delay = 0;
});

test('启动时当前线路连不上 → 换到另一条', async () => {
  hk.down = true;
  await S.raceLines(); await settle();
  assert.equal(S.getServerBase(), MAIN);
  hk.down = false;
});

test('用着用着当前线路断了：离线重探里换到备用线路，随即恢复在线', async () => {
  await S.raceLines(); await settle();
  assert.equal(S.getServerBase(), MAIN);
  let down = null;
  S.onReachabilityChange((d) => { down = d; });
  main.down = true;
  S.noteServerUnreachable();              // 某个请求网络层失败
  assert.equal(down, true);
  for (let i = 0; i < 120 && S.getServerBase() !== HK; i++) await sleep(50);
  assert.equal(S.getServerBase(), HK, '重探时验签通过的备用线路顶上');
  for (let i = 0; i < 40 && down; i++) await sleep(50);
  assert.equal(down, false);
  main.down = false;
});

test('正在用的备用线路被停用或删除：验签通过后换到主地址；主地址不通就先留着', async () => {
  S.adoptServerAddress(address());
  main.delay = 700;
  await S.raceLines(); await settle();
  assert.equal(S.getServerBase(), HK);
  main.delay = 0;
  main.down = true;
  S.adoptServerAddress(address([]));      // 管理员删掉了 HK，HK 此刻还通
  await settle();
  assert.equal(S.getServerBase(), HK, '主地址验不通，先留着');
  main.down = false;
  await S.raceLines(); await settle();    // 例行比较时再试
  assert.equal(S.getServerBase(), MAIN);
  assert.equal(S.serverBook().left, undefined);
});

test('删除恰好赶上正在比线路：比完再按新清单走一次，不会留在或换到被删的那条', async () => {
  S.adoptServerAddress(address());
  await settle();
  main.delay = 700;
  const racing = S.raceLines();           // 这一轮会换到 HK
  S.adoptServerAddress(address([]));
  await racing; main.delay = 0;
  await settle(); await settle();
  assert.equal(S.getServerBase(), MAIN);
});

test('base 是用户自己填的别的地址：只测不换', async () => {
  S.setServerBase('http://192.168.1.5:8787');   // 手动改地址：地址簿整本作废
  assert.equal(S.lineState().lines.length, 0);
  S.adoptServerAddress(address());
  await S.raceLines(); await settle();
  assert.equal(S.getServerBase(), 'http://192.168.1.5:8787');
  assert.equal(S.lineState().auto, false);
  assert.equal(S.lineState().lines.filter((l) => l.ok).length, 2, '照样测，给设置页看');
});

test('桌面壳：页面开着的那条线路被删，只记下来，由壳换（lineFailover.js）', () => {
  S.setServerBase('');
  Object.assign(globalThis.location, { hostname: 'hk.test', origin: HK });
  S.adoptServerAddress(address());
  assert.equal(S.serverBook().left, undefined);
  S.adoptServerAddress(address([]));
  assert.deepEqual([S.serverBook().left, S.getServerBase()], [HK, '']);
  S.adoptServerAddress(address());
  assert.equal(S.serverBook().left, undefined, '重新启用后不再要换');
});
