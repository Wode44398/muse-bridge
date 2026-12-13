// 连接器 · git / gh（完全访问）：管仓库时大半是 git status / log / diff、gh issue list 这类只读命令，走 run_command 每条都要在
// bridge 里批。这里按「参数数组、不经 shell」直接起 git / gh：只读白名单里的免批，其余（commit、push、gh pr create……）照常批。
// 不经 shell 就没有 `;`、`&&`、重定向可钻；白名单还要挡住只读子命令里会写文件、跑外部命令、读仓库外文件的参数
// （--output、-O、--no-index、-c……），以及读凭据（gh auth、参数里点名的敏感文件）——这些一律退回「要批」，不直接拒。

import path from 'node:path';
import os from 'node:os';
import { promises as fsp } from 'node:fs';
import { execFile } from 'node:child_process';
import { text, fail } from '../common.mjs';
import { isSensitivePath, sensitiveName } from '../sensitive.mjs';

const TIMEOUT_SEC = 90;
const MAX_BUFFER = 8 * 1024 * 1024;
const SECRET_ENV = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'BRIDGE_TOKEN', 'BRIDGE_HOST_SECRET', 'BRIDGE_INSTANCE_SECRET'];

// ---- 只读白名单 ----
// git：子命令 → true（整条只读）或 (rest) => 是否只读（branch / tag 这类带名字就是新建）
const listOnly = (flags) => (rest) => rest.every((a) => a.startsWith('-') ? flags.some((f) => a === f || a.startsWith(f + '=')) : false);
const GIT_READ = {
  status: true, log: true, diff: true, show: true, blame: true, annotate: true, shortlog: true, describe: true,
  'rev-parse': true, 'rev-list': true, 'merge-base': true, 'name-rev': true, 'ls-files': true, 'ls-tree': true,
  'cat-file': true, grep: true, whatchanged: true, 'for-each-ref': true, 'show-ref': true, 'count-objects': true, 'range-diff': true,
  reflog: (rest) => !rest.length || rest[0] === 'show' || rest[0].startsWith('-'),
  stash: (rest) => rest[0] === 'list' || rest[0] === 'show',
  worktree: (rest) => rest[0] === 'list',
  remote: (rest) => !rest.length || (rest.length === 1 && rest[0] === '-v') || rest[0] === 'get-url',
  branch: (rest) => {
    // 只列：-a/-r/-v/--list/--contains……；带位置参数只在 --list / --contains 这类之后才算模式，保守起见一律要批
    const FLAGS = ['-a', '--all', '-r', '--remotes', '-v', '-vv', '--verbose', '--list', '-l', '--show-current', '--merged', '--no-merged', '--contains', '--no-contains', '--sort', '--format', '--points-at', '--color', '--no-color', '--column', '--no-column'];
    return listOnly(FLAGS)(rest);
  },
  tag: (rest) => {
    const FLAGS = ['-l', '--list', '-n', '--sort', '--format', '--contains', '--no-contains', '--merged', '--no-merged', '--points-at', '--column', '--no-column'];
    if (!rest.length) return true;
    if (!rest.some((a) => a === '-l' || a === '--list')) return listOnly(FLAGS)(rest);
    return rest.every((a) => !a.startsWith('-') || FLAGS.some((f) => a === f || a.startsWith(f + '=')));   // -l 之后的是匹配模式
  },
};
// 只读子命令里也不许的参数：写文件、跑外部程序、读仓库外的文件、改配置
const GIT_BAD_ARG = [/^--output(=|$)/, /^-O/, /^--open-files-in-pager/, /^--no-index$/, /^--ext-diff$/, /^--exec-path/, /^--upload-pack/, /^-c$/, /^--config-env/, /^--git-dir/, /^--work-tree/, /^--contents(=|$)/, /^--textconv$/, /^--filters$/];

// gh：「组 子命令」
const GH_READ = new Set([
  'issue list', 'issue view', 'issue status', 'pr list', 'pr view', 'pr diff', 'pr checks', 'pr status',
  'run list', 'run view', 'workflow list', 'workflow view', 'repo view', 'release list', 'release view',
  'label list', 'search issues', 'search prs', 'search repos', 'search commits', 'search code', 'cache list', 'ruleset list', 'ruleset view',
]);
// -w/--web 会在服务器上开浏览器（不许拉起图形程序）；-R 之外的写法都无害
const GH_BAD_ARG = [/^-w$/, /^--web$/];

function sensitiveArg(cwd, a) {
  const parts = String(a).split(/[:=]/).filter(Boolean);   // HEAD:path、--file=path
  return parts.some((p) => {
    if (sensitiveName(path.basename(p))) return true;
    try { return isSensitivePath(path.resolve(cwd, p)); } catch { return false; }
  });
}

/** 这一条是否只读（免批）。返回 null = 只读；否则回一句为什么要批。 */
export function repoReadOnly(tool, args, cwd = os.homedir()) {
  const argv = (Array.isArray(args) ? args : []).map(String);
  if (!argv.length) return '没有参数';
  if (argv.some((a) => sensitiveArg(cwd, a))) return '参数里点名了敏感文件';
  if (tool === 'git') {
    const [sub, ...rest] = argv;
    if (sub.startsWith('-')) return '子命令前的全局参数';
    const rule = GIT_READ[sub];
    if (!rule) return `git ${sub} 不在只读名单里`;
    if (rest.some((a) => GIT_BAD_ARG.some((re) => re.test(a)))) return '带了会写文件 / 跑外部程序 / 读仓库外文件的参数';
    if (rule !== true && !rule(rest)) return `这种写法的 git ${sub} 会改东西`;
    return null;
  }
  if (tool === 'gh') {
    const key = argv.slice(0, 2).join(' ');
    if (!GH_READ.has(key)) return `gh ${key} 不在只读名单里`;
    if (argv.some((a) => GH_BAD_ARG.some((re) => re.test(a)))) return '--web 会在服务器上开浏览器';
    return null;
  }
  return '未知工具';
}

function cleanEnv() {
  const env = { ...process.env };
  for (const k of SECRET_ENV) delete env[k];
  Object.assign(env, { GIT_PAGER: 'cat', PAGER: 'cat', GH_PAGER: 'cat', GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', NO_COLOR: '1', GH_NO_UPDATE_NOTIFIER: '1', GIT_OPTIONAL_LOCKS: '0' });
  return env;
}

async function resolveCwd(conn, a) {
  const base = conn.ctx.cwd || os.homedir();
  const cwd = a.cwd ? path.resolve(base, String(a.cwd)) : base;
  try { if (!(await fsp.stat(cwd)).isDirectory()) return { err: 'cwd 不是文件夹：' + cwd }; } catch { return { err: '没有这个文件夹：' + cwd }; }
  return { cwd };
}

function runRepo(tool, conn, a, extra) {
  return new Promise((resolve) => {
    resolveCwd(conn, a).then(({ cwd, err }) => {
      if (err) { resolve(fail(err)); return; }
      const argv = (Array.isArray(a.args) ? a.args : []).map(String);
      if (!argv.length) { resolve(fail('缺少 args（参数数组，如 ["status","--short"]）')); return; }
      const full = tool === 'git' ? ['-c', 'color.ui=never', '-c', 'core.quotepath=off', ...argv] : argv;
      const child = execFile(tool, full, { cwd, env: cleanEnv(), windowsHide: true, timeout: TIMEOUT_SEC * 1000, maxBuffer: MAX_BUFFER, encoding: 'utf8' }, (e, stdout, stderr) => {
        const out = `${stdout || ''}${stderr ? (stdout ? '\n' : '') + stderr : ''}`.trimEnd() || '（没有输出）';
        if (e && e.code === 'ENOENT') { resolve(fail(`这台服务器上找不到 ${tool}`)); return; }
        if (e && e.killed) { resolve(fail(`${TIMEOUT_SEC} 秒没跑完，已停掉。长活用 run_command 的 background\n${out}`)); return; }
        const code = e ? (typeof e.code === 'number' ? e.code : 1) : 0;
        const r = text(`退出码 ${code} · ${cwd}\n${out}`);
        if (code !== 0) r.isError = true;
        resolve(r);
      });
      extra?.signal?.addEventListener?.('abort', () => { try { child.kill(); } catch {} }, { once: true });
    });
  });
}

const schema = (eg) => ({
  type: 'object',
  properties: {
    args: { type: 'array', items: { type: 'string' }, minItems: 1, description: `参数数组（不含程序名、不经 shell），如 ${eg}` },
    cwd: { type: 'string', description: '在哪个文件夹跑（绝对路径或相对工作空间根）；仓库不在工作空间根时必填' },
  },
  required: ['args'], additionalProperties: false,
});

export function repoTools() {
  const risk = (tool) => (conn, a) => {
    const base = conn.ctx.cwd || os.homedir();
    const why = repoReadOnly(tool, a.args, a.cwd ? path.resolve(base, String(a.cwd)) : base);
    if (!why) return null;
    return { title: `在服务器上跑 ${tool}（${why}）`, summary: `${tool} ${(Array.isArray(a.args) ? a.args : []).join(' ')}`.slice(0, 500), detail: a.cwd || base, key: tool + '_write' };
  };
  return [
    {
      name: 'git', group: 'shell', scope: 'full', title: 'git',
      description: `在服务器上直接跑 git（参数数组、不经 shell，最多 ${TIMEOUT_SEC} 秒）。只读的免批：status / log / diff / show / blame / grep / ls-files / rev-parse / describe / shortlog / cat-file / for-each-ref、`
        + 'branch / tag 只列、stash list|show、worktree list、remote -v|get-url、reflog。其余（commit、push、checkout、fetch……）和带 --output、--no-index、-O、-c 这类参数的，照常要用户在 bridge 里批。'
        + '看仓库现状优先用它而不是 run_command。',
      inputSchema: schema('["log","--oneline","-20"]'),
      annotations: { readOnlyHint: false, openWorldHint: true },
      risk: risk('git'),
      run: (conn, a, extra) => runRepo('git', conn, a, extra),
    },
    {
      name: 'gh', group: 'shell', scope: 'full', title: 'GitHub CLI',
      description: `在服务器上直接跑 gh（GitHub CLI，用服务器上已登录的账号；参数数组、不经 shell，最多 ${TIMEOUT_SEC} 秒）。只读的免批：issue list|view|status、pr list|view|diff|checks|status、`
        + 'run list|view、workflow list|view、repo view、release list|view、label list、search issues|prs|repos|commits|code。其余（建 / 评论 / 关 issue、建 PR、gh api、gh auth……）照常要批；--web 也要批（会在服务器上开浏览器）。'
        + '仓库不在 cwd 时加 ["-R","owner/repo"]。',
      inputSchema: schema('["issue","list","--state","open","--limit","20"]'),
      annotations: { readOnlyHint: false, openWorldHint: true },
      risk: risk('gh'),
      run: (conn, a, extra) => runRepo('gh', conn, a, extra),
    },
  ];
}
