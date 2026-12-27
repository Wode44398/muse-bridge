// 按改动挑检查：文件列表 + 检查表 → 这次要跑的检查、没跑的检查、各自的原因。纯函数（文件系统经参数传入），方便测。

import { matchAny } from './glob.mjs';
import { RULES, TEST_RUNNERS } from './rules.mjs';
import { relatedTests, runnerOf } from './tests-index.mjs';

const isExternal = (f) => /^([A-Za-z]:)?\//.test(f);

export function quoteArg(a) {
  return /^[\w@%+=:,./\\-]+$/.test(a) ? a : `'${String(a).replace(/'/g, `'\\''`)}'`;
}

export function reproOf(cmd) {
  if (cmd.repro) return cmd.repro;
  const env = Object.entries(cmd.env || {}).filter(([, v]) => !String(v).includes('{tmp}')).map(([k, v]) => `${k}=${quoteArg(v)} `).join('');
  const line = env + cmd.argv.map((a) => (a === '{tmp}' ? '"$(mktemp -d)"' : quoteArg(a))).join(' ');
  return cmd.cwd ? `cd ${quoteArg(cmd.cwd)} && ${line}` : line;
}

function hitsOf(rule, repoFiles, external, demoDirOf) {
  if (rule.always) return [];
  if (rule.externalDemo) return external.filter((f) => demoDirOf(f));
  return repoFiles.filter((f) => matchAny(f, rule.include) && !matchAny(f, rule.exclude));
}

// files：仓库相对路径（仓库外的为绝对路径）；index：buildTestIndex 的结果；exists(path)：仓库文件在不在；
// demoDirOf(absPath)：样稿目录或 null。返回 { checks, skipped, noTests, unmatched }。
export function makePlan({ files, full = false, index, exists, demoDirOf = () => null }) {
  const repoFiles = files.filter((f) => !isExternal(f));
  const external = files.filter(isExternal);
  const ctx = {
    full,
    demoDirOf,
    testsOf: (runner) => index.tests.filter((t) => runnerOf(t) === runner && exists(t)),
  };
  const checks = [];
  const skipped = [];
  const noTests = [];
  const matched = new Set();
  const superseded = new Set(full ? RULES.filter((r) => r.always && r.supersedes).map((r) => r.supersedes) : []);

  const mk = (rule, cmd, shown, extra = {}) => ({
    id: rule.id, title: rule.title, tier: rule.tier, files: shown,
    argv: cmd.argv, cwd: cmd.cwd || '', env: cmd.env || {}, repro: reproOf(cmd),
    judge: rule.judge || null, tests: !!rule.tests, runner: rule.supersedes || null, exclusive: !!rule.exclusive, timeoutMs: (rule.timeoutMin || (rule.tier === 'quick' ? 5 : 30)) * 60_000,
    ...extra,
  });

  for (const rule of RULES) {
    let hits = hitsOf(rule, repoFiles, external, demoDirOf);
    hits.forEach((f) => matched.add(f));
    // 已删除的文件不能交给逐文件的检查，但仍能触发「跑一次」的检查
    if (rule.kind === 'files' && !rule.externalDemo) hits = hits.filter(exists);
    const triggered = rule.always ? full : hits.length > 0 || (full && rule.full);
    if (!triggered) {
      if (rule.always) skipped.push({ id: rule.id, title: rule.title, why: '全量项，只在 --full 跑', repro: reproOf([rule.command([], ctx)].flat()[0]) });
      continue;
    }

    if (rule.kind === 'tests') {
      const groups = new Map(TEST_RUNNERS.map((r) => [r.id, new Map()]));
      for (const f of hits) {
        const rel = relatedTests(f, index, exists);
        if (!rel.length) { noTests.push(f); continue; }
        for (const { test, why } of rel) {
          const g = groups.get(runnerOf(test));
          if (g && !g.has(test)) g.set(test, `${why}：${f}`);
        }
      }
      for (const runner of TEST_RUNNERS) {
        const g = groups.get(runner.id);
        if (!g.size || superseded.has(runner.id)) continue;
        const list = [...g.keys()].sort();
        const cmd = { argv: runner.argv(list), cwd: runner.cwd };
        checks.push(mk({ ...rule, id: `unit:${runner.id}`, title: runner.title, tests: true }, cmd, list, { why: Object.fromEntries(g), runner: runner.id }));
      }
      continue;
    }

    const cmds = [rule.command(hits, ctx)].flat();
    if (rule.tier === 'slow' && !full) {
      for (const cmd of cmds) skipped.push({ id: rule.id, title: rule.title, why: '慢，只在 --full 跑', repro: reproOf(cmd), files: hits });
      continue;
    }
    cmds.forEach((cmd, i) => checks.push(mk(rule, cmd, rule.externalDemo ? [cmd.argv[2]] : hits, cmds.length > 1 ? { id: `${rule.id}#${i + 1}` } : {})));
  }

  // 带无头浏览器的检测放最后，main 里单独一个一个跑：这台是主力机，浏览器同时最多开一个
  checks.sort((a, b) => Number(a.exclusive) - Number(b.exclusive));
  const unmatched = files.filter((f) => !matched.has(f));
  return { checks, skipped, noTests, unmatched };
}
