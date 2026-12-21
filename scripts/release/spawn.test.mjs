import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { buildCommandLine, snapshotEnv } from './spawn.mjs';
import { readText } from './request.mjs';
import { resolveConfig, executorArgs } from './config.mjs';

test('执行者命令行：conhost --headless 包一层，带空格的路径加引号', () => {
  const cl = buildCommandLine({ node: 'C:\\Program Files\\nodejs\\node.exe', script: 'C:\\Users\\you\\claude-bridge\\scripts\\release.mjs', args: ['run', '--state-dir', 'C:\\Temp\\bridge release'], systemRoot: 'C:\\Windows' });
  assert.equal(cl, 'C:\\Windows\\System32\\conhost.exe --headless "C:\\Program Files\\nodejs\\node.exe" C:\\Users\\you\\claude-bridge\\scripts\\release.mjs run --state-dir "C:\\Temp\\bridge release"');
  assert.throws(() => buildCommandLine({ script: 'a"b', args: [] }), /双引号/);
});

test('带给执行者的环境只有白名单里的几项（会话的代理变量不带）', () => {
  const e = snapshotEnv({ Path: 'C:\\bin', TEMP: 'C:\\t', ANTHROPIC_BASE_URL: 'http://proxy', TMP: 'C:\\t' });
  assert.deepEqual(e, { PATH: 'C:\\bin', TEMP: 'C:\\t', TMP: 'C:\\t' });
});

test('说明写成一段：有换行就拒绝；文件开头的 BOM 去掉', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-text-'));
  try {
    const f = path.join(dir, 'n.txt');
    writeFileSync(f, '\uFEFF① 甲；② 乙\n');
    assert.equal(readText(null, f, '说明'), '① 甲；② 乙');
    writeFileSync(f, '第一行\n第二行');
    assert.throws(() => readText(null, f, '说明'), /换行/);
    assert.equal(readText(undefined, undefined, '说明'), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('配置：不许用主目录或各会话共用的出包工作树；执行者参数显式带全', () => {
  assert.throws(() => resolveConfig({ repo: 'C:\\r', worktree: 'C:\\r' }), /不能是主目录/);
  assert.throws(() => resolveConfig({ repo: 'C:\\r', worktree: 'C:\\cb-apk618' }), /共用/);
  const cfg = resolveConfig({ repo: 'C:\\r', worktree: 'C:\\cb-release', 'state-dir': 'C:\\s', 'live-url': 'none' });
  assert.equal(cfg.liveUrl, '');
  assert.deepEqual(executorArgs(cfg), ['run', '--repo', 'C:\\r', '--worktree', 'C:\\cb-release', '--state-dir', 'C:\\s', '--live-url', 'none']);
});

test('配置：主目录就是本仓库签出 main 的那棵工作树才算正式；彩排的仓库副本不算', () => {
  assert.equal(resolveConfig({}, {}, { productionRoot: 'C:\\prod' }).production, true);
  assert.equal(resolveConfig({ repo: 'C:\\prod' }, {}, { productionRoot: 'C:\\Prod' }).production, true);
  assert.equal(resolveConfig({ repo: 'C:\\temp\\copy' }, {}, { productionRoot: 'C:\\prod' }).production, false);
  assert.equal(resolveConfig({ 'no-restart': true }, {}, { productionRoot: 'C:\\prod' }).noRestart, true);
});
