import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { buildChildEnv } from './env.mjs';

function withEnv(vars, fn) {
  const saved = { ...process.env };
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, vars);
  try { return fn(); } finally {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}

const BASE = {
  Path: process.env.PATH || process.env.Path || '/usr/bin',
  SystemRoot: 'C:\\Windows',
  HOME: '/home/u',
  LC_ALL: 'C.UTF-8',
  https_proxy: 'http://127.0.0.1:7890',
  HTTP_PROXY: 'http://127.0.0.1:7890',
  ALL_PROXY: 'socks5://127.0.0.1:7891',
  no_proxy: 'localhost',
  CODEX_CA_CERTIFICATE: '/etc/ca.pem',
  SSL_CERT_FILE: '/etc/ssl.pem',
  OPENAI_API_KEY: 'sk-bridge',
  CODEX_API_KEY: 'ck',
  codex_access_token: 'tok',
  ANTHROPIC_API_KEY: 'ak',
  BRIDGE_TOKEN: 'secret',
  CODEX_HOME: '/old/home',
  CODEX_BIN: path.join(process.cwd(), 'no-such-dir', 'codex.exe'),
};

test('local：原样继承（含 key 与 CODEX_HOME），只去掉指向不存在文件的 CODEX_BIN', () => {
  withEnv(BASE, () => {
    const env = buildChildEnv({ inherit: 'local' });
    assert.equal(env.OPENAI_API_KEY, 'sk-bridge');
    assert.equal(env.ANTHROPIC_API_KEY, 'ak');
    assert.equal(env.BRIDGE_TOKEN, 'secret');
    assert.equal(env.CODEX_HOME, '/old/home');
    assert.equal(env.CODEX_BIN, undefined);
    assert.ok(!('CODEX_BIN' in process.env) || process.env.CODEX_BIN === BASE.CODEX_BIN, '不改 bridge 自己的环境');
  });
  withEnv({ ...BASE, CODEX_BIN: process.execPath }, () => {
    assert.equal(buildChildEnv().CODEX_BIN, process.execPath, '存在的 CODEX_BIN 照留');
  });
});

test('local + home：设 CODEX_HOME 覆盖环境里的', () => {
  withEnv(BASE, () => {
    const env = buildChildEnv({ home: '/pool/a', inherit: 'local' });
    assert.equal(env.CODEX_HOME, '/pool/a');
    assert.equal(Object.keys(env).filter((k) => k.toUpperCase() === 'CODEX_HOME').length, 1);
  });
});

test('pool：白名单放行系统 / 代理（大小写）/ 证书，删 key 与 token，设 CODEX_HOME', () => {
  withEnv(BASE, () => {
    const env = buildChildEnv({ home: '/pool/b', inherit: 'pool' });
    for (const key of ['Path', 'SystemRoot', 'HOME', 'LC_ALL', 'https_proxy', 'HTTP_PROXY', 'ALL_PROXY', 'no_proxy', 'CODEX_CA_CERTIFICATE', 'SSL_CERT_FILE']) {
      assert.ok(key in env, `${key} 应保留`);
    }
    for (const key of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'codex_access_token', 'ANTHROPIC_API_KEY', 'BRIDGE_TOKEN', 'CODEX_BIN']) {
      assert.ok(!(key in env), `${key} 不应传下去`);
    }
    assert.equal(env.CODEX_HOME, '/pool/b');
  });
});

test('extra 最后覆盖；值为 null 表示删除', () => {
  withEnv(BASE, () => {
    const env = buildChildEnv({ inherit: 'pool', home: '/h', extra: { MOCK_API_KEY: 'k', HTTP_PROXY: null } });
    assert.equal(env.MOCK_API_KEY, 'k');
    assert.ok(!('HTTP_PROXY' in env));
  });
});
