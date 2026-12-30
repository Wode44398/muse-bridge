// 按配置档收进程：用 node 起的替身真跑一遍，只有目录完整相等的才收。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { reapProfile, reapProfileSync, usesProfile } from './profile-reaper.mjs';

const root = path.join(os.tmpdir(), `bridge reap ${process.pid}`);
const dir = path.join(root, 'browser-profile');
const IDLE = 'setInterval(()=>{},1000);setTimeout(()=>process.exit(),60000)';

// arg = 命令行里原样的那一段：引号怎么加由用例决定，Node 不再替我们加一遍
function dummy(arg) {
  const child = process.platform === 'win32'
    ? spawn(process.execPath, ['-e', `"${IDLE}"`, '--', arg], { stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true, argv0: `"${process.execPath}"` })
    : spawn(process.execPath, ['-e', IDLE, '--', arg.replaceAll('"', '')], { stdio: 'ignore' });
  child.gone = new Promise((r) => child.once('exit', r));
  return child;
}
const exited = (c) => c.exitCode != null || c.signalCode != null;

for (const [name, reap] of [['异步', reapProfile], ['同步', reapProfileSync]]) {
  test(`只收目录完整相等的（${name}）`, { timeout: 60_000 }, async () => {
    const hit = [dummy(`"--user-data-dir=${dir}"`), dummy(`--user-data-dir="${dir}${path.sep}"`)];
    const miss = [dummy(`"--user-data-dir=${dir}-2"`), dummy(`"--user-data-dir=${path.join(dir, 'x')}"`), dummy(`"--user-data-dir=${root}"`), dummy(`"--other=${dir}"`)];
    try {
      await Promise.all([...hit, ...miss].map((c) => new Promise((r) => c.once('spawn', r))));
      assert.equal(await reap(dir, process.execPath), hit.length);
      await Promise.all(hit.map((c) => c.gone));
      await new Promise((r) => setTimeout(r, 300));
      assert.deepEqual(miss.map(exited), miss.map(() => false), '目录只是像，不能收');
    } finally { for (const c of [...hit, ...miss]) c.kill('SIGKILL'); }
  });
}

test('目录说不清就什么都不做', async () => {
  for (const d of ['', 'browser-profile', path.parse(process.cwd()).root]) {
    assert.equal(await reapProfile(d, process.execPath), 0);
    assert.equal(reapProfileSync(d, process.execPath), 0);
  }
});

test('没有引号的命令行：目录后面必须是结尾、下一个参数或起始页', () => {
  const line = (rest) => `/opt/chrome --headless=new --user-data-dir=/data/a b/profile${rest}`;
  const d = '/data/a b/profile';
  for (const ok of ['', ' ', '/', ' --x', ' about:blank', '/ https://example.com']) assert.equal(usesProfile(line(ok), d), true, ok);
  for (const no of ['-2', '/sub', ' 2 --x', '2']) assert.equal(usesProfile(line(no), d), false, no);
  assert.equal(usesProfile(`/opt/chrome --user-data-dir=${d} --user-data-dir=/other`, d), false, '重复给出时以最后一个为准');
  assert.equal(usesProfile('/opt/chrome', d), false);
});
