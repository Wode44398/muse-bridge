// 跑一项检查：起子进程、收输出、超时整棵树结束、给本项一个用完即删的临时目录。
// 子进程一律直接起 node（不经 shell、不经 npx），记下的 PID 就是干活的进程，结束时 taskkill /T 收得干净。

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const FAIL_REPORTER = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fail-reporter.mjs')).href;

const MAX_OUT = 4 * 1024 * 1024;
// bridge 里跑的会话带着换号代理的地址，claude-upstream 的测试会因此误报；NODE_TEST_CONTEXT 在 node --test
// 里跑本脚本时会被继承，子进程的 node --test 见到它就改走子报告协议、什么都不打印
const STRIP_ENV = ['ANTHROPIC_BASE_URL', '_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL', 'NODE_TEST_CONTEXT'];

const live = new Set();

export function killTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else { try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* 已经退了 */ } } }
}

// 被 Ctrl+C 或异常打断时，把还在跑的子进程树一起带走
export function killAll() {
  for (const pid of live) killTree(pid);
  live.clear();
}

// 失败报告器（fail-reporter.mjs）写出的绝对路径 → 仓库相对路径。这里是「用例定义在哪个文件」，
// 可能是测试共用的帮手模块，由 tests-index.mjs 的 testsForLocations 换回测试文件。
export function parseFailLocations(text, root) {
  const out = new Set();
  for (const line of String(text).split(/\r?\n/)) {
    const f = line.trim();
    if (!f) continue;
    const abs = f.startsWith('file:') ? fileURLToPath(f) : f;
    const rel = path.relative(root, path.resolve(root, abs)).split(path.sep).join('/');
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) out.add(rel);
  }
  return [...out].sort();
}

export async function runCheck(check, { root, verbose = false } = {}) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'bridge-check-'));
  const sub = (s) => String(s).split('{tmp}').join(tmp);
  let argv = check.argv.map(sub);
  const failFile = path.join(tmp, 'failed.txt');
  if (check.tests) {
    const at = argv.indexOf('--test');
    argv = [...argv.slice(0, at + 1), '--test-reporter=spec', '--test-reporter-destination=stdout',
      `--test-reporter=${FAIL_REPORTER}`, `--test-reporter-destination=${failFile}`, ...argv.slice(at + 1)];
  }
  const env = { ...process.env };
  for (const k of STRIP_ENV) delete env[k];
  for (const [k, v] of Object.entries(check.env || {})) env[k] = sub(v);
  env.FORCE_COLOR = '0';

  const started = Date.now();
  let out = '';
  let timedOut = false;
  const result = await new Promise((resolve) => {
    let child;
    try {
      child = spawn(argv[0] === 'node' ? process.execPath : argv[0], argv.slice(1), {
        cwd: path.join(root, check.cwd || ''), env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      });
    } catch (e) {
      resolve({ code: -1, error: e.message });
      return;
    }
    live.add(child.pid);
    const onData = (d) => {
      const s = d.toString();
      if (verbose) process.stdout.write(s);
      out += s;
      if (out.length > MAX_OUT) out = out.slice(-MAX_OUT);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const timer = setTimeout(() => { timedOut = true; killTree(child.pid); }, check.timeoutMs || 300_000);
    child.on('error', (e) => { clearTimeout(timer); live.delete(child.pid); resolve({ code: -1, error: e.message }); });
    // 'close' 要等所有继承了管道的孙进程都退；超时后 taskkill /T 已经整树结束
    child.on('close', (code) => { clearTimeout(timer); live.delete(child.pid); resolve({ code: code ?? -1 }); });
  });

  const ms = Date.now() - started;
  let failedLocs = [];
  if (check.tests && result.code !== 0) {
    try { failedLocs = parseFailLocations(readFileSync(failFile, 'utf8'), root); } catch { /* 没写出报告就整组重现 */ }
  }
  let verdict = { ok: result.code === 0, note: result.error || '' };
  if (!timedOut && !result.error && check.judge) {
    try { verdict = check.judge({ code: result.code, out, files: check.files || [], tmp }); }
    catch (e) { verdict = { ok: false, note: '判定出错：' + e.message }; }
  }
  if (timedOut) verdict = { ok: false, note: `超过 ${Math.round((check.timeoutMs || 300_000) / 60_000)} 分钟，已结束` };
  else if (!verdict.note && result.code !== 0 && !verdict.ok) verdict.note = `退出码 ${result.code}`;

  for (let i = 0; i < 5; i++) {
    try { rmSync(tmp, { recursive: true, force: true }); break; }
    catch { await new Promise((r) => setTimeout(r, 300)); }
  }
  return { ...verdict, code: result.code, ms, out, timedOut, failedLocs };
}
