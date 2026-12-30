// Edge 会「自我重启」：spawn 到的进程随即以 code 0 退出，真正的浏览器是它另起的一个进程（环境里带 __COMPAT_LAYER 时必现）。
// 这里真起本机 Edge，钉住两件事：重启之后照样能起、能用；关掉（以及起不来）之后，这个配置档的进程一个不剩。
// 浏览器一次只起一个；每个用例都先取证、再按配置档目录的完整取值兜底收尸，最后才断言。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CdpSession, headlessArgs } from './cdp.mjs';
import { browserEnv, readPortFile, startBrowser } from './cdp/browser-proc.mjs';
import { reapProfile } from './cdp/profile-reaper.mjs';
import { acquireHeadlessHost } from './headless-host.mjs';

const EDGE = process.platform !== 'win32' ? '' : [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].find((p) => fs.existsSync(p)) || '';
const opts = { skip: EDGE ? false : '需要 Windows + Edge', timeout: 90_000 };

// 命令行里 --user-data-dir 恰好是 dir 的 msedge 进程号；kill = 顺手逐个结束。不借用被测代码里的同类函数。
function edgeOn(dir, kill = false) {
  const script = `$d = $env:T_PROFILE
$rx = [regex]::Escape('--user-data-dir=') + '"?' + [regex]::Escape($d) + '\\\\?("|\\s|$)'
Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine -match $rx } | ForEach-Object { ${kill ? 'Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; ' : ''}$_.ProcessId }`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true, timeout: 30_000, env: { ...process.env, T_PROFILE: dir },
  });
  assert.equal(r.status, 0, '查进程的脚本要跑得通：' + r.stderr);
  return String(r.stdout).split(/\s+/).filter(Boolean).map(Number);
}

async function withEnv(vars, fn) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { return await fn(); } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}
// 装了 Chrome 的机器上默认先用 Chrome，而会自我重启的是 Edge：点名用它
const withCompatLayer = (fn) => withEnv({ __COMPAT_LAYER: 'DetectorsAppHealth', BRIDGE_BROWSER: EDGE }, fn);

async function shared(extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-relaunch-'));
  const dir = path.join(root, 'profile');
  let failure = null, running = [], lease = null;
  try {
    lease = await acquireHeadlessHost(dir, { browserPath: EDGE, args: headlessArgs(), ...extra });
    assert.equal(lease.alive, true);
    const v = await (await fetch(lease.cdpBase + '/json/version')).json();
    assert.match(v.Browser, /Edg|Chrome/);
    running = edgeOn(dir);
    // 起来之后过一阵再看：启动器早就退了，登记的宿主仍然要算活着，再要一份拿到的是同一个
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(lease.alive, true, '启动器退出不等于浏览器没了');
    const again = await acquireHeadlessHost(dir, { browserPath: EDGE, args: headlessArgs(), ...extra });
    assert.equal(again.port, lease.port);
    await again.release();
  } catch (e) { failure = e; }
  await lease?.release();
  const left = edgeOn(dir, true);
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  if (failure) throw Object.assign(failure, { message: `${failure.message}（此时还留着 ${left.length} 个进程）` });
  assert.ok(running.length >= 1, '取证方法本身要认得出这个配置档的进程');
  assert.deepEqual(left, [], '关掉之后这个配置档的进程一个都不许剩');
}

async function temporary() {
  const s = new CdpSession();
  let failure = null, running = [];
  try {
    await s.launch('about:blank', { desktop: false });
    await s.navigate('data:text/html,<title>relaunched</title><p>ok</p>');
    assert.equal(await s.title(), 'relaunched');
    running = edgeOn(path.join(s.tmp, 'profile'));
  } catch (e) { failure = e; }
  const tmp = s.tmp;
  s.close();
  await s.closed;
  const left = tmp ? edgeOn(path.join(tmp, 'profile'), true) : [];
  const dirLeft = Boolean(tmp) && fs.existsSync(tmp);
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  if (failure) throw Object.assign(failure, { message: `${failure.message}（此时还留着 ${left.length} 个进程）` });
  assert.ok(running.length >= 1, '取证方法本身要认得出这个配置档的进程');
  assert.deepEqual(left, [], '关掉之后这个配置档的进程一个都不许剩');
  assert.equal(dirLeft, false, '临时配置档目录应已删掉');
}

test('会触发自我重启的环境里，共享宿主能起、能复用、关干净', opts, () => withCompatLayer(() => shared()));
test('会触发自我重启的环境里，临时配置档能起、能用、关干净', opts, () => withCompatLayer(() => temporary()));

// 换掉环境与跳过参数，强制 Edge 走「自我重启」：不能指望每台机器、每个版本都认得那个参数
const relaunching = {
  args: headlessArgs().filter((a) => a !== '--edge-skip-compat-layer-relaunch'),
  deps: { spawn: (file, args, o) => spawn(file, args, { ...o, env: process.env }) },
};
test('Edge 真的自我重启了：接管新进程，照样能起、能复用、关干净', opts, () => withCompatLayer(() => shared(relaunching)));
test('Edge 自我重启后端口迟迟不来：报错之前先把新进程收干净', opts, () => withCompatLayer(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-relaunch-'));
  const dir = path.join(root, 'profile');
  let seen = 0;
  const started = startBrowser({
    browserPath: EDGE, dir, tmp: root, graceMs: 3000,
    args: [...relaunching.args, `--user-data-dir=${dir}`, 'about:blank'],
    deps: { ...relaunching.deps, readPort: () => null, reap: async (...a) => { seen = edgeOn(dir).length; return reapProfile(...a); } },
  });
  await assert.rejects(started, /暴露调试端口前已退出/);
  const left = edgeOn(dir, true);
  const dirLeft = fs.existsSync(root);
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  assert.ok(seen >= 1, '收之前新进程确实在');
  assert.deepEqual(left, []);
  assert.equal(dirLeft, false, '临时目录应已删掉');
}));

test('配置档被上次留下、又联系不上的浏览器占着：先收掉它，第一次就能起来', opts, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-relaunch-'));
  const dir = path.join(root, 'profile');
  const portFile = path.join(dir, 'DevToolsActivePort');
  spawn(EDGE, [...headlessArgs(), `--user-data-dir=${dir}`, 'about:blank'], { stdio: 'ignore', windowsHide: true, env: browserEnv() });
  for (let i = 0; i < 150 && !readPortFile(dir); i++) await new Promise((r) => setTimeout(r, 100));
  fs.rmSync(portFile, { force: true, maxRetries: 10, retryDelay: 100 });
  const before = edgeOn(dir);
  let failure = null, lease = null;
  try {
    lease = await acquireHeadlessHost(dir, { browserPath: EDGE, args: headlessArgs() });
    assert.equal(lease.alive, true);
  } catch (e) { failure = e; }
  await lease?.release();
  // 收的那一刻旧浏览器正在起的子进程不在名单里，它们连不上主进程，十几秒内自己退出
  const until = Date.now() + 25_000;
  while (edgeOn(dir).length && Date.now() < until) await new Promise((r) => setTimeout(r, 500));
  const left = edgeOn(dir, true);
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  assert.ok(before.length >= 1, '占着配置档的浏览器确实在');
  if (failure) throw failure;
  assert.deepEqual(left, []);
});
