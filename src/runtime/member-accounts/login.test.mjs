// 成员登录自己的 Claude 账号：真沙箱、真终端，官方程序换成照它画面说话的假的（真登录要真账号，由人来试）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'bridge-login-')));
process.once('exit', () => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });   // 最后再删一次：有的模块收尾后还会写日志
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.BRIDGE_MEMBER_BOX = '1';
mkdirSync(path.join(tmp, 'users', '_system'), { recursive: true });
writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ token: 'x'.repeat(32), features: { multiUser: true }, defaultsVersion: 2 }));
// 照 2.1.354 的画面：网址在超链接标记里，正文被颜色码切开；贴对了打印令牌，贴错了停在「按回车重试」
const TOKEN = 'sk-ant-oat01-' + 'Ab3_-'.repeat(19);
const cli = path.join(tmp, 'cli', 'claude');
mkdirSync(path.dirname(cli));
writeFileSync(cli, `#!/bin/bash
echo "$@ | $CLAUDE_CONFIG_DIR" > "$CLAUDE_CONFIG_DIR/seen"
if [ -n "$SLOW_START" ]; then sleep 60; fi
U='https://claude.ai/oauth/authorize?Isbp6Uqh8AO12RPqjFNBh8b5JV4bUt73S8hn0i7hxjEc'
printf 'Opening browser\\r\\n\\033]8;id=1;https://evil.example/oauth/authorize?code_challenge=1\\007x\\033]8;;\\007'
printf '\\033]8;id=1;%s\\007\\033[2m%s\\033[22m\\033]8;;\\007\\r\\nPaste code here if prompted > ' "$U" "$U"
IFS= read -r code
if [ "$code" = "good-code#S" ]; then
  printf '\\r\\n\\033[32m\\xe2\\x9c\\x93 Long-lived authentication token created successfully!\\033[39m\\r\\nYour OAuth token (valid for 1 year):\\r\\n\\033[33m${TOKEN}\\033[39m\\r\\nStore this token securely.\\r\\n'
else printf "\\r\\nOAuth error: That code wasn't accepted.\\r\\nPress Enter to retry.\\r\\n"; read -r x; fi
sleep 30
`);
chmodSync(cli, 0o755);
process.env.BRIDGE_CLAUDE_CLI = cli;

const { authorizeUrl } = await import('./claude-login.mjs');
test('授权页地址：长短两种都认，只认官方域名、只认授权页，半截的不算', () => {
  // 短的是 2.1.354 连得上网时真给的样子
  for (const ok of ['https://claude.ai/oauth/authorize?code=true&code_challenge=x', 'https://claude.ai/oauth/authorize?Isbp6Uqh8AO12RPqjFNBh8b5JV4bUt73S8hn0i7hxjEc', 'https://claude.com/cai/oauth/authorize?code_challenge=x']) {
    assert.equal(authorizeUrl(`\x1b]8;id=1;${ok}\x07\x1b[38;5;248m${ok}\x1b[39m`), ok);
    assert.equal(authorizeUrl(`\x1b]8;id=1;${ok}`), '', '还没收完');
  }
  for (const bad of ['https://claude.ai.evil.com/oauth/authorize?code_challenge=x', 'http://claude.ai/oauth/authorize?code_challenge=x', 'https://claude.ai/oauth/authorize', 'https://claude.ai/login?code_challenge=x', 'https://user@evil.com/oauth/authorize?code_challenge=x', 'https://user@claude.ai/oauth/authorize?code_challenge=x']) assert.equal(authorizeUrl(bad + '\n'), '', bad);
});

const linux = process.platform === 'linux' && process.getuid() !== 0;
const box = linux ? await import('../member-box.mjs') : null;
const { program } = linux ? await import('../member-box/settings.mjs') : { program: () => '' };
const skip = !linux ? '只在 Linux、非 root 下有' : (!program('bwrap') || !program('pasta')) ? '没有 bwrap 或 pasta' : false;
const login = await import('./claude-login.mjs');
const reg = await import('./registry.mjs');
before(async () => { if (!skip) assert.equal((await box.checkBox()).state, 'ready'); });
after(() => { if (!skip) { box.killMemberProcesses(); for (const id of ['alice', 'bob']) box.stopNet(id); rmSync(box.runDir(), { recursive: true, force: true }); } rmSync(tmp, { recursive: true, force: true }); setTimeout(() => process.exit(process.exitCode || 0), 200).unref(); });
const until = async (member, states, ms = 15_000) => { const t = Date.now(); for (;;) { const s = login.claudeLoginStatus(member); if (states.includes(s?.state)) return s; if (Date.now() - t > ms) throw new Error('等不到 ' + states + '，现在 ' + JSON.stringify(s)); await new Promise((r) => setTimeout(r, 50)); } };
const logs = [];
for (const k of ['log', 'warn', 'error']) { const was = console[k]; console[k] = (...a) => { logs.push(a.join(' ')); was(...a); }; }

test('登录成功：给出官方地址，贴回授权码，令牌加密存好；一次性目录不留，日志里没有令牌', { skip }, async () => {
  const { flow } = await login.startClaudeLogin('alice', { label: '我的 Max' });
  const s = await until('alice', ['waiting']);
  assert.equal(new URL(s.url).host, 'claude.ai');
  // 别人拿到流程 id 也没用
  assert.ok(login.submitClaudeCode('bob', flow.id, 'good-code#S').error);
  assert.ok(login.submitClaudeCode('alice', flow.id, 'x; rm -rf /').error);
  assert.equal(login.submitClaudeCode('alice', flow.id, ' good-code#S ').flow.state, 'checking');
  const done = await until('alice', ['done', 'failed']);
  assert.equal(done.state, 'done', done.error);
  const a = reg.ownAccount('alice', 'claude', done.account);
  assert.equal(a.label, '我的 Max');
  assert.ok(a.meta.expiresAt > Date.now() + 360 * 86400_000);
  assert.equal(reg.ownSecret('alice', 'claude', a.id).token, TOKEN);
  assert.equal(done.url, '');
  assert.deepEqual(readdirSync(path.join(box.runDir(), 'm', 'alice')).filter((n) => n.startsWith('login-')), []);
  assert.doesNotMatch(logs.join('\n') + JSON.stringify(done), /sk-ant-oat01/);
  const every = readdirSync(path.join(tmp, 'users'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => readFileSync(path.join(e.parentPath, e.name), 'utf8')).join('\n');
  assert.ok(!every.includes(TOKEN));
});

test('授权码不对：说清楚要重来，不留半截账号；重新登录已有的账号只换令牌', { skip }, async () => {
  const n = reg.ownAccounts('alice', 'claude').length;
  const { flow } = await login.startClaudeLogin('alice', {});
  await until('alice', ['waiting']);
  login.submitClaudeCode('alice', flow.id, 'bad-code-123');
  const s = await until('alice', ['failed', 'done']);
  assert.equal(s.state, 'failed');
  assert.match(s.error, /授权码/);
  assert.equal(reg.ownAccounts('alice', 'claude').length, n);
  const old = reg.ownAccounts('alice', 'claude')[0];
  reg.replaceOwnSecret('alice', 'claude', old.id, { token: 'OLD' });
  const again = await login.startClaudeLogin('alice', { replace: old.id });
  await until('alice', ['waiting']);
  login.submitClaudeCode('alice', again.flow.id, 'good-code#S');
  await until('alice', ['done']);
  assert.equal(reg.ownAccounts('alice', 'claude').length, n);
  assert.equal(reg.ownSecret('alice', 'claude', old.id).token, TOKEN);
  assert.equal((await login.startClaudeLogin('bob', { replace: old.id })).error, '未找到该账号');
});

test('取消、停用账号：登录进程当场没了', { skip }, async () => {
  const { flow } = await login.startClaudeLogin('alice', {});
  await until('alice', ['waiting']);
  login.cancelClaudeLogin('alice', flow.id);
  assert.equal(login.claudeLoginStatus('alice'), null);
  await login.startClaudeLogin('alice', {});
  await until('alice', ['waiting']);
  assert.ok(box.killMemberProcesses('alice') >= 1);
  assert.equal(login.claudeLoginStatus('alice').state, 'failed');
  assert.ok(existsSync(cli));
});
