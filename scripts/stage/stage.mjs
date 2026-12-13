#!/usr/bin/env node
// 演出台命令行（只做编排，实现在 lib/）。接口约定见 bridge build 工作区 design/演出台/接口.md。
//
//   node scripts/stage/stage.mjs up     --runtime <目录> [--rev HEAD] [--port 8851] [--keep-data] [--ttl-min 720] [--json]
//   node scripts/stage/stage.mjs down   --runtime <目录> (--rev <commit> | --all) [--json]
//   node scripts/stage/stage.mjs status --runtime <目录> [--json]
//   node scripts/stage/stage.mjs clean  --runtime <目录> --rev <commit>     删副本（先拆依赖联接，共用缓存不受影响）
//   node scripts/stage/stage.mjs compile <剧本.json> [--out scene.json]       剧本 → scene（不用起实例；/api/stage/load 也直接收剧本）
//   node scripts/stage/stage.mjs validate <剧本.json>                      编译 + 查演起来会出岔子的地方（未登记的自定义模型、重名提示点、未知字段……）
//   node scripts/stage/stage.mjs export <会话 id…> [--user <成员>] --out <目录>  真实会话 → 剧本 + 素材 + 替换清单 + 时长清单（只读）
//        不给 --user = 主机管理员（CLAUDE_CONFIG_DIR 或 ~/.claude）；--config-dir / --side-dir 可直接指定
//
// --runtime 也可用环境变量 BRIDGE_STAGE_RUNTIME。每个 commit 导出到 <runtime>/<短 commit>/，依赖缓存在 <runtime>/_deps/。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveRev, exportRev } from './lib/archive.mjs';
import { ensureDeps } from './lib/deps.mjs';
import { ensureBuilt } from './lib/build.mjs';
import { startInstance, stopInstance, readState } from './lib/instance.mjs';
import { alive } from './lib/proc.mjs';
import { cleanRev } from './lib/clean.mjs';
import { loadSceneFile } from '../../src/stage/scene/compile.mjs';
import { exportScenes } from '../../src/stage/export/index.mjs';
import { validateScript } from '../../src/stage/scene/validate.mjs';
import os from 'node:os';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function parseArgs(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const s = argv[i];
    if (!s.startsWith('--')) { a._.push(s); continue; }
    const k = s.slice(2);
    if (['keep-data', 'json', 'all'].includes(k)) a[k] = true;
    else a[k] = argv[++i];
  }
  return a;
}

const args = parseArgs(process.argv.slice(2));
const cmd = args._[0];
const json = !!args.json;
const log = json ? (...m) => console.error(...m) : console.log;
const done = (obj, text) => { if (json) console.log(JSON.stringify(obj)); else if (text) console.log(text); };

function runtimeDir() {
  const r = args.runtime || process.env.BRIDGE_STAGE_RUNTIME;
  if (!r) throw new Error('要用 --runtime <目录> 或环境变量 BRIDGE_STAGE_RUNTIME 指定演出副本放哪');
  const abs = path.resolve(r);
  const rel = path.relative(REPO, abs);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) throw new Error(`演出副本不能放在仓库里面：${abs}`);
  fs.mkdirSync(abs, { recursive: true });
  return abs;
}

const revDirs = (runtime) => fs.readdirSync(runtime, { withFileTypes: true })
  .filter((e) => e.isDirectory() && /^[0-9a-f]{8,}$/.test(e.name)).map((e) => path.join(runtime, e.name));

async function up() {
  const runtime = runtimeDir();
  const sha = resolveRev(REPO, args.rev || 'HEAD');
  const dir = path.join(runtime, sha.slice(0, 8));
  log(`演出副本 ${sha.slice(0, 8)} → ${dir}`);
  if (exportRev(REPO, sha, dir)) log('  已从 git 导出');
  if (!fs.existsSync(path.join(dir, 'src', 'stage', 'boot.mjs'))) throw new Error(`${sha.slice(0, 8)} 早于演出台（没有 src/stage/boot.mjs），演不了`);
  ensureDeps({ runtime, dir, repo: REPO, log });
  ensureBuilt({ dir, sha, logFile: path.join(dir, 'logs', 'build.log'), log });
  const st = await startInstance({ dir, sha, port: args.port ? Number(args.port) : 0, keepData: !!args['keep-data'], ttlMin: Number(args['ttl-min']) || 720, log });
  done(st, `演出实例已起：${st.url}/  PID ${st.pid}\n  数据：${st.dataDir}\n  日志：${st.log}\n  收尾：node scripts/stage/stage.mjs down --runtime "${runtime}" --rev ${sha.slice(0, 8)}`);
}

async function down() {
  const runtime = runtimeDir();
  let dirs;
  if (args.all) dirs = revDirs(runtime);
  else if (args.rev) {
    const short = /^[0-9a-f]{8,40}$/i.test(args.rev) ? args.rev.slice(0, 8).toLowerCase() : resolveRev(REPO, args.rev).slice(0, 8);
    dirs = [path.join(runtime, short)];
  } else throw new Error('down 要 --rev <commit> 或 --all');
  const results = [];
  for (const dir of dirs) {
    if (!readState(dir)) continue;
    const r = await stopInstance(dir);
    results.push({ dir, ...r });
    log(r.stopped ? `已停 ${path.basename(dir)}（PID ${r.pid}）` : `${path.basename(dir)}：${r.reason}`);
  }
  if (!results.length) log('没有在跑的演出实例');
  done({ results });
  if (results.some((r) => !r.stopped && r.pid && alive(r.pid))) process.exitCode = 2;
}

function status() {
  const runtime = runtimeDir();
  const list = revDirs(runtime).map((dir) => ({ dir, state: readState(dir) })).filter((x) => x.state)
    .map(({ dir, state }) => ({ rev: path.basename(dir), ...state, alive: alive(state.pid) }));
  done({ instances: list }, list.length ? list.map((s) => `${s.rev}  ${s.alive ? '在跑' : '已退出'}  ${s.url}  PID ${s.pid}`).join('\n') : '没有演出实例');
}

function clean() {
  const runtime = runtimeDir();
  if (!args.rev) throw new Error('clean 要 --rev <commit>');
  const short = /^[0-9a-f]{8,40}$/i.test(args.rev) ? args.rev.slice(0, 8).toLowerCase() : resolveRev(REPO, args.rev).slice(0, 8);
  const dir = path.join(runtime, short);
  cleanRev(dir);
  done({ removed: dir }, `已删 ${dir}`);
}

function compile() {
  const file = args._[1];
  if (!file) throw new Error('compile 要给剧本文件');
  const scene = loadSceneFile(file);
  const text = JSON.stringify(scene, null, 2) + '\n';
  if (args.out) { fs.writeFileSync(path.resolve(args.out), text); done({ out: path.resolve(args.out), sessions: scene.sessions.length }, `已写 ${path.resolve(args.out)}`); }
  else process.stdout.write(text);
}

function exportCmd() {
  const sids = args._.slice(1);
  if (!args.out) throw new Error('export 要 --out <目录>');
  let configDir = args['config-dir'], sideDir = args['side-dir'];
  const names = [];
  if (args.user) {
    // 成员：<成员根>/<成员>/.bridge/claude；成员根取环境变量、再取本仓库 config.json 的 usersRoot
    let usersRoot = process.env.BRIDGE_USERS_ROOT;
    if (!usersRoot) { try { usersRoot = JSON.parse(fs.readFileSync(path.join(REPO, 'config.json'), 'utf8')).usersRoot; } catch { /* 没有 */ } }
    usersRoot = usersRoot || path.join(REPO, 'users');
    const member = path.join(usersRoot, args.user);
    configDir = configDir || path.join(member, '.bridge', 'claude');
    sideDir = sideDir || path.join(member, '.bridge');
    names.push(args.user);
  }
  configDir = configDir || process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  sideDir = sideDir || process.env.BRIDGE_DATA_ROOT || REPO;
  const out = path.resolve(args.out);
  // 自定义服务的显示名：主机的登记，成员的再加上成员自己那份（数据根 / claude-providers / users / <成员>）
  const dataRoot = process.env.BRIDGE_DATA_ROOT || REPO;
  const providerFiles = [path.join(dataRoot, 'claude-providers', 'providers.json'), ...(args.user ? [path.join(dataRoot, 'claude-providers', 'users', args.user, 'providers.json')] : [])];
  const r = exportScenes({ sids, configDir, sideDir, names, out, providerFiles });
  done(r, `已导出到 ${out}\n` + r.sessions.map((s) => `  ${s.id}「${s.title || ''}」${s.turns} 轮 ${s.blocks} 块`).join('\n')
    + `\n  素材 ${r.assets} 个，脱敏替换 ${r.scrubbed} 处，截短时长 ${r.clipped} 处（见 替换清单.md、时长清单.md）`);
}

function validateCmd() {
  const file = args._[1];
  if (!file) throw new Error('validate 要给剧本文件');
  const abs = path.resolve(file);
  let obj;
  try { obj = JSON.parse(fs.readFileSync(abs, 'utf8')); } catch (e) { throw new Error('读不了剧本 ' + abs + '：' + e.message); }
  const r = validateScript(obj, { baseDir: path.dirname(abs) });
  const text = [r.errors.length ? '错误：' : '', ...r.errors.map((e) => '  ✗ ' + e), r.warnings.length ? '提醒：' : '', ...r.warnings.map((w) => '  · ' + w),
    !r.errors.length ? (r.warnings.length ? '能装，但先看看上面的提醒。' : '没有问题。') : ''].filter(Boolean).join('\n');
  done({ ok: !r.errors.length, errors: r.errors, warnings: r.warnings }, text);
  if (r.errors.length) process.exitCode = 1;
}

try {
  if (cmd === 'up') await up();
  else if (cmd === 'compile') compile();
  else if (cmd === 'export') exportCmd();
  else if (cmd === 'validate') validateCmd();
  else if (cmd === 'clean') clean();
  else if (cmd === 'down') await down();
  else if (cmd === 'status') status();
  else { console.error('用法：stage.mjs up|down|status|clean|compile|export|validate <目录> …（见文件头）'); process.exitCode = 1; }
} catch (e) {
  console.error('[stage] ' + (e?.message || e));
  if (json) console.log(JSON.stringify({ error: String(e?.message || e) }));
  process.exitCode = 1;
}
