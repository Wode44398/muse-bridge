// 给 agent 的地址：局域网 / 本机访问时换成公网地址，公网访问照用请求地址。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isLocalHost, pickOrigin } from './http.mjs';

const PUB = 'https://bridge.example.com';

test('本机与局域网主机名算本地', () => {
  for (const h of ['127.0.0.1:8787', 'localhost:8787', '[::1]:8787', '192.168.1.20:8787', '10.0.0.5', '172.16.3.4:8787',
    '172.31.0.1', '169.254.1.1', '100.101.102.103:8787', 'DESKTOP-PC:8787', 'desktop-pc.local','nas.lan:8787', 'x.home.arpa',
    '[fd12:3456::1]:8787', '[fe80::1]', '']) {
    assert.equal(isLocalHost(h), true, h);
  }
});

test('公网主机名不算本地', () => {
  for (const h of ['bridge.example.com', 'hk.example.com:443', '203.0.113.7','172.32.0.1', '8.8.8.8:8787', '[2001:db8::1]']) {
    assert.equal(isLocalHost(h), false, h);
  }
});

test('局域网访问时用公网地址，没配公网地址才退回请求地址', () => {
  assert.equal(pickOrigin('192.168.1.20:8787', 'http', PUB), PUB);
  assert.equal(pickOrigin('192.168.1.20:8787', 'http', ''), 'http://192.168.1.20:8787');
  assert.equal(pickOrigin('', 'http', PUB), PUB);
});

test('公网访问照用请求地址（备用线路也算）', () => {
  assert.equal(pickOrigin('hk.example.com', 'https', PUB), 'https://hk.example.com');
});
