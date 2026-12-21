// 执行者对外界的全部动作（git、升号、出包、拷贝、排重启）。执行者只经这个对象办事，测试里换成假的。
// cfg.production = 主目录就是正式服的程序目录。不是（彩排、测试）时：不排重启、不写正式的重启日志、
// 出包记录改写到状态目录里，免得出现在所有会话的 release-status 里。
import { existsSync, readFileSync, writeFileSync, statSync, copyFileSync, renameSync, unlinkSync, readdirSync, mkdirSync, symlinkSync, lstatSync, appendFileSync, createReadStream } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { runSync, runToFile } from './run.mjs';
import { realProc } from './proc.mjs';
import { pickGradleDaemons } from './decide.mjs';
import { localTime } from './store.mjs';

export const BUMP_FILES = ['src/config/versions.mjs', 'src/config/changelog.json', 'web/src/i18n/en/server.js'];
// 出包工作树要从主目录借的重目录（不进 git）：少了 harness 两个，出包第一步就找不到 @xterm/xterm
const JUNCTIONS = ['.bin', 'node_modules', 'web/node_modules', 'harness/node_modules', 'harness/web/node_modules', 'android/.toolchain'];
const APK_RE = /^ClaudeBridge-offline-(\d+)\.apk$/;

export const codeOf = (text) => Number((/^export const APP_VERSION_CODE = (\d+);/m.exec(text || '') || [])[1] || 0);
const norm = (p) => path.resolve(String(p || '')).toLowerCase();

// 输出被 trim 过，第一行状态码前的空格可能没了：按「状态码 + 空格」整体去掉，不按固定 3 个字符切
export const porcelainPaths = (out) => String(out || '').split(/\r?\n/).filter(Boolean).map((l) => l.replace(/^[ MADRCUT?!]{1,2} /, '').trim());

// git merge 的失败原因（git 输出已切成英文）；dirty 时带上挡路的文件
export function classifyFf(out) {
  const s = String(out || '');
  if (/would be overwritten|local changes/i.test(s)) {
    const files = s.split(/\r?\n/).filter((l) => /^\t/.test(l)).map((l) => l.trim()).filter(Boolean);
    return { reason: 'dirty', files };
  }
  if (/not possible to fast-forward|diverging/i.test(s)) return { reason: 'not-ff', files: [] };
  if (/index\.lock|unable to create/i.test(s)) return { reason: 'locked', files: ['.git/index.lock'] };
  return { reason: 'other', files: [] };
}

export function parseRestartOutput(code, out) {
  const sch = /scheduled (\S+)/.exec(out || ''), wait = /already waiting: (\S+)/.exec(out || '');
  return { ok: code === 0 && !!(sch || wait), scheduled: sch?.[1] || '', waiting: wait?.[1] || '', out: out || '' };
}

export function sha256(file) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

// 先拷成临时文件再改名：手机可能正在下载同名的 ClaudeBridge-offline.apk，直接覆盖写会让它读到半截
function copyAtomic(src, dst) {
  const tmp = `${dst}.release-tmp`;
  copyFileSync(src, tmp);
  try { renameSync(tmp, dst); } catch (e) {
    try { copyFileSync(src, dst); } finally { try { unlinkSync(tmp); } catch {} }
    if (!existsSync(dst)) throw e;
  }
}

const robocopyOk = (code) => code >= 0 && code < 8;

// 网页端拷进主目录：
// · 不带删除：主目录的 public/app 故意新旧 hash 并存（开着的旧页面还要懒加载旧资源），/MIR 会把它们删光；
// · /XO：主目录里更新的同名文件不拿旧的盖（robocopy 默认只要时间不同就覆盖）；
// · 根目录的入口页（index.html 等）最后单独拷：拷到一半失败时，入口页还指着旧 chunk，不会引用还没拷到的文件；
// · 主目录的 index.html 比这次构建的新，说明这期间别的会话部署过网页端：整份不拷，免得回退。
export function copyWebTree(src, dst, { run = runSync } = {}) {
  const srcIndex = path.join(src, 'index.html'), dstIndex = path.join(dst, 'index.html');
  if (!existsSync(srcIndex)) return { ok: false, out: `${src} 里没有 index.html` };
  if (existsSync(dstIndex) && statSync(dstIndex).mtimeMs > statSync(srcIndex).mtimeMs) {
    return { ok: true, skipped: `主目录的 public/app/index.html（${localTime(statSync(dstIndex).mtime)}）比这次构建的新，别的会话在这之后部署过网页端，这次不拷` };
  }
  const entries = readdirSync(src).filter((f) => /\.html$/i.test(f) && statSync(path.join(src, f)).isFile());
  const common = ['/R:2', '/W:1', '/NP', '/NFL', '/NDL', '/NJH', '/XO'];
  const a = run('robocopy.exe', [src, dst, '/E', ...common, '/XF', ...entries.map((f) => path.join(src, f))], { timeoutMs: 600000 });
  if (!robocopyOk(a.code)) return { ok: false, code: a.code, out: a.out };
  const b = run('robocopy.exe', [src, dst, ...entries, ...common], { timeoutMs: 120000 });
  return { ok: robocopyOk(b.code), code: robocopyOk(b.code) ? a.code : b.code, out: `${a.out}\n${b.out}` };
}

export function createRealEnv(cfg, { store, proc = realProc } = {}) {
  const { repo, worktree: wt } = cfg;
  // 快进失败的原因按 git 的英文提示认：本机 git 可能输出中文，统一切成英文
  const gitEnv = { ...process.env, LC_ALL: 'C', LANG: 'C', LANGUAGE: 'C' };
  const git = (root, args, opts) => runSync('git', ['-C', root, ...args], { env: gitEnv, ...opts });
  const gitOk = (root, args, opts) => {
    const r = git(root, args, opts);
    if (r.code !== 0) throw new Error(`git ${args.join(' ')} 失败（${r.code}）：${r.out || r.error}`);
    return r.out;
  };
  // build-apk.ps1 把出包记录写在 %TEMP%\bridge-apk-builds；彩排时把它的 TEMP 指到状态目录里
  const buildTmp = () => (cfg.production ? os.tmpdir() : path.join(store.dir, 'apk-tmp'));

  // 主干上把版本号改成 code 的那次提交（-G 也会命中把这个号改掉的那次：逐个看提交里的号是不是正好它）
  function bumpCommitOf(code) {
    const r = git(repo, ['log', '--format=%H', '-G', `^export const APP_VERSION_CODE = ${code};`, 'refs/heads/main', '--', 'src/config/versions.mjs'], { timeoutMs: 120000 });
    for (const c of r.out.split(/\r?\n/).filter(Boolean)) {
      if (codeOf(git(repo, ['show', `${c}:src/config/versions.mjs`]).out) === code) return c;
    }
    return null;
  }
  const isAncestor = (a, b) => {
    const r = git(repo, ['merge-base', '--is-ancestor', a, b]);
    if (r.code === 0) return true;
    if (r.code === 1) return false;
    throw new Error(`git merge-base 失败：${r.out || r.error}`);
  };

  const env = {
    production: !!cfg.production,
    now: () => new Date(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    startTime: (pid) => proc.startTime(pid),
    // 上一个执行者留下的子进程：只有 PID 和创建时间都对上才结束（连同按创建时间核对过的子孙）
    killIfSame: async (pid, created) => (await proc.killTreeVerified(pid, created)).result,

    mainTip: () => gitOk(repo, ['rev-parse', 'refs/heads/main']),
    mainBranchCheckedOut: () => git(repo, ['symbolic-ref', '-q', 'HEAD']).out === 'refs/heads/main',
    mainCodes(ref = 'refs/heads/main') {
      const head = codeOf(gitOk(repo, ['show', `${ref}:src/config/versions.mjs`]));
      let disk = 0;
      try { disk = codeOf(readFileSync(path.join(repo, 'src/config/versions.mjs'), 'utf8')); } catch {}
      return { head, disk };
    },
    isAncestor,
    bumpCommitOf,

    // 出包工作树只给执行者用：不存在就建，存在就强制签出（里面不会有别人的改动，有也是上次中断留下的半截升号）
    prepareWorktree(commit) {
      if (norm(wt) === norm(repo)) throw new Error('出包工作树不能是主目录');
      if (!existsSync(path.join(wt, '.git'))) {
        if (existsSync(wt) && readdirSync(wt).length) throw new Error(`${wt} 已存在但不是 git 工作树（没有 .git），不敢动它：确认没用后删掉（先拆目录联接）`);
        let r = git(repo, ['worktree', 'add', '--detach', wt, commit], { timeoutMs: 600000 });
        // 目录被删过但登记还在：-f 照样建
        if (r.code !== 0 && /already registered|missing but/i.test(r.out)) r = git(repo, ['worktree', 'add', '-f', '--detach', wt, commit], { timeoutMs: 600000 });
        if (r.code !== 0) throw new Error(`建出包工作树失败：${r.out || r.error}`);
      } else {
        const common = norm(path.resolve(wt, gitOk(wt, ['rev-parse', '--git-common-dir'])));
        if (common !== norm(path.join(repo, '.git'))) throw new Error(`${wt} 不是 ${repo} 的工作树`);
        gitOk(wt, ['checkout', '--force', '--detach', commit], { timeoutMs: 600000 });
      }
      for (const rel of JUNCTIONS) {
        const src = path.join(repo, rel), dst = path.join(wt, rel);
        if (!existsSync(src)) continue;
        let has = false;
        try { lstatSync(dst); has = true; } catch {}
        if (has) continue;
        mkdirSync(path.dirname(dst), { recursive: true });
        symlinkSync(src, dst, 'junction');
      }
      const lp = path.join(repo, 'android/local.properties'), lpDst = path.join(wt, 'android/local.properties');
      if (existsSync(lp) && !existsSync(lpDst) && existsSync(path.dirname(lpDst))) copyFileSync(lp, lpDst);
    },
    snapshot() {
      return {
        head: gitOk(wt, ['rev-parse', 'HEAD']),
        reflog: gitOk(wt, ['reflog', '-1', '--format=%H %gd %gs']),
        dirty: gitOk(wt, ['status', '--porcelain', '--untracked-files=no']),
      };
    },

    bump({ expect, title, notes, titleEn, notesEn, batchId }) {
      // 中文经命令行转给 PowerShell 会转码；这里是 node 直接起 node（Unicode 命令行），标题照传，长说明仍走文件
      const nf = store.tmpFile(`${batchId}-notes.txt`);
      writeFileSync(nf, notes);
      const args = [path.join(wt, 'scripts/bump-version.mjs'), '--expect', String(expect), '--title', title, '--notes-file', nf];
      if (titleEn) args.push('--title-en', titleEn);
      if (notesEn) { const ef = store.tmpFile(`${batchId}-notes-en.txt`); writeFileSync(ef, notesEn); args.push('--notes-en-file', ef); }
      const r = runSync(process.execPath, args, { cwd: wt });
      const m = /^ok (\d+) \/ (\S+)/m.exec(r.out);
      if (r.code === 0 && m) return { ok: true, code: Number(m[1]), name: m[2], out: r.out };
      return { ok: false, mismatch: /versions\.mjs 现在是 \d+，不是 --expect/.test(r.out), out: r.out || r.error };
    },
    commitBump({ message, batchId }) {
      const changed = porcelainPaths(gitOk(wt, ['status', '--porcelain', '--untracked-files=no']));
      const extra = changed.filter((f) => !BUMP_FILES.includes(f));
      if (extra.length) return { ok: false, out: `升号之后出包工作树里多了别的改动：${extra.join('、')}` };
      if (!changed.includes('src/config/versions.mjs')) return { ok: false, out: '升号之后 versions.mjs 没有变化' };
      const mf = store.tmpFile(`${batchId}-commit-msg.txt`);
      writeFileSync(mf, message);
      gitOk(wt, ['add', '--', ...changed]);
      const r = git(wt, ['commit', '-q', '-F', mf], { timeoutMs: 120000 });
      if (r.code !== 0) return { ok: false, out: r.out || r.error };
      return { ok: true, sha: gitOk(wt, ['rev-parse', 'HEAD']), files: changed };
    },
    // git 自己会拒绝覆盖主目录里没提交的同名文件，也拒绝非快进：原因和挡路的文件报回去，由执行者决定等还是重来
    ffMain(sha) {
      const r = git(repo, ['merge', '--ff-only', '-q', sha], { timeoutMs: 120000 });
      if (r.code === 0) return { ok: true };
      return { ok: false, ...classifyFf(r.out), out: r.out || r.error };
    },

    async buildApk({ code, logFile, onSpawn }) {
      const started = Date.now();
      const e = { ...process.env, BRIDGE_DATA_ROOT: repo };
      delete e.BRIDGE_APK_OUT;
      if (!cfg.production) { mkdirSync(buildTmp(), { recursive: true }); e.TEMP = e.TMP = buildTmp(); }
      // 输出编码定成 UTF-8：默认按系统代码页写日志，中文提示和 vite 的 UTF-8 输出混在一起没法读。
      // 用 -Command 不用 -EncodedCommand：后者在输出被重定向时会把进度、提示流按 CLIXML 写进日志
      const script = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; & '${path.join(wt, 'build-apk.ps1').replace(/'/g, "''")}'`;
      if (script.includes('"')) throw new Error('出包工作树路径里不能有双引号');
      const r = await runToFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script],
        { cwd: wt, env: e, logFile, timeoutMs: cfg.buildTimeoutMs || 30 * 60000, onSpawn });
      const apk = path.join(wt, `ClaudeBridge-offline-${code}.apk`);
      const fresh = existsSync(apk) && statSync(apk).mtimeMs >= started - 2000;
      const rec = findBuildRecord(buildTmp(), wt);
      let why = '';
      if (r.timedOut) why = '出包超时，已结束这次出包的进程树';
      else if (r.code !== 0) why = `build-apk.ps1 退出码 ${r.code}${r.error ? `（${r.error}）` : ''}`;
      else if (!fresh) why = `没找到这次出的 ${path.basename(apk)}`;
      else if (rec && new Date(rec.updatedAt || rec.startedAt).getTime() >= started - 2000 && (rec.state !== 'done' || Number(rec.code) !== code)) why = `出包记录是 ${rec.code} 号 / ${rec.state}，不是 ${code} 号 / done`;
      if (why) return { ok: false, why, exitCode: r.code };
      return { ok: true, apk, sha256: await sha256(apk), exitCode: r.code };
    },
    // 出包留下的 Gradle 守护进程：按 PID + 创建时间认准、连同核对过的子孙结束，别让它常驻占着工作树里的文件
    async reapGradle(since) {
      let daemons = [];
      try { daemons = pickGradleDaemons(proc.listProcesses('java.exe'), wt, since); } catch { return []; }
      const out = [];
      for (const d of daemons) {
        const r = await proc.killTreeVerified(d.pid, d.created);
        out.push(`${d.pid}（${r.result}）`);
      }
      return out;
    },
    async buildWeb({ logFile, onSpawn }) {
      const started = Date.now();
      const e = { ...process.env };
      delete e.BRIDGE_APK_OUT;
      const r = await runToFile('cmd.exe', ['/d', '/s', '/c', 'npm run build'], { cwd: path.join(wt, 'web'), env: e, logFile, timeoutMs: cfg.webTimeoutMs || 20 * 60000, onSpawn });
      const idx = path.join(wt, 'public/app/index.html');
      if (r.timedOut) return { ok: false, why: '构建网页端超时' };
      if (r.code !== 0) return { ok: false, why: `npm run build 退出码 ${r.code}` };
      if (!existsSync(idx) || statSync(idx).mtimeMs < started - 2000) return { ok: false, why: '没找到这次构建出的 public/app/index.html' };
      return { ok: true };
    },

    mainApks() {
      return readdirSync(repo).map((f) => APK_RE.exec(f)).filter(Boolean).map((m) => ({ code: Number(m[1]), file: path.join(repo, m[0]) }));
    },
    sha256,
    // 主目录里那个号的包带没带上这些提交：先看出包记录里那一包的提交，没有就看主干上升到这个号的那次提交。
    // 都查不到返回 null（认不出），由执行者落成需要人看的失败，不当成「已带上」
    carrierContains(code, commits) {
      const recs = [buildTmp(), os.tmpdir()].flatMap((t) => allBuildRecords(t)).filter((r) => Number(r.code) === code && r.state === 'done' && r.commit && !r.suffix);
      const candidates = [...new Set(recs.map((r) => r.commit))];
      const bc = bumpCommitOf(code);
      if (bc) candidates.push(bc);
      for (const c of candidates) {
        try { if (commits.every((x) => isAncestor(x, c))) return { ok: true, via: c }; } catch {}
      }
      return candidates.length ? { ok: false, via: candidates.join('、') } : { ok: null };
    },
    copyApkVersioned(code, src) { copyAtomic(src, path.join(repo, `ClaudeBridge-offline-${code}.apk`)); },
    copyApkGeneric(src) { copyAtomic(src, path.join(repo, 'ClaudeBridge-offline.apk')); },
    copyWeb: () => copyWebTree(path.join(wt, 'public/app'), path.join(repo, 'public/app')),
    scheduleRestart(code) {
      if (!cfg.production) return { ok: true, skipped: '主目录不是正式服的程序目录（彩排），不排重启' };
      // -Root 显式给：idle-restart.ps1 的默认值是写死的正式目录
      const r = runSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(repo, 'scripts/idle-restart.ps1'), '-Schedule', '-Tag', String(code), '-Root', repo], { timeoutMs: 120000 });
      return parseRestartOutput(r.code, r.out || r.error);
    },
    noteRestart(code, text) {
      const line = `${localTime()} [note-${code}] ${text}\r\n`;
      if (!cfg.production) { appendFileSync(path.join(store.dir, 'restart-notes.txt'), line); return; }
      const dir = path.join(os.tmpdir(), 'bridge-idle-restart');
      mkdirSync(dir, { recursive: true });
      appendFileSync(path.join(dir, 'log.txt'), line);
    },
    async liveCode() {
      if (!cfg.liveUrl) return 0;
      try {
        const r = await fetch(cfg.liveUrl, { signal: AbortSignal.timeout(2500) });
        return Number((await r.json()).code) || 0;
      } catch { return 0; }
    },
  };
  return env;
}

function allBuildRecords(tmp) {
  const dir = path.join(tmp, 'bridge-apk-builds');
  const out = [];
  try {
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
      try { out.push(JSON.parse(readFileSync(path.join(dir, f), 'utf8').replace(/^﻿/, ''))); } catch {}
    }
  } catch {}
  return out;
}

// build-apk.ps1 每包写一份 <TEMP>\bridge-apk-builds\<工作树>.json；按记录里的 root 认是不是这棵树的
export function findBuildRecord(tmp, wt) {
  return allBuildRecords(tmp).find((j) => j.root && norm(j.root) === norm(wt) && !j.suffix) || null;
}
