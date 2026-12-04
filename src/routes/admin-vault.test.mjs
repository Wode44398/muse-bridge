// 默认文件夹接口：只改 config.json 的 vaultPath 一个键、不存在的路径拒绝、改了就是「重启后生效」。
// 数据根指到临时目录再加载配置模块，绝不碰仓库里那份 config.json。
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const root = mkdtempSync(path.join(os.tmpdir(), 'bridge-vault-test-'));
const vaultA = path.join(root, 'a');
const vaultB = path.join(root, 'b');
mkdirSync(vaultA); mkdirSync(vaultB);
writeFileSync(path.join(root, 'config.json'), JSON.stringify({ port: 1, token: 'x'.repeat(32), vaultPath: vaultA, keep: { deep: 1 } }));
process.env.BRIDGE_DATA_ROOT = root;
delete process.env.VAULT_PATH;

const { vaultState, writeVaultPath } = await import('./admin-vault.mjs');
const cfg = () => JSON.parse(readFileSync(path.join(root, 'config.json'), 'utf8'));

test('起始状态：在用的就是写着的，没有待生效', () => {
  const s = vaultState();
  assert.equal(path.resolve(s.active), path.resolve(vaultA));
  assert.equal(s.pending, false);
  assert.equal(s.exists, true);
});

test('换成另一个存在的文件夹：只改 vaultPath，其余键原样，标成重启后生效', () => {
  const r = writeVaultPath(vaultB);
  assert.equal(r.ok, true);
  assert.equal(r.pending, true);
  assert.equal(path.resolve(r.active), path.resolve(vaultA));
  const c = cfg();
  assert.equal(c.vaultPath, path.resolve(vaultB));
  assert.deepEqual(c.keep, { deep: 1 });
  assert.equal(c.token, 'x'.repeat(32));
});

test('换回在用的那个：不再有待生效', () => {
  assert.equal(writeVaultPath(vaultA).pending, false);
});

test('不存在、相对路径、空值一律拒绝，配置不动', () => {
  const before = cfg().vaultPath;
  assert.ok(writeVaultPath(path.join(root, 'nope')).error);
  assert.ok(writeVaultPath('relative/dir').error);
  assert.ok(writeVaultPath('').error);
  assert.equal(cfg().vaultPath, before);
});
