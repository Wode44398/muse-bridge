import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkStageIsolation, STAGE_MARKER } from './isolation.mjs';

const mkStage = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-iso-'));
  fs.writeFileSync(path.join(root, STAGE_MARKER), '');
  return root;
};
const fullEnv = (root) => ({
  BRIDGE_STAGE: '1', BRIDGE_STAGE_ROOT: root, BRIDGE_NO_AUTH: '1', PORT: '8851',
  BRIDGE_DATA_ROOT: path.join(root, 'root'), VAULT_PATH: path.join(root, 'vault'), BRIDGE_USERS_ROOT: path.join(root, 'users'),
  CLAUDE_CONFIG_DIR: path.join(root, 'home', '.claude'), USERPROFILE: path.join(root, 'home'), HOME: path.join(root, 'home'),
  TEMP: path.join(root, 'tmp'), TMP: path.join(root, 'tmp'), TMPDIR: path.join(root, 'tmp'),
  APPDATA: path.join(root, 'home', 'AppData', 'Roaming'), LOCALAPPDATA: path.join(root, 'home', 'AppData', 'Local'),
});
const opts = { programRoot: path.join(os.tmpdir(), 'no-such-program-root'), realHome: path.join(os.tmpdir(), 'no-such-home') };

test('全部目录都在演出目录里：通过', () => {
  const root = mkStage();
  const r = checkStageIsolation(fullEnv(root), opts);
  assert.deepEqual(r.problems, []);
  assert.equal(r.ok, true);
});

test('任一目录漏设或指到演出目录外：拒绝', () => {
  const root = mkStage();
  for (const k of ['CLAUDE_CONFIG_DIR', 'TEMP', 'USERPROFILE', 'BRIDGE_DATA_ROOT']) {
    const env = fullEnv(root);
    env[k] = path.join(os.tmpdir(), 'elsewhere');
    const r = checkStageIsolation(env, { ...opts, platform: 'win32' });
    assert.equal(r.ok, false, k);
    assert.ok(r.problems.some((p) => p.startsWith(k)), k);
    delete env[k];
    assert.ok(checkStageIsolation(env, { ...opts, platform: 'win32' }).problems.includes(`没设 ${k}`), k);
  }
});

test('没有标记文件的目录不算演出目录', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-iso-'));
  const r = checkStageIsolation(fullEnv(root), opts);
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.includes(STAGE_MARKER)));
});

test('演出目录包住真实家目录或程序目录：拒绝', () => {
  const root = mkStage();
  assert.equal(checkStageIsolation(fullEnv(root), { ...opts, realHome: path.join(root, 'me') }).ok, false);
  assert.equal(checkStageIsolation(fullEnv(root), { ...opts, programRoot: root }).ok, false);
  // 演出副本把数据放在自己的 data/ 下：演出目录在程序目录里面是允许的
  assert.equal(checkStageIsolation(fullEnv(root), { ...opts, programRoot: path.dirname(root) }).ok, true);
});

test('要免鉴权、显式端口且不是 8787', () => {
  const root = mkStage();
  for (const patch of [{ BRIDGE_NO_AUTH: '' }, { PORT: '' }, { PORT: '8787' }, { BRIDGE_STAGE: '' }]) {
    assert.equal(checkStageIsolation({ ...fullEnv(root), ...patch }, opts).ok, false, JSON.stringify(patch));
  }
});
