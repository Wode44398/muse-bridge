// check.mjs 的编排：读参数 → 收改动 → 建单测索引 → 排计划 → 逐项串行跑 → 汇总。

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { gitChanges, listSourceFiles, normalizeArgs, demoDirOf, verifyCommit } from './changes.mjs';
import { buildTestIndex, testsForLocations } from './tests-index.mjs';
import { makePlan, reproOf } from './plan.mjs';
import { runCheck, killAll } from './runner.mjs';
import { RULES, TEST_RUNNERS } from './rules.mjs';

export const HELP = `用法：node scripts/check.mjs [选项] [路径…]

不带路径：查工作区相对 HEAD 的改动（含未跟踪的源码文件），只跑和这些文件有关的检查。
带路径：只查这些文件或目录（仓库外的样稿目录也可以，会跑样稿闪动检测）。

  --since <提交>   再加上这个提交以来（到 HEAD）的提交里改过的文件
  --full           连慢的一起跑：前端构建、样稿台自测、全量单测、全量多语言体检
  --dry-run        只列出会跑哪些检查和为什么，不跑
  --only <id,…>    只跑这几项（id 见 --dry-run 的输出，前缀匹配，如 unit、i18n）
  --jobs <n>       最多几项同时跑，默认 2（带无头浏览器的检测总是单独跑）
  --verbose        边跑边打印每项的完整输出（一项一项跑）
  -h, --help       显示本说明

默认档目标两分钟内跑完；有失败时最后列出失败项和重现命令，退出码 1。
只读：不改仓库里的文件，各项的临时产物放系统临时目录、跑完删掉，不留常驻进程。`;

export function parseArgs(argv) {
  const opts = { since: null, full: false, dryRun: false, verbose: false, only: null, jobs: 2, help: false, paths: [], error: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = (name) => {
      if (a.startsWith(name + '=')) return a.slice(name.length + 1);
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) { opts.error = `${name} 后面要跟一个值`; return null; }
      return v;
    };
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--full') opts.full = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--verbose') opts.verbose = true;
    else if (a === '--since' || a.startsWith('--since=')) opts.since = val('--since');
    else if (a === '--only' || a.startsWith('--only=')) opts.only = (val('--only') || '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--jobs' || a.startsWith('--jobs=')) {
      const n = Number(val('--jobs'));
      if (Number.isInteger(n) && n >= 1 && n <= 8) opts.jobs = n; else if (!opts.error) opts.error = '--jobs 要 1–8 的整数';
    }
    else if (a.startsWith('-')) opts.error = `不认识的选项：${a}`;
    else opts.paths.push(a);
  }
  return opts;
}

export function fmtMs(ms) {
  if (ms < 1000) return `${ms}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  return `${Math.floor(s / 60)} 分 ${Math.round(s % 60)} 秒`;
}

// 终端里中文占两格
const width = (s) => [...s].reduce((a, ch) => a + (/[\u1100-\uffff]/.test(ch) ? 2 : 1), 0);
const short = (list, n = 3) => list.slice(0, n).join('、') + (list.length > n ? ` 等 ${list.length} 个` : '');

function tail(text, n) {
  const lines = text.replace(/\s+$/, '').split(/\r?\n/);
  // 断言里的长字符串一行能有几万字，截短只看开头
  const cut = (l) => (l.length > 300 ? l.slice(0, 300) + ` …（这一行共 ${l.length} 字）` : l);
  return (lines.length > n ? [`…（前面省略 ${lines.length - n} 行，加 --verbose 看全部）`] : []).concat(lines.slice(-n).map(cut));
}

// 测试组失败时只重现失败的那几个文件
function failedTests(check, res, index) {
  if (!check.tests || !res.failedLocs?.length) return [];
  return testsForLocations(res.failedLocs, index, check.files.length ? check.files : index.tests) || [];
}

function failedRepro(check, files) {
  const runner = TEST_RUNNERS.find((r) => r.id === check.runner);
  if (!runner || !files.length) return check.repro;
  return reproOf({ argv: runner.argv(files), cwd: runner.cwd });
}

export async function main(argv, { root, log = console.log } = {}) {
  const opts = parseArgs(argv);
  if (opts.help) { log(HELP); return 0; }
  if (opts.error) { log(opts.error + '\n\n' + HELP); return 2; }
  if (opts.since && !verifyCommit(root, opts.since)) { log(`找不到提交：${opts.since}`); return 2; }

  const files = opts.paths.length ? normalizeArgs(root, opts.paths) : gitChanges(root, { since: opts.since });
  const srcFiles = listSourceFiles(root);
  const exists = (p) => existsSync(path.join(root, p));
  const index = buildTestIndex({ files: srcFiles, readFile: (p) => readFileSync(path.join(root, p), 'utf8'), exists });
  const plan = makePlan({ files, full: opts.full, index, exists, demoDirOf });
  if (opts.only) plan.checks = plan.checks.filter((c) => opts.only.some((o) => c.id.startsWith(o)));

  const scope = opts.paths.length ? '命令行给的路径' : `工作区相对 HEAD 的改动${opts.since ? `，加 ${opts.since} 以来的提交` : ''}`;
  log(`检查范围：${scope}，${files.length} 个文件${opts.full ? '（--full）' : ''}`);
  if (!opts.paths.length && files.length > 30) log('  文件较多：工作区里可能有别的会话没提交的改动。只查自己改的，把路径写在命令后面。');
  if (plan.unmatched.length) log(`  ${plan.unmatched.length} 个文件没有对应的检查（文档、图片、数据等）：${short(plan.unmatched)}`);
  if (plan.noTests.length) log(`  ${plan.noTests.length} 个文件没找到相关单测：${short(plan.noTests)}`);
  if (!plan.checks.length) {
    log(files.length ? '\n没有要跑的检查。' : '\n没有改动可查。要查已提交的改动用 --since <提交>，或直接给路径。');
    printSkipped(plan.skipped, log);
    return 0;
  }

  log(`\n计划 ${plan.checks.length} 项：`);
  for (const c of plan.checks) log(`  · ${c.id.padEnd(16)} ${c.title}${c.files.length ? `（${c.files.length} 个${c.tests ? '测试' : ''}文件）` : ''}`);
  if (opts.dryRun) {
    for (const c of plan.checks) {
      log(`\n[${c.id}] ${c.repro.length > 400 ? c.repro.slice(0, 400) + ' …' : c.repro}`);
      if (c.why) for (const [t, w] of Object.entries(c.why)) log(`    ${t}  ← ${w}`);
    }
    printSkipped(plan.skipped, log);
    return 0;
  }

  const onSig = () => { killAll(); process.exit(130); };
  process.once('SIGINT', onSig);
  process.once('SIGTERM', onSig);
  const results = [];
  const t0 = Date.now();
  const total = plan.checks.length;
  const jobs = opts.verbose ? 1 : opts.jobs;
  const runOne = async (c) => {
    const n = plan.checks.indexOf(c) + 1;
    if (jobs > 1) log(`  开始 [${n}/${total}] ${c.title}`);
    else log(`\n[${n}/${total}] ${c.title}${c.files.length ? `（${c.files.length} 个文件）` : ''}`);
    const res = await runCheck(c, { root, verbose: opts.verbose });
    res.failedFiles = failedTests(c, res, index);
    results.push({ c, res });
    const extra = res.failedFiles.length ? `，${res.failedFiles.length} 个测试文件失败` : '';
    log(`${jobs > 1 ? `  ${res.ok ? '✓' : '✗'} [${n}/${total}] ${c.title} ` : `    ${res.ok ? '✓' : '✗'} `}${fmtMs(res.ms)}${res.note ? '  ' + res.note : ''}${extra}`);
    if (!res.ok && !opts.verbose) for (const l of tail(res.out, 40)) log('    │ ' + l);
  };
  try {
    // 普通检查最多 jobs 项同时跑（每项里的 node --test 自己还开 4 个进程）；带无头浏览器的单独排在最后一个一个跑
    const queue = plan.checks.filter((c) => !c.exclusive);
    await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, async () => {
      while (queue.length) await runOne(queue.shift());
    }));
    for (const c of plan.checks.filter((x) => x.exclusive)) await runOne(c);
  } finally {
    killAll();
    process.off('SIGINT', onSig);
    process.off('SIGTERM', onSig);
  }
  results.sort((a, b) => plan.checks.indexOf(a.c) - plan.checks.indexOf(b.c));

  const failed = results.filter((r) => !r.res.ok);
  log('\n—— 汇总 ——');
  const w = Math.max(...results.map((r) => width(r.c.title)));
  for (const { c, res } of results) log(` ${res.ok ? '✓' : '✗'} ${c.title}${' '.repeat(w + 2 - width(c.title))}${fmtMs(res.ms).padStart(9)}${res.note ? '  ' + res.note : ''}${res.failedFiles.length ? `，${res.failedFiles.length} 个测试文件失败` : ''}`);
  log(` 共 ${results.length} 项，失败 ${failed.length} 项，用时 ${fmtMs(Date.now() - t0)}`);
  printSkipped(plan.skipped, log);
  if (failed.length) {
    log('\n失败项与重现命令（在仓库根目录执行）：');
    for (const { c, res } of failed) {
      log(` ✗ ${c.title}${res.failedFiles.length ? `：${res.failedFiles.join('、')}` : ''}`);
      log(`   ${failedRepro(c, res.failedFiles)}`);
    }
  }
  return failed.length ? 1 : 0;
}

function printSkipped(skipped, log) {
  if (!skipped.length) return;
  log('\n这次没跑：');
  const seen = new Set();
  for (const s of skipped) {
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    const r = s.repro.length > 160 ? s.repro.slice(0, 160) + ' …' : s.repro;
    log(` · ${s.title}——${s.why}\n     ${r}`);
  }
}

export { RULES };
