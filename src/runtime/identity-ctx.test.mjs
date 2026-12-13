// identityOfCtx 挪到 runtime/identity.mjs（协作第 3 期 S0-e）：agent-api/internal.mjs 转导出同一个函数；
// 主机身份照原样，拼不出的（没有 ctx、未知种类、账号库里没有的成员）给 null。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'identity-ctx-root-'));
const { identityOfCtx } = await import('./identity.mjs');
const internal = await import('../agent-api/internal.mjs');

test('identityOfCtx：internal.mjs 转导出的是同一个函数', () => {
  assert.equal(internal.identityOfCtx, identityOfCtx);
});

test('identityOfCtx：管理员原样；没有 ctx / 未知种类 / 账号库里没有的成员 → null', () => {
  assert.deepEqual(identityOfCtx({ kind: 'admin', key: 'admin' }), { kind: 'admin', user: null });
  assert.equal(identityOfCtx(null), null);
  assert.equal(identityOfCtx({ kind: 'share' }), null);
  assert.equal(identityOfCtx({ kind: 'user', user: 'no-such-user-' + Date.now() }), null);
});
