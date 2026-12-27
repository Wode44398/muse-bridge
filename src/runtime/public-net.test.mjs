// 替成员去连的地址：写死在地址里的内网 IP、跳转后的地址、连接那一刻换掉的解析结果，都不能连到本机和内网。
// 「公网」用 8.8.8.8 这类写死的 IP 冒充：把 net.connect 换掉，连它就落到本机的假上游，别的照常连。
import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import http from 'node:http';
import net from 'node:net';
import { Agent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';
import { assertPublicUrl, lentDispatcher, publicDispatcher } from './public-net.mjs';

const PROXY_ENV = ['http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY', 'no_proxy', 'NO_PROXY'];
for (const k of PROXY_ENV) delete process.env[k];   // 跑测试的终端自己可能挂着代理

const hits = [];
const listen = (fn) => new Promise((r) => { const s = http.createServer(fn); s.listen(0, '127.0.0.1', () => r(s)); });
let outside, inside, secret;
const realConnect = net.connect;
before(async () => {
  inside = await listen((req, res) => { hits.push('inside ' + req.url); res.end('SECRET'); });
  secret = `http://127.0.0.1:${inside.address().port}/secret`;
  outside = await listen((req, res) => {
    hits.push('outside ' + req.url);
    if (req.url.startsWith('/to?')) { res.writeHead(302, { location: decodeURIComponent(req.url.slice(4)) }); res.end(); return; }
    res.end('ok');
  });
  mock.method(net, 'connect', (o, ...rest) => {
    const to = { host: '127.0.0.1', port: outside.address().port, lookup: undefined };
    if (o?.host === '8.8.8.8') return realConnect.call(net, { ...o, ...to }, ...rest);
    // 域名：照样让它解析一次，记下它打算连哪个地址，再落到假上游
    if (String(o?.host).endsWith('.example.com')) return realConnect.call(net, { ...o, port: to.port, lookup: (h, opt, cb) => o.lookup(h, opt, (e, list) => { if (e) return cb(e); hits.push('dial ' + list.map((x) => x.address).join()); cb(null, [{ address: '127.0.0.1', family: 4 }]); }) }, ...rest);
    return realConnect.call(net, o, ...rest);
  });
});
after(() => { mock.restoreAll(); for (const s of [outside, inside]) { s.closeAllConnections(); s.close(); } });

const get = (url) => fetch(url, { dispatcher: publicDispatcher(), signal: AbortSignal.timeout(5000) }).then((r) => r.text());
const refused = (e) => { assert.equal(e?.cause?.code, 'EPRIVATEADDR', String(e?.cause || e)); return true; };

test('写死的内网 IP 连不上，公网的照常', async () => {
  assert.equal(await get('http://8.8.8.8/a'), 'ok');
  hits.length = 0;
  await assert.rejects(get(secret), refused);
  await assert.rejects(get(`http://[::ffff:127.0.0.1]:${inside.address().port}/secret`), refused);
  assert.deepEqual(hits, []);
});

test('公网地址跳转到内网：每一跳都查', async () => {
  assert.equal(await get('http://8.8.8.8/to?' + encodeURIComponent('http://8.8.8.8/b')), 'ok');
  hits.length = 0;
  await assert.rejects(get('http://8.8.8.8/to?' + encodeURIComponent(secret)), refused);
  await assert.rejects(get('http://8.8.8.8/to?' + encodeURIComponent('http://8.8.8.8/to?' + encodeURIComponent(secret))), refused);
  assert.ok(!hits.some((h) => h.startsWith('inside')), hits.join());
});

test('域名：查过的那个地址就是连的那个，连接时不再解析第二次', async () => {
  const asked = [];
  const real = dns.lookup;
  const m = mock.method(dns, 'lookup', (h, o, cb) => {
    if (h !== 'flip.example.com') return real(h, o, cb);
    asked.push(h);
    cb(null, [{ address: asked.length === 1 ? '8.8.8.8' : '127.0.0.1', family: 4 }]);
  });
  hits.length = 0;
  try {
    assert.equal(await get('http://flip.example.com/c'), 'ok');
    assert.deepEqual([asked.length, hits[0]], [1, 'dial 8.8.8.8']);
  } finally { m.mock.restore(); }
});

test('借用管理员的服务：配的那个主机和端口照常，别的内网地址不连，报错不带地址', async () => {
  const own = `http://127.0.0.1:${outside.address().port}`;
  const via = (url) => fetch(url, { dispatcher: lentDispatcher([own + '/v1']), signal: AbortSignal.timeout(5000) }).then((r) => r.text());
  const quiet = (e) => refused(e) && !/\d+\.\d+|localhost|nas/.test(e.cause.message);
  assert.equal(await via(own + '/d'), 'ok');
  assert.equal(await via(own + '/to?' + encodeURIComponent(own + '/e')), 'ok');
  assert.equal(await via('http://8.8.8.8/f'), 'ok');
  hits.length = 0;
  for (const url of [secret, own + '/to?' + encodeURIComponent(secret), secret.replace('127.0.0.1', 'localhost'), 'http://nas/x', 'http://169.254.169.254/latest/']) await assert.rejects(via(url), quiet, url);
  assert.ok(!hits.some((h) => h.startsWith('inside')), hits.join());
});

test('借用管理员的服务：一次任务中途换了出站代理，后面的请求跟着走新的', async () => {
  const own = `http://127.0.0.1:${outside.address().port}`, before = getGlobalDispatcher(), first = new Agent();
  setGlobalDispatcher(first);
  try {
    const dispatcher = lentDispatcher([own]);
    const via = (url) => fetch(url, { dispatcher }).then((r) => r.text());
    assert.equal(await via(own + '/h'), 'ok');
    setGlobalDispatcher(new Agent());
    await first.close();
    assert.equal(await via(own + '/h'), 'ok');
  } finally { setGlobalDispatcher(before); }
});

test('借用管理员的服务：fake-ip（连 IPv6 的那一个）与 DNS64 解析出来的公网域名照常，真解析到内网的不行', async () => {
  const zone = { 'fake.example.com': ['198.18.0.5', 'fc00::5'], 'dns64.example.com': ['64:ff9b::808:808'], 'ula.example.com': ['fd00::5'], 'inner64.example.com': ['64:ff9b::7f00:1'], 'mixed.example.com': ['198.18.0.5', '10.0.0.8'] };
  const m = mock.method(dns, 'lookup', (h, o, cb) => cb(null, zone[h].map((address) => ({ address, family: net.isIP(address) }))));
  const via = (h) => fetch(`http://${h}/i`, { dispatcher: lentDispatcher([]), signal: AbortSignal.timeout(5000) }).then((r) => r.text());
  try {
    hits.length = 0;
    for (const h of ['fake.example.com', 'dns64.example.com']) assert.equal(await via(h), 'ok', h);
    // 真去连的只有假地址，跟着放过的那个 IPv6 不在里面
    assert.deepEqual(hits.filter((x) => x.startsWith('dial')), ['dial 198.18.0.5', 'dial 64:ff9b::808:808']);
    for (const h of ['ula.example.com', 'inner64.example.com', 'mixed.example.com']) await assert.rejects(via(h), refused, h);
  } finally { m.mock.restore(); }
});

test('借用管理员的服务、有出站代理：公网照旧走代理，解析得出是内网的出门前就拦下', async () => {
  const dialed = [];
  const proxy = http.createServer().on('connect', (req, sock) => {
    dialed.push(req.url);
    const up = realConnect.call(net, outside.address().port, '127.0.0.1', () => { sock.write('HTTP/1.1 200 OK\r\n\r\n'); up.pipe(sock); sock.pipe(up); });
    for (const s of [up, sock]) s.on('error', () => { up.destroy(); sock.destroy(); });
  });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  process.env.HTTP_PROXY = process.env.HTTPS_PROXY = `http://127.0.0.1:${proxy.address().port}`;
  const zone = { 'cdn.example.com': ['93.184.216.34'], 'fake.example.com': ['198.18.0.7'], 'rebind.example.com': ['127.0.0.1'] };
  const m = mock.method(dns.promises, 'lookup', async (h) => { if (!zone[h]) throw Object.assign(new Error('no'), { code: 'ENOTFOUND' }); return zone[h].map((address) => ({ address, family: 4 })); });
  const via = (url) => fetch(url, { dispatcher: lentDispatcher([]), signal: AbortSignal.timeout(5000) }).then((r) => r.text());
  try {
    for (const h of ['cdn.example.com', 'fake.example.com', 'only-proxy-knows.example.com']) assert.equal(await via(`http://${h}/g`), 'ok', h);
    await assert.rejects(via('http://rebind.example.com/g'), refused);
    await assert.rejects(via(secret), refused);
    assert.deepEqual(dialed, ['cdn.example.com:80', 'fake.example.com:80', 'only-proxy-knows.example.com:80']);
  } finally { m.mock.restore(); for (const k of PROXY_ENV) delete process.env[k]; proxy.closeAllConnections(); proxy.close(); }
});

test('把内网地址藏进 IPv6 的写法、Azure 的内部地址：一样不许', async () => {
  for (const h of ['[::127.0.0.1]', '[::ffff:0:127.0.0.1]', '[2002:7f00:1::]', '[2002:a9fe:a9fe::1]', '[2001:0:7f00:1::]', '168.63.129.16']) {
    await assert.rejects(assertPublicUrl(`http://${h}/v1`), /内网或本机地址/, h);
  }
  for (const h of ['8.8.8.8', '[2606:4700:4700::1111]', '[2001:4860:4860::8888]', '168.63.129.17']) await assertPublicUrl(`http://${h}/v1`);
});
