// HTML 预览 iframe 的选线（lib/server.js frameUrl / externalUrl），用真的 server.js 跑：页面环境装成离线壳（https 源），
// 局域网是明文 http。iframe 直连 http 局域网时页里的图片 / 音视频会被当混合内容拦掉（12-03 维护者截图：有字没图），
// 所以要么走局域网代理（同源 https，新壳才带安全头），要么走隧道。
import test from 'node:test';
import assert from 'node:assert/strict';

const TUNNEL = 'https://main.test';
const LAN = 'http://192.168.1.5:8787';
const APP = 'https://appassets.androidplatform.net';
const PAGE = '/api/hv/abc/%E5%85%B6%E5%AE%83/%E9%A2%84%E8%A7%88.html';

const mem = new Map([['bridge-server', TUNNEL], ['bridge-server-lan', LAN]]);
const store = { get: (k) => (mem.has(k) ? mem.get(k) : null), set: (k, v) => mem.set(k, String(v)), remove: (k) => mem.delete(k) };
globalThis.localStorage = { getItem: store.get, setItem: store.set, removeItem: store.remove };
globalThis.location = { hostname: 'appassets.androidplatform.net', origin: APP, protocol: 'https:', href: APP + '/app/index.html', pathname: '/app/index.html', search: '' };
globalThis.window = { addEventListener() {}, AndroidStore: { ...store, hasLanProxy: () => true } };
globalThis.document = { hidden: false, addEventListener() {} };

// 局域网 /healthz 通（探活）；代理 HEAD 的结果由各用例决定
let proxyOk = true;
const heads = [];
globalThis.fetch = async (url, init = {}) => {
  const s = String(url);
  if (s === LAN + '/healthz') return new Response('ok', { status: 200 });
  if (s.startsWith(APP + '/__lan/')) { heads.push([init.method, s]); return new Response(null, { status: proxyOk ? 200 : 502 }); }
  throw new TypeError('unroutable ' + s);
};

// 能力探测结果按模块缓存：每种壳各载一份 server.js
async function shell(caps) {
  window.AndroidStore = { ...store, hasLanProxy: () => true, ...caps };
  const S = await import('./server.js?shell=' + Math.random());
  await S.probeLan();
  assert.equal(S.connMode(), 'lan');
  return S;
}

test('新壳在家：iframe 走局域网代理（先 HEAD 探一下）', async () => {
  const S = await shell({ hasLanSiteProxy: () => true });
  proxyOk = true; heads.length = 0;
  assert.equal(await S.frameUrl(LAN + PAGE + '#refs'), APP + '/__lan' + PAGE + '#refs');
  assert.deepEqual(heads, [['HEAD', APP + '/__lan' + PAGE]]);
  // 壳外打开：代理地址在壳外不存在，局域网出了门打不开 → 换成隧道
  assert.equal(S.externalUrl(APP + '/__lan' + PAGE), TUNNEL + PAGE);
});

test('新壳但代理不通：回落隧道，不留 http 局域网', async () => {
  const S = await shell({ hasLanSiteProxy: () => true });
  proxyOk = false;
  assert.equal(await S.frameUrl(LAN + PAGE), TUNNEL + PAGE);
  proxyOk = true;
});

test('旧壳（代理不带安全头）：不走代理，走隧道', async () => {
  const S = await shell({});
  heads.length = 0;
  assert.equal(await S.frameUrl(LAN + PAGE), TUNNEL + PAGE);
  assert.equal(heads.length, 0);
});

test('本来就是 https / 本机回环 / 页面自己是 http：原样', async () => {
  const S = await shell({ hasLanSiteProxy: () => true });
  assert.equal(await S.frameUrl(TUNNEL + PAGE), TUNNEL + PAGE);
  assert.equal(await S.frameUrl('http://127.0.0.1:8787' + PAGE), 'http://127.0.0.1:8787' + PAGE);
  location.protocol = 'http:';
  try { assert.equal(await S.frameUrl(LAN + PAGE), LAN + PAGE); } finally { location.protocol = 'https:'; }
  assert.equal(S.externalUrl(TUNNEL + PAGE), TUNNEL + PAGE);
});
