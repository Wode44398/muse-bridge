// 跑检查的底座：失败文件从报告器里认、超时整棵树结束、临时目录用完即删、参数解析。跑法：node --test scripts/check/
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseFailLocations, runCheck } from './runner.mjs';
import { buildTestIndex, testsForLocations } from './tests-index.mjs';
import { pathToFileURL } from 'node:url';
import { parseArgs, fmtMs } from './main.mjs';
import { normalizeArgs } from './changes.mjs';

test('失败报告器：用例写在帮手模块里时，按引用关系换回测试文件；认不出就整组重现', { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bridge-check-selftest-'));
  try {
    writeFileSync(path.join(dir, 'helper.mjs'), "import test from 'node:test';\nexport function suite() { test('帮手里的用例', () => { throw new Error('坏了'); }); }\n");
    writeFileSync(path.join(dir, 'a.test.mjs'), "import { suite } from './helper.mjs';\nsuite();\n");
    writeFileSync(path.join(dir, 'b.test.mjs'), "import test from 'node:test';\ntest('好的', () => {});\n");
    writeFileSync(path.join(dir, 'c.test.mjs'), "import test from 'node:test';\ntest('直接失败', () => { throw new Error('x'); });\n");
    const res = await runCheck({ tests: true, argv: ['node', '--test', 'a.test.mjs', 'b.test.mjs', 'c.test.mjs'], timeoutMs: 50_000 }, { root: dir });
    assert.equal(res.ok, false);
    assert.deepEqual(res.failedLocs, ['c.test.mjs', 'helper.mjs']);
    const index = buildTestIndex({ files: [], readFile: () => '', exists: () => true });
    index.importers.set('helper.mjs', new Set(['a.test.mjs']));
    const all = ['a.test.mjs', 'b.test.mjs', 'c.test.mjs'];
    assert.deepEqual(testsForLocations(res.failedLocs, index, all), ['a.test.mjs', 'c.test.mjs']);
    assert.equal(testsForLocations(['unknown.mjs'], index, all), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('失败报告的路径：绝对路径与 file: 地址都转成仓库相对路径，仓库外的丢掉', () => {
  const root = path.resolve('C:/repo');
  const text = [path.join(root, 'src', 'a.test.mjs'), pathToFileURL(path.join(root, 'web', 'b.test.js')).href, path.resolve('D:/other/x.mjs'), ''].join('\n');
  assert.deepEqual(parseFailLocations(text, root), ['src/a.test.mjs', 'web/b.test.js']);
});

test('超时：整棵进程树结束、记为失败；临时目录删掉', { timeout: 30_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bridge-check-selftest-'));
  try {
    // 子进程再起一个孙进程，两个都睡很久；超时后 'close' 能来，说明孙进程也被带走了
    writeFileSync(path.join(dir, 'sleep.mjs'), `
      import { spawn } from 'node:child_process';
      spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600000)'], { stdio: 'inherit' });
      console.log('tmp=' + process.env.MY_TMP);
      setTimeout(() => {}, 600000);
    `);
    const res = await runCheck({ argv: ['node', 'sleep.mjs'], env: { MY_TMP: '{tmp}' }, timeoutMs: 1500 }, { root: dir });
    assert.equal(res.ok, false);
    assert.equal(res.timedOut, true);
    const tmp = (res.out.match(/tmp=(\S+)/) || [])[1];
    assert.ok(tmp && !tmp.includes('{tmp}'), res.out);
    assert.equal(existsSync(tmp), false, '本项的临时目录没删');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('judge 能把退出码 0 判成失败', async () => {
  const res = await runCheck({ argv: ['node', '-e', 'console.log("LEFTOVER 3")'], judge: ({ out }) => ({ ok: !/LEFTOVER [1-9]/.test(out), note: 'x' }) }, { root: process.cwd() });
  assert.equal(res.code, 0);
  assert.equal(res.ok, false);
});

test('参数：--since 两种写法、--only 逗号分隔、未知选项报错', () => {
  assert.equal(parseArgs(['--since', 'abc']).since, 'abc');
  assert.equal(parseArgs(['--since=abc']).since, 'abc');
  assert.match(parseArgs(['--since']).error, /--since/);
  assert.deepEqual(parseArgs(['--only', 'unit,i18n', 'a.mjs']).only, ['unit', 'i18n']);
  assert.deepEqual(parseArgs(['--only', 'unit,i18n', 'a.mjs']).paths, ['a.mjs']);
  assert.match(parseArgs(['--bogus']).error, /--bogus/);
  assert.equal(parseArgs(['--jobs', '3']).jobs, 3);
  assert.match(parseArgs(['--jobs=0']).error, /--jobs/);
  assert.equal(fmtMs(61_000), '1 分 1 秒');
});

test('命令行路径：仓库内的转成相对路径，仓库外的保留绝对路径，目录展开', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'bridge-check-args-'));
  try {
    mkdirSync(path.join(root, 'web'));
    const out = normalizeArgs(root, ['src/a.mjs', 'D:/demos/x-demo/src/S.svelte', path.join(root, 'web')], root, (rel) => [`${rel}/b.js`]);
    assert.deepEqual(out, ['D:/demos/x-demo/src/S.svelte', 'src/a.mjs', 'web/b.js'].sort());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
