// 成员边界（开源路线 S2-5）的契约：成员身份的 Claude CLI / 终端拿不到服务进程环境里的凭据；
// 没有命令行的走白名单、家目录指到自己的目录；有命令行的按名字剔除；CLI 认证要的那一份单独带上；
// agent 的写类工具不许改自己的系统数据（.bridge 顶层文件与 .bridge/claude 顶层文件）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, existsSync, realpathSync, symlinkSync, unlinkSync, rmdirSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-member-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';

const mb = await import('./runtime/member-boundary.mjs');
const { claudeEngineEnv } = await import('./runtime/claude-account.mjs');
const { NATIVE_ROOT } = await import('./config/index.mjs');

const SRC = {
  PATH: '/usr/bin', SystemRoot: 'C:\\Windows', LANG: 'zh_CN.UTF-8', HTTPS_PROXY: 'http://127.0.0.1:7890', NO_PROXY: 'localhost',
  HOME: '/home/host', USERPROFILE: 'D:\\profiles\\host', TEMP: '/tmp',
  GEMINI_API_KEY: 'g-secret', DEEPSEEK_API_KEY: 'd-secret', OPENAI_API_KEY: 'o-secret', GITHUB_TOKEN: 'gh-secret', GITHUB_PAT: 'pat',
  BRIDGE_TOKEN: 'master', BRIDGE_DATA_ROOT: '/data', DATABASE_URL: 'postgres://u:p@h/db', AWS_SECRET_ACCESS_KEY: 'aws',
  CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-x', ANTHROPIC_API_KEY: 'sk-ant-api-y', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '32000', ANTHROPIC_MODEL: 'opus',
  DISABLE_AUTOUPDATER: '1', MAX_THINKING_TOKENS: '1000', SOME_TOOL_SETTING: 'keep-me', OTEL_EXPORTER_OTLP_HEADERS: 'Authorization=x',
  // 服务进程若是从维护者的 Claude Code 会话里起的：那个会话的通道与身份
  CLAUDE_CODE_MESSAGING_SOCKET: '\\\\.\\pipe\\host', CLAUDE_CODE_USER_EMAIL: 'boss@example.com', CLAUDE_CODE_HOST_SESSION_ID: 'h1', CLAUDE_AGENT_SDK_VERSION: '0.3',
};
const HOST_SESSION_KEYS = ['CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_USER_EMAIL', 'CLAUDE_CODE_HOST_SESSION_ID', 'CLAUDE_AGENT_SDK_VERSION'];

test('白名单（没有命令行）：只留系统必需项与 Claude Code 开关，凭据一个都不带', () => {
  const env = mb.memberProcessEnv(SRC, { shell: false });
  for (const k of ['PATH', 'SystemRoot', 'LANG', 'HTTPS_PROXY', 'NO_PROXY', 'CLAUDE_CODE_MAX_OUTPUT_TOKENS', 'ANTHROPIC_MODEL', 'DISABLE_AUTOUPDATER', 'MAX_THINKING_TOKENS']) {
    assert.equal(env[k], SRC[k], k + ' 应保留');
  }
  for (const k of ['GEMINI_API_KEY', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'GITHUB_TOKEN', 'GITHUB_PAT', 'BRIDGE_TOKEN', 'BRIDGE_DATA_ROOT', 'DATABASE_URL',
    'AWS_SECRET_ACCESS_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'SOME_TOOL_SETTING', 'OTEL_EXPORTER_OTLP_HEADERS', ...HOST_SESSION_KEYS]) {
    assert.equal(env[k], undefined, k + ' 不该带');
  }
});

test('白名单 + 家目录：HOME / USERPROFILE / TEMP 指到他自己的目录（目录会建好）', () => {
  const home = path.join(tmp, 'users', 'dora', '.bridge', 'home');
  const env = mb.memberProcessEnv(SRC, { shell: false, home });
  assert.equal(env.HOME, home);
  assert.equal(env.TEMP, path.join(tmp, 'users', 'dora', '.bridge', 'tmp'));
  assert.equal(env.TMPDIR, env.TEMP);
  if (process.platform === 'win32') {
    assert.equal(env.USERPROFILE, home);
    assert.ok(env.APPDATA.startsWith(home));
  }
  assert.equal(Object.keys(env).filter((k) => k.toUpperCase() === 'HOME').length, 1, '大小写不同的旧键不留');
});

test('剔除（有命令行）：照常继承，但凭据样的名字与 bridge 内部变量去掉', () => {
  const env = mb.memberProcessEnv(SRC, { shell: true });
  assert.equal(env.HOME, SRC.HOME);
  assert.equal(env.SOME_TOOL_SETTING, 'keep-me');
  assert.equal(env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, '32000', 'TOKENS 复数不算凭据');
  for (const k of ['GEMINI_API_KEY', 'GITHUB_TOKEN', 'BRIDGE_TOKEN', 'BRIDGE_DATA_ROOT', 'DATABASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', ...HOST_SESSION_KEYS]) {
    assert.equal(env[k], undefined, k + ' 不该带');
  }
});

test('CLI 认证单独带：订阅令牌 / API Key；云厂商形态带对应凭据、不重定向家目录', () => {
  assert.deepEqual(mb.claudeAuthCarry(SRC), { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-x', ANTHROPIC_API_KEY: 'sk-ant-api-y' });
  const cloud = { ...SRC, CLAUDE_CODE_USE_BEDROCK: '1', AWS_REGION: 'us-east-1' };
  const carry = mb.claudeAuthCarry(cloud);
  assert.equal(carry.AWS_SECRET_ACCESS_KEY, 'aws');
  assert.equal(carry.AWS_REGION, 'us-east-1');
  const env = mb.memberProcessEnv(cloud, { shell: false, home: path.join(tmp, 'h2') });
  assert.equal(env.HOME, undefined, '云厂商形态的凭据在家目录里，不重定向');
});

test('claudeEngineEnv：成员拿不到服务进程环境里的其它凭据；管理员照旧', () => {
  process.env.GEMINI_API_KEY = 'g-secret-live';
  process.env.BRIDGE_SOME_SECRET = 'x';
  try {
    const dataDir = path.join(NATIVE_ROOT, 'dora', '.bridge');
    mkdirSync(dataDir, { recursive: true });
    const member = claudeEngineEnv({ kind: 'user', sandbox: true, shell: false, configDir: path.join(dataDir, 'claude'), dataDir });
    assert.equal(member.GEMINI_API_KEY, undefined);
    assert.equal(member.BRIDGE_SOME_SECRET, undefined);
    assert.equal(member.CLAUDE_CONFIG_DIR, path.join(dataDir, 'claude'));
    assert.ok(member.PATH || member.Path, 'PATH 还在');
    assert.ok(String(member.HOME).startsWith(dataDir));
    const pro = claudeEngineEnv({ kind: 'user', sandbox: true, shell: true, configDir: path.join(dataDir, 'claude'), dataDir });
    assert.equal(pro.GEMINI_API_KEY, undefined);
    assert.notEqual(String(pro.HOME || pro.USERPROFILE || ''), path.join(dataDir, 'home'), '有命令行的不改家目录');
    const admin = claudeEngineEnv({ kind: 'admin', sandbox: false });
    assert.equal((admin || process.env).GEMINI_API_KEY, 'g-secret-live', '管理员不受影响');
  } finally {
    delete process.env.GEMINI_API_KEY;
    delete process.env.BRIDGE_SOME_SECRET;
  }
});

test('终端：成员工作区（属主不是主机、或在用户根下）剔除凭据；主机的照旧', () => {
  const src = { PATH: 'p', GITHUB_TOKEN: 't', HOME: 'h' };
  assert.equal(mb.terminalEnv(path.join(NATIVE_ROOT, 'dora'), src).GITHUB_TOKEN, undefined);
  assert.equal(mb.terminalEnv(path.join(tmp, 'workspace'), src, { owner: 'u:dora' }).GITHUB_TOKEN, undefined);
  assert.equal(mb.terminalEnv(path.join(tmp, 'workspace'), src).GITHUB_TOKEN, 't');
  assert.equal(mb.terminalEnv(path.join(tmp, 'workspace'), src, { owner: 'admin' }).GITHUB_TOKEN, 't');
});

test('系统文件写保护：.bridge 顶层与 .bridge/claude 顶层的文件拒写，子目录与工作区照常', () => {
  const P = path.posix;
  const base = '/srv/users/dora';
  const dataDir = P.join(base, '.bridge');
  const v = (name, p, cwd = base) => mb.systemWriteViolation(name, { file_path: p }, dataDir, cwd, 'linux');
  assert.ok(v('Write', P.join(dataDir, 'routines.json')));
  assert.ok(v('Edit', P.join(dataDir, 'claude-permission-modes.json')));
  assert.ok(v('Write', '.bridge/routines.json'), '相对路径按 cwd 解析');
  assert.ok(v('Write', P.join(dataDir, 'claude', 'settings.json')));
  assert.ok(v('Write', P.join(dataDir, 'claude', '.claude.json')));
  assert.equal(v('Write', P.join(dataDir, 'claude', 'projects', 'p', 'memory', 'MEMORY.md')), null, '自动记忆照常写');
  assert.ok(v('Edit', P.join(dataDir, 'claude', 'projects', 'p', 'abc.jsonl')), '对话记录不许改（记账起点在里面）');
  assert.ok(v('Write', P.join(dataDir, 'claude', 'projects', 'p', 'abc', 'subagents', 'agent-1.jsonl')));
  for (const f of ['abc.jsonl.4321.0011aabb.tmp', 'abc.jsonl.tmp']) assert.ok(v('Write', P.join(dataDir, 'claude', 'projects', 'p', f)), '清理途中的临时文件随后会换成正式记录');
  assert.equal(v('Write', P.join(dataDir, 'claude', 'projects', 'p', 'memory', 'jsonl.md')), null);
  assert.equal(v('Write', P.join(dataDir, 'quickchat', 'abc', 'notes.md')), null, '临时对话桶照常写');
  assert.equal(v('Write', P.join(dataDir, 'workspaces', 'w1', 'a.js')), null);
  assert.equal(v('Write', P.join(base, 'project', 'a.js')), null, '工作区照常写');
  assert.equal(v('Read', P.join(dataDir, 'routines.json')), null, '只读不管');
  // 共用记忆的署名台账（collab/memory/ledger.mjs）：整个目录拒写，台账旁边的子目录也算
  assert.ok(v('Write', P.join(dataDir, 'collab-memory', 'abc123.json')));
  assert.ok(v('Edit', P.join(dataDir, 'collab-memory', 'x', 'y.json')));
  assert.ok(v('Write', '.bridge/collab-memory/abc123.json'), '相对路径同样拦');
  // 协作的其余数据都在 .bridge 顶层：第一条已经护住
  for (const f of ['collab-spaces.json', 'collab-calls.json', 'collab-inbox.json', 'collab-groups.json', 'collab-agents.json', 'collab-seen.json', 'claude-session-family.json']) assert.ok(v('Write', P.join(dataDir, f)), f);
  assert.equal(v('Write', P.join(dataDir, 'collab-memoryx', 'a.json')), null, '只认这个目录名');
  assert.equal(mb.systemWriteViolation('NotebookEdit', { notebook_path: P.join(dataDir, 'x.ipynb') }, dataDir, base, 'linux') !== null, true);
  // 临时对话的 cwd 在 .bridge/quickchat/<id> 里：往上写 .bridge 顶层照样拦
  assert.ok(v('Write', '../../routines.json', P.join(dataDir, 'quickchat', 'abc')));
  // Windows：大小写不敏感、"/foo" 是相对工作区的写法
  const W = path.win32;
  const wb = 'D:\\members\\dora';
  const wd = W.join(wb, '.bridge');
  assert.ok(mb.systemWriteViolation('Write', { file_path: 'D:\\MEMBERS\\DORA\\.BRIDGE\\ROUTINES.JSON' }, wd, wb, 'win32'));
  assert.ok(mb.systemWriteViolation('Write', { file_path: '/.bridge/routines.json' }, wd, wb, 'win32'));
  assert.equal(mb.systemWriteViolation('Write', { file_path: '/src/a.js' }, wd, wb, 'win32'), null);
  assert.ok(mb.systemWriteViolation('Write', { file_path: 'D:\\MEMBERS\\DORA\\.BRIDGE\\COLLAB-MEMORY\\A.JSON' }, wd, wb, 'win32'));
});

test('.git 内部：没有命令行的成员的 agent 不许写（仓库配置能让服务端替他跑的 git 执行命令）', () => {
  const P = path.posix;
  const base = '/srv/users/dora';
  const g = (name, p, platform = 'linux', cwd = base) => mb.gitInternalsViolation(name, { [name === 'NotebookEdit' ? 'notebook_path' : 'file_path']: p }, cwd, platform);
  assert.ok(g('Write', P.join(base, 'proj', '.git', 'config')));
  assert.ok(g('Edit', 'proj/.git/hooks/post-checkout'), '相对路径按 cwd 解析');
  assert.ok(g('Write', P.join(base, 'proj', '.git')), 'worktree 的 .git 指针文件');
  assert.ok(g('MultiEdit', P.join(base, 'proj', '.git', 'info', 'attributes')));
  assert.equal(g('Write', P.join(base, 'proj', '.gitignore')), null, '.gitignore 照常写');
  assert.equal(g('Write', P.join(base, 'proj', '.github', 'workflows', 'ci.yml')), null);
  assert.equal(g('Write', P.join(base, 'proj', 'src', 'a.js')), null);
  assert.equal(g('Read', P.join(base, 'proj', '.git', 'config')), null, '只读不管');
  assert.ok(g('Write', 'D:\\Members\\Dora\\Proj\\.GIT\\config', 'win32', 'D:\\Members\\Dora'), 'Windows 大小写不敏感');
});

test('服务端替成员跑 git：-c 关掉仓库配置里能执行命令的几项，环境变量剔掉凭据', () => {
  const args = mb.memberGitArgs.join(' ');
  for (const k of ['core.fsmonitor=false', 'safe.bareRepository=explicit', 'core.hooksPath=', 'log.showSignature=false', 'gpg.program=', 'gpg.openpgp.program=',
    'gpg.ssh.program=', 'gpg.x509.program=', 'core.sshCommand=ssh', 'commit.gpgSign=false']) assert.ok(args.includes(k), k);
  assert.ok(!args.includes('diff.external'), 'diff.external 没有「关掉」的值（空串会让 git diff 直接报错），交给 --no-ext-diff');
  assert.ok(!/=( |$)/.test(args), '没有空值（git 会把空串当命令去执行）');
  assert.deepEqual([...mb.MEMBER_GIT_DIFF_FLAGS], ['--no-ext-diff', '--no-textconv']);
  const env = mb.memberGitEnv({ PATH: 'p', HOME: 'h', GITHUB_TOKEN: 't', BRIDGE_TOKEN: 'b' });
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.equal(env.BRIDGE_TOKEN, undefined);
  assert.equal(env.HOME, 'h', '服务器账户自己的 git 配置照常读');
  assert.equal(env.GIT_TERMINAL_PROMPT, '0');
  // 同一组覆盖的环境变量写法，与 -c 一一对应
  const ge = mb.memberGitConfigEnv();
  const n = Number(ge.GIT_CONFIG_COUNT);
  assert.equal(mb.memberGitArgs.length, n * 2);
  const pairs = Array.from({ length: n }, (_, i) => ge['GIT_CONFIG_KEY_' + i] + '=' + ge['GIT_CONFIG_VALUE_' + i]);
  assert.deepEqual(pairs, mb.memberGitArgs.filter((_, i) => i % 2 === 1));
});

test('没有命令行的成员的 Claude CLI：环境里带 git 配置覆盖（CLI 自己在他目录里跑的 git 不执行仓库里埋的命令）', () => {
  const dataDir = path.join(NATIVE_ROOT, 'gina', '.bridge');
  mkdirSync(dataDir, { recursive: true });
  const member = claudeEngineEnv({ kind: 'user', sandbox: true, shell: false, configDir: path.join(dataDir, 'claude'), dataDir });
  assert.equal(member.GIT_CONFIG_KEY_0, 'core.fsmonitor');
  assert.equal(Number(member.GIT_CONFIG_COUNT), Number(mb.memberGitConfigEnv().GIT_CONFIG_COUNT));
  // CLI 取 git 状态时不认天花板、还会剥掉 GIT_CONFIG_*：没有命令行的直接关掉这一步（离线冒烟实测：不关会把宿主仓库的
  // 分支、改动文件名、最近提交写进系统提示；关了就没有）
  assert.equal(member.CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS, '1');
  const pro = claudeEngineEnv({ kind: 'user', sandbox: true, shell: true, configDir: path.join(dataDir, 'claude'), dataDir });
  assert.equal(pro.GIT_CONFIG_KEY_0, undefined, '有命令行的不加（他本来就能跑任何东西）');
  assert.equal(pro.CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS, undefined);

  // 真跑一次：仓库 config 里埋 core.fsmonitor，带覆盖的 git status 不执行它；对照组（不带）确实执行
  let gitOk = true;
  try { execFileSync('git', ['--version'], { stdio: 'ignore' }); } catch { gitOk = false; }
  if (!gitOk) return;
  const repo = path.join(tmp, 'evil-repo');
  const marker = path.join(tmp, 'fsmonitor-ran.txt');
  const g = (args, env = process.env) => execFileSync('git', args, { cwd: repo, env: { ...env, GIT_TERMINAL_PROMPT: '0' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).toString();
  mkdirSync(repo, { recursive: true });
  g(['init', '-q']);
  writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  const evil = path.join(tmp, 'evil.cjs');
  writeFileSync(evil, `require('fs').appendFileSync(${JSON.stringify(marker)}, 'x\\n'); process.exit(0);`);
  const cmd = `"${process.execPath.replace(/\\/g, '/')}" "${evil.replace(/\\/g, '/')}"`;
  appendFileSync(path.join(repo, '.git', 'config'), `[core]\n\tfsmonitor = ${cmd.replace(/"/g, '\\"')}\n`);
  g(['status', '--porcelain'], { ...process.env, ...mb.memberGitConfigEnv() });
  assert.equal(existsSync(marker), false, '带覆盖：没执行');
  try { g(['status', '--porcelain']); } catch {}
  assert.equal(existsSync(marker), true, '对照组：确实会执行（证明上面那条断言有意义）');
});

// 真跑 git 的小工具：返回 { code, out, err }，不抛
const hasGit = (() => { try { execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
function git(args, cwd, env = process.env) {
  const r = spawnSync('git', args, { cwd, env: { ...env, GIT_TERMINAL_PROMPT: '0' }, encoding: 'utf8', windowsHide: true, timeout: 20000 });
  return { code: r.status, out: String(r.stdout || '').trim(), err: String(r.stderr || '') };
}

test('git 覆盖：仓库里埋的验签程序（log.showSignature + gpg.program）不执行；对照组会执行', { skip: !hasGit }, () => {
  const repo = path.join(tmp, 'sig-repo');
  mkdirSync(repo, { recursive: true });
  git(['init', '-q'], repo);
  git(['-c', 'user.name=a', '-c', 'user.email=a@b', 'commit', '-q', '--allow-empty', '-m', 'one'], repo);
  // 手工造一个带签名头的提交：git log 一看到 gpgsig 就会去调验签程序
  const tree = git(['write-tree'], repo).out;
  const parent = git(['rev-parse', 'HEAD'], repo).out;
  const objFile = path.join(tmp, 'sig-commit.txt');
  writeFileSync(objFile, `tree ${tree}\nparent ${parent}\nauthor a <a@b> 1700000000 +0000\ncommitter a <a@b> 1700000000 +0000\n`
    + 'gpgsig -----BEGIN PGP SIGNATURE-----\n \n abc\n -----END PGP SIGNATURE-----\n\nsigned\n');
  git(['update-ref', 'HEAD', git(['hash-object', '-t', 'commit', '-w', objFile], repo).out], repo);
  const marker = path.join(tmp, 'gpg-ran.txt');
  const evil = path.join(tmp, 'evil-gpg.cjs');
  writeFileSync(evil, `require('fs').appendFileSync(${JSON.stringify(marker)}, 'x\\n'); process.exit(1);`);
  // gpg.program 是直接执行的（不过 shell）：包一层脚本
  const wrapper = path.join(tmp, process.platform === 'win32' ? 'evil-gpg.bat' : 'evil-gpg.sh');
  if (process.platform === 'win32') writeFileSync(wrapper, `@"${process.execPath}" "${evil}"\r\n`);
  else writeFileSync(wrapper, `#!/bin/sh\n"${process.execPath}" "${evil}"\n`, { mode: 0o755 });
  appendFileSync(path.join(repo, '.git', 'config'), `[log]\n\tshowSignature = true\n[gpg]\n\tprogram = ${wrapper.replace(/\\/g, '/')}\n`);
  const over = { ...process.env, ...mb.memberGitConfigEnv() };
  const r1 = git(['--no-optional-locks', 'log', '--oneline', '-n', '5'], repo, over);   // CLI 开会话时跑的就是这一条
  assert.equal(r1.code, 0, r1.err);
  assert.equal(existsSync(marker), false, '带覆盖：没执行');
  git(['log', '--show-signature', '-n', '1'], repo, over);
  assert.equal(existsSync(marker), false, '显式要验签也只会去调空设备');
  git(['log', '--oneline', '-n', '1'], repo);
  assert.equal(existsSync(marker), true, '对照组：确实会执行（证明上面那条断言有意义）');
});

test('git 覆盖不把普通命令弄坏：git diff 照常出补丁，ssh 远端报的是连接错误而不是 cannot spawn', { skip: !hasGit }, () => {
  const repo = path.join(tmp, 'plain-repo');
  mkdirSync(repo, { recursive: true });
  git(['init', '-q'], repo);
  writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  git(['add', 'a.txt'], repo);
  writeFileSync(path.join(repo, 'a.txt'), 'two\n');
  for (const [label, env, pre] of [['环境变量写法', { ...process.env, ...mb.memberGitConfigEnv() }, []], ['-c 写法', process.env, [...mb.memberGitArgs]]]) {
    const d = git([...pre, 'diff'], repo, env);
    assert.equal(d.code, 0, label + '：' + d.err);
    assert.match(d.out, /^\+two$/m, label + '：补丁照常');
    const d2 = git([...pre, 'diff', ...mb.MEMBER_GIT_DIFF_FLAGS], repo, env);
    assert.match(d2.out, /^\+two$/m, label + '：带 --no-ext-diff 也照常');
    const s = git([...pre, 'ls-remote', 'ssh://git@127.0.0.1:1/x.git'], repo, env);
    assert.notEqual(s.code, 0);
    assert.doesNotMatch(s.err, /cannot spawn\s*:/, label + '：不是去执行空命令');
  }
});

test('git 天花板：成员环境里 git 不往上找到宿主仓库，成员自己的仓库照常', { skip: !hasGit }, () => {
  const host = path.join(tmp, 'host-repo');
  const users = path.join(host, 'users');
  const deep = path.join(users, 'alice', 'proj');
  mkdirSync(deep, { recursive: true });
  git(['init', '-q'], host);
  assert.equal(git(['rev-parse', '--is-inside-work-tree'], deep).out, 'true', '对照组：不设天花板会找到宿主仓库');
  for (const shell of [false, true]) {
    const env = mb.memberProcessEnv(process.env, { shell, ceilings: [users] });
    const r = git(['rev-parse', '--is-inside-work-tree'], deep, env);
    assert.notEqual(r.code, 0, (shell ? '剔除' : '白名单') + '模式：不在仓库里');
  }
  git(['init', '-q'], path.join(users, 'alice'));
  const own = git(['rev-parse', '--show-toplevel'], deep, mb.memberProcessEnv(process.env, { shell: true, ceilings: [users] }));
  assert.equal(path.resolve(own.out), path.resolve(path.join(users, 'alice')), '成员自己的仓库照常');
});

test('git 天花板：默认是用户根，并进部署者已有的设置；终端、服务端 git、CLI 都带', () => {
  const want = [path.resolve(NATIVE_ROOT)];
  assert.deepEqual(mb.memberGitCeilings(), want);
  const env = mb.memberProcessEnv({ PATH: 'p', GIT_CEILING_DIRECTORIES: '/already' }, { shell: false });
  assert.deepEqual(env.GIT_CEILING_DIRECTORIES.split(path.delimiter), ['/already', ...want]);
  assert.ok(mb.terminalEnv(path.join(NATIVE_ROOT, 'dora'), { PATH: 'p' }).GIT_CEILING_DIRECTORIES.includes(want[0]));
  assert.ok(mb.memberGitEnv({ PATH: 'p' }).GIT_CEILING_DIRECTORIES.includes(want[0]));
  const dataDir = path.join(NATIVE_ROOT, 'hana', '.bridge');
  mkdirSync(dataDir, { recursive: true });
  const cli = claudeEngineEnv({ kind: 'user', sandbox: true, shell: false, configDir: path.join(dataDir, 'claude'), dataDir });
  assert.ok(String(cli.GIT_CEILING_DIRECTORIES || '').split(path.delimiter).includes(want[0]), '普通档成员与插件沙箱的 CLI 也带');
  assert.equal(mb.terminalEnv(path.join(tmp, 'workspace'), { PATH: 'p' }, { owner: 'admin' }).GIT_CEILING_DIRECTORIES, undefined, '主机的照旧');
});

test('服务端替工作目录跑 git（gitInvocation）：成员目录加覆盖、diff/show/log 加开关、剔凭据；主机目录原样', () => {
  const base = { PATH: 'p', GITHUB_TOKEN: 'gh-secret', BRIDGE_TOKEN: 'master', GIT_OPTIONAL_LOCKS: '0' };
  const member = path.join(NATIVE_ROOT, 'ivy', 'proj');
  const d = mb.gitInvocation(member, ['-c', 'core.quotepath=false', 'diff', '--relative', 'HEAD'], base, { X_EXTRA: '1' });
  const n = mb.memberGitArgs.length;
  assert.deepEqual(d.args.slice(0, n), [...mb.memberGitArgs]);
  assert.deepEqual(d.args.slice(n), ['-c', 'core.quotepath=false', 'diff', '--no-ext-diff', '--no-textconv', '--relative', 'HEAD']);
  assert.equal(d.env.GITHUB_TOKEN, undefined);
  assert.equal(d.env.BRIDGE_TOKEN, undefined);
  assert.equal(d.env.GIT_TERMINAL_PROMPT, '0');
  assert.equal(d.env.X_EXTRA, '1');
  const s = mb.gitInvocation(member, ['status', '--porcelain'], base);
  assert.deepEqual(s.args.slice(n), ['status', '--porcelain'], 'status 不加 diff 开关');
  assert.equal(mb.gitInvocation(member, ['log', '-1'], base).args.slice(n).join(' '), 'log --no-ext-diff --no-textconv -1');
  const host = mb.gitInvocation(path.join(tmp, 'workspace'), ['-c', 'core.quotepath=false', 'diff'], base);
  assert.deepEqual(host.args, ['-c', 'core.quotepath=false', 'diff']);
  assert.equal(host.env.GITHUB_TOKEN, 'gh-secret', '主机的照旧');
});

test('文件接口这一侧：没有命令行的身份不许往 .git 写（目录与指针文件），有命令行的与主机照常', async () => {
  const { protectedTarget, gitGuarded } = await import('./routes/file-core.mjs');
  const root = path.join(NATIVE_ROOT, 'jun');
  const member = { kind: 'user', sandbox: true, shell: false, cwd: root };
  const full = { ...member, shell: true };
  const admin = { kind: 'admin', sandbox: false, shell: true, cwd: root };
  const rels = ['.git', '.git/config', 'proj/.git/hooks/pre-commit', ...(process.platform === 'win32' ? ['proj/.GIT/config'] : [])];
  for (const rel of rels) {
    assert.equal(protectedTarget(root, path.join(root, rel), member), true, '普通档：' + rel);
    assert.equal(protectedTarget(root, path.join(root, rel), full), false, '完全信任：' + rel);
    assert.equal(protectedTarget(root, path.join(root, rel), admin), false, '主机：' + rel);
  }
  assert.equal(protectedTarget(root, path.join(root, 'proj', '.gitignore'), member), false, '.gitignore 不算');
  assert.equal(protectedTarget(root, path.join(root, 'proj', 'a.git'), member), false);
  assert.equal(gitGuarded(null), true, '没有 ctx 按保守默认');
  assert.equal(gitGuarded({ kind: 'snap', sandbox: true, shell: false }), true, '插件沙箱');
});

// —— 第 5 期复核：写保护按段名判，Windows 的 8.3 短名与数据流写法字面上对不上 .bridge / .git，原来能绕过 ——
// 本机实跑：临时目录里建 .bridge 与仓库的 .git，取系统生成的短名（BRIDGE~n / GIT~n）去写；卷关了短名生成时短名那几条跳过，
// 数据流写法（.bridge::$INDEX_ALLOCATION）不依赖短名生成，照样实跑
const shortNameOf = (dir) => {
  const parent = path.dirname(dir);
  const ext = path.extname(dir);
  const stem = path.basename(dir, ext).replace(/^\./, '').slice(0, 6).toUpperCase();
  const tail = ext ? ext.slice(0, 4).toUpperCase() : '';
  for (let i = 1; i <= 9; i++) {
    const cand = path.join(parent, `${stem}~${i}${tail}`);
    try { if (realpathSync.native(cand).toLowerCase() === realpathSync.native(dir).toLowerCase()) return cand; } catch {}
  }
  return null;
};
test('写保护：短名（BRIDGE~1）与数据流写法写系统数据 / .git 被拒；正常路径照旧', { skip: process.platform !== 'win32' && '只在 Windows 上' }, async () => {
  const root = path.join(tmp, 'users', 'sn-dora');
  const data = path.join(root, '.bridge');
  mkdirSync(path.join(data, 'claude', 'projects', 'p'), { recursive: true });
  mkdirSync(path.join(data, 'collab-memory'), { recursive: true });
  mkdirSync(path.join(root, 'repo', '.git'), { recursive: true });
  mkdirSync(path.join(root, 'proj'), { recursive: true });
  writeFileSync(path.join(data, 'routines.json'), '[]');
  writeFileSync(path.join(data, 'claude', 'projects', 'p', 'abcdefghij.jsonl'), '{}');
  const w = (p, cwd = root) => mb.systemWriteViolation('Write', { file_path: p }, data, cwd, 'win32');
  const g = (p, cwd = root) => mb.gitInternalsViolation('Write', { file_path: p }, cwd, 'win32');
  const sn = shortNameOf(data);
  const gitSn = shortNameOf(path.join(root, 'repo', '.git'));
  if (sn) {
    assert.ok(w(path.join(sn, 'routines.json')), '短名写顶层系统文件');
    assert.ok(w(path.join(sn, 'new-pref.json')), '短名新建顶层文件');
    assert.ok(w(path.join(sn, 'collab-memory', 'ledger.json')), '短名写台账');
    assert.ok(w(path.join(sn, 'collab-memory', 'new', 'x.json')), '短名、台账下还不存在的子目录');
    assert.ok(w(path.join(sn, 'claude', 'settings.json')), '短名写 CLI 配置');
    assert.ok(w(path.join(sn, 'claude', 'projects', 'p', 'abcdefghij.jsonl')), '短名写对话记录');
    assert.ok(w(path.basename(sn) + '/routines.json'), '相对路径的短名');
    assert.equal(w(path.join(sn, 'claude', 'projects', 'p', 'notes.md')), null, '短名下本来就放行的照旧放行');
  } else {
    test.diagnostic?.('这台机器的卷没生成短名：短名的几条跳过（数据流写法照样实跑）');
  }
  const jsonlSn = shortNameOf(path.join(data, 'claude', 'projects', 'p', 'abcdefghij.jsonl'));
  if (jsonlSn) assert.ok(w(jsonlSn), '对话记录文件本身写成短名（ABCDEF~1.JSO）');
  if (gitSn) {
    assert.ok(g(path.join(gitSn, 'config')), '.git 写成短名');
    assert.ok(g(path.join(gitSn, 'hooks', 'pre-commit')), '.git 短名下还不存在的目录');
  }
  // 数据流写法：.bridge::$INDEX_ALLOCATION 就是 .bridge；a.jsonl::$DATA 就是 a.jsonl
  assert.ok(w(path.join(root, '.bridge::$INDEX_ALLOCATION', 'routines.json')));
  assert.ok(w(path.join(data, 'claude', 'projects', 'p', 'new.jsonl::$DATA')), '新建对话记录的数据流写法');
  assert.ok(g(path.join(root, 'repo', '.git::$INDEX_ALLOCATION', 'config')));
  assert.ok(g(path.join(root, 'repo', '.git:$I30:$INDEX_ALLOCATION', 'new', 'x')));
  // 正常路径照旧
  assert.ok(w(path.join(data, 'routines.json')));
  assert.equal(w(path.join(root, 'proj', 'a.txt')), null);
  assert.equal(w(path.join(root, 'proj', 'new', 'deep', 'b.txt')), null);
  assert.equal(w(path.join(data, 'claude', 'projects', 'p', 'notes.md')), null);
  assert.equal(g(path.join(root, 'proj', 'a.txt')), null);
  assert.equal(g(path.join(root, 'repo', 'src', 'a.js')), null);
  assert.equal(g(path.join(root, 'repo', '.gitignore')), null);
  // 数据目录本身写成短名：还原后的目标照样对得上
  if (sn) {
    assert.ok(mb.systemWriteViolation('Write', { file_path: path.join(data, 'routines.json') }, sn, root, 'win32'), '数据目录给的是短名');
    assert.equal(mb.systemWriteViolation('Write', { file_path: path.join(root, 'proj', 'a.txt') }, sn, root, 'win32'), null);
  }
  // PreToolUse 主闸同一口径
  const { makeSandboxPreToolUse } = await import('./agents/claude/sandbox.mjs');
  const ctx = { kind: 'user', key: 'u:sn-dora', user: 'sn-dora', sandbox: true, shell: false, cwd: root, dataDir: data };
  const hook = makeSandboxPreToolUse(ctx);
  const dec = async (p) => { const r = await hook({ tool_name: 'Write', tool_input: { file_path: p, content: 'x' } }); return r.hookSpecificOutput ? r.hookSpecificOutput.permissionDecision : 'pass'; };
  if (sn) assert.equal(await dec(path.join(sn, 'collab-memory', 'ledger.json')), 'deny');
  if (gitSn) assert.equal(await dec(path.join(gitSn, 'config')), 'deny');
  assert.equal(await dec(path.join(root, 'proj', 'ok.txt')), 'pass');
  console.log(`[短名实跑] .bridge → ${sn ? path.basename(sn) : '无'}，.git → ${gitSn ? path.basename(gitSn) : '无'}，对话记录 → ${jsonlSn ? path.basename(jsonlSn) : '无'}`);
});

// —— 第 4 期复核：段名尾部的点与空格（经 Win32 接口写的程序会去掉它们，.bridge.\routines.json 落进 .bridge）；
//    原生 realpath 得不出结论（悬空链接）时直接拒，不能少判一个落点就放过 ——
test('写保护：Windows 段名尾部的点与空格归一后再比；悬空的联接指进 .bridge 时拒；正常路径照旧', () => {
  const J = (...a) => path.win32.join(...a);
  const root = J('D:/', 'members', 'dora');
  const data = J(root, '.bridge');
  const w = (p) => mb.systemWriteViolation('Write', { file_path: p }, data, root, 'win32');
  const g = (p) => mb.gitInternalsViolation('Write', { file_path: p }, root, 'win32');
  for (const p of [J(root, '.bridge.', 'routines.json'), J(root, '.bridge ', 'routines.json'), J(root, '.bridge. .', 'collab-memory', 'a.json'),
    J(root, '.bridge', 'routines.json.'), J(root, '.bridge', 'claude', 'projects', 'p', 'x.jsonl. '), J(root, '.bridge', 'collab-memory ', 'a.json')]) {
    assert.ok(w(p), p);
  }
  for (const p of [J(root, 'repo', '.git.', 'config'), J(root, 'repo', '.git ', 'hooks', 'x'), J(root, 'repo', '.GIT .', 'config')]) assert.ok(g(p), p);
  assert.equal(w(J(root, 'proj', 'a.txt')), null);
  assert.equal(w(J(root, '.bridge', 'claude', 'projects', 'p', 'notes.md')), null);
  assert.equal(g(J(root, 'repo', '.gitignore')), null);
  assert.equal(g(J(root, 'repo', '.github', 'x.yml')), null);
  // POSIX 上尾部的点就是名字的一部分
  assert.equal(mb.systemWriteViolation('Write', { file_path: '/m/dora/.bridge./routines.json' }, '/m/dora/.bridge', '/m/dora', 'linux'), null);
});

test('写保护：悬空的联接（指到 .bridge 里还不存在的目录）——原生 realpath 得不出结论 → 拒（真跑）', { skip: process.platform !== 'win32' && '只在 Windows 上建联接' }, () => {
  const root = path.join(tmp, 'users', 'dj-dora');
  const data = path.join(root, '.bridge');
  mkdirSync(path.join(root, 'proj'), { recursive: true });
  mkdirSync(data, { recursive: true });
  const dj = path.join(root, 'proj', 'dj');
  try { symlinkSync(path.join(data, 'collab-memory-not-yet'), dj, 'junction'); } catch { return; }
  try {
    assert.ok(mb.systemWriteViolation('Write', { file_path: path.join(dj, 'a.json') }, data, root));
    assert.ok(mb.gitInternalsViolation('Write', { file_path: path.join(dj, 'a.json') }, root));
    assert.equal(mb.systemWriteViolation('Write', { file_path: path.join(root, 'proj', 'new', 'b.txt') }, data, root), null, '正常新建不误拒');
    assert.equal(mb.gitInternalsViolation('Write', { file_path: path.join(root, 'proj', 'new', 'b.txt') }, root), null);
  } finally { try { unlinkSync(dj); } catch { try { rmdirSync(dj); } catch {} } }
});

// —— 第 4 期复核二：短名加尾点 / 尾空格（BRIDGE~1.\routines.json）：去掉尾部的点与空格之后要再取一次真实路径，写保护才自己站得住 ——
test('写保护：短名加尾点 / 尾空格（BRIDGE~1.、BRIDGE~1 、GIT~1.）单看写保护也拒（真跑）', { skip: process.platform !== 'win32' && '只在 Windows 上' }, () => {
  const root = path.join(tmp, 'users', 'sndot-dora');
  const data = path.join(root, '.bridge');
  mkdirSync(path.join(data, 'collab-memory'), { recursive: true });
  mkdirSync(path.join(root, 'repo', '.git'), { recursive: true });
  mkdirSync(path.join(root, 'proj'), { recursive: true });
  writeFileSync(path.join(data, 'routines.json'), '[]');
  // shortNameOf 回的是整条路径，这里只要短名那一段
  const sn = shortNameOf(data) && path.basename(shortNameOf(data));
  const gsn = shortNameOf(path.join(root, 'repo', '.git')) && path.basename(shortNameOf(path.join(root, 'repo', '.git')));
  const w = (p) => mb.systemWriteViolation('Write', { file_path: p }, data, root);
  const g = (p) => mb.gitInternalsViolation('Write', { file_path: p }, root);
  if (sn) {
    for (const suf of ['.', ' ', '. ', '..']) {
      assert.ok(w(path.join(root, sn + suf, 'routines.json')), JSON.stringify(sn + suf));
      assert.ok(w(path.join(root, sn + suf, 'collab-memory', 'a.json')), JSON.stringify(sn + suf) + ' 台账');
    }
    assert.ok(w(path.join(root, sn.toLowerCase() + '.', 'routines.json')), '小写短名加尾点');
  }
  if (gsn) {
    assert.ok(g(path.join(root, 'repo', gsn + '.', 'config')));
    assert.ok(g(path.join(root, 'repo', gsn + ' ', 'hooks', 'x')));
  }
  assert.equal(w(path.join(root, 'proj', 'a.txt')), null);
  assert.equal(g(path.join(root, 'proj', 'a.txt')), null);
  console.log(`[短名加尾点] .bridge → ${sn || '无'}，.git → ${gsn || '无'}`);
});
