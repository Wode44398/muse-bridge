// 出站代理在本机端口上时，成员经门上网：认令牌、只到公网、别的什么都借不到。假的出站代理记下它被要求连到哪。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(os.tmpdir(), 'egress-'));
process.env.BRIDGE_DATA_ROOT = root;
mkdirSync(path.join(root, 'users', '_system'), { recursive: true });
writeFileSync(path.join(root, 'config.json'), JSON.stringify({ token: 'x'.repeat(32), features: { multiUser: true }, defaultsVersion: 2 }));
const asked = [];
const proxy = net.createServer((s) => {
  s.on('error', () => {});
  s.once('data', (d) => {
    const line = String(d).split('\r\n')[0];
    asked.push([line, /Proxy-Authorization: Basic (\S+)/.exec(String(d))?.[1] || '']);
    s.write('HTTP/1.1 200 OK\r\n\r\nHELLO');
    s.on('data', (x) => s.write('echo:' + x));
  });
});
await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
for (const k of ['HTTP_PROXY', 'http_proxy', 'https_proxy']) delete process.env[k];
process.env.HTTPS_PROXY = `http://up:pw@127.0.0.1:${proxy.address().port}`;
const door = await import('./door.mjs');
const { boxEnv } = await import('./env.mjs');
await door.ensureDoor();
after(() => { door._closeDoorForTest(); proxy.close(); rmSync(root, { recursive: true, force: true }); setTimeout(() => process.exit(process.exitCode || 0), 100).unref(); });

const connect = (target, auth) => new Promise((resolve) => {
  const s = net.connect(door.doorPort(), '127.0.0.1');
  let got = '';
  s.on('error', () => resolve(got));
  s.on('close', () => resolve(got));
  s.on('data', (d) => { got += d; if (got.includes('HELLO') && !got.includes('echo:')) s.write('ping'); if (got.includes('echo:ping')) s.destroy(); });
  s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${auth ? 'Proxy-Authorization: Basic ' + Buffer.from(auth).toString('base64') + '\r\n' : ''}\r\n`);
  setTimeout(() => s.destroy(), 3000).unref();
});

test('成员拿到的代理地址指着门，不是服主那个代理，也没有它的密码', () => {
  const env = boxEnv('alice');
  assert.match(env.HTTPS_PROXY, new RegExp(`^http://[0-9a-f]{40}:x@127\\.0\\.0\\.1:${door.doorPort()}$`));
  assert.doesNotMatch(JSON.stringify(env), new RegExp(`up:pw|:${proxy.address().port}`));
});

test('带着自己的令牌到得了公网，两头通', async () => {
  const token = new URL(boxEnv('alice').HTTPS_PROXY).username;
  assert.match(await connect('93.184.216.34:443', token + ':x'), /^HTTP\/1\.1 200[\s\S]*HELLO[\s\S]*echo:ping/);
  assert.deepEqual(asked.at(-1), ['CONNECT 93.184.216.34:443 HTTP/1.1', Buffer.from('up:pw').toString('base64')]);
});

test('没令牌、猜的令牌、目标是本机 / 内网 / 元数据：一律不通，也不去问出站代理', async () => {
  const token = new URL(boxEnv('alice').HTTPS_PROXY).username, n = asked.length;
  for (const a of ['', 'x:x', 'f'.repeat(40) + ':x']) assert.match(await connect('93.184.216.34:443', a), /^HTTP\/1\.1 407/);
  for (const t of ['127.0.0.1:22', 'localhost:8787', '[::1]:80', '10.0.0.1:443', '192.168.1.1:80', '169.254.169.254:80', '100.100.100.200:80', '[::ffff:127.0.0.1]:80', '0.0.0.0:80', '2130706433:80', '0x7f.1:80', '127.1:80', 'foo:443', 'a b:1', '93.184.216.34:99999']) assert.match(await connect(t, token + ':x'), /^HTTP\/1\.1 (403|400)/, t);
  assert.equal(asked.length, n);
});
