// 三端拆分（2026-09-28）的契约：agent 开关、按人授权、登录令牌落盘存哈希、Linux 路径守卫。
// 数据根改道到临时目录：别让测试碰到仓库里（或正式服）的 config.json / 账号库。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-editions-'));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
// import claude.mjs 时若 Claude in Chrome 开着，会顺手改写本机 ~/.claude/chrome 的 native host 指向——测试里关掉。
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';

// agent 能不能跑先看所属功能扩展加载了没（modules/registry.mjs），server.mjs 启动时同样先做这步。
await (await import('./modules/registry.mjs')).loadModules();
const { contextFor, agentsFor, makeIdentify } = await import('./runtime/identity.mjs');
const { enabledAgents, setAgentSwitch, agentSwitches, agentStatusList } = await import('./runtime/agent-status.mjs');
const users = await import('./users.mjs');
const { SYSTEM_DIR } = await import('./config/index.mjs');
const { AGENT_IDS } = await import('./config/agents.mjs');
const { withinDir, absPathViolation, sandboxViolation } = await import('./agents/claude.mjs');

test('注册用户：没设过名单 = 默认 Claude + Media Studio；显式名单照名单；空名单什么都没有', () => {
  const on = enabledAgents();
  const legacy = contextFor({ kind: 'user', user: 'a', tier: 'pro' });
  assert.deepEqual(legacy.agents, on.filter((id) => id === 'claude' || id === 'studio'));
  const onlyClaude = contextFor({ kind: 'user', user: 'b', tier: 'pro', agents: ['claude'] });
  assert.deepEqual(onlyClaude.agents, on.filter((id) => id === 'claude'));
  assert.equal(onlyClaude.allowStudio, false);
  // Gemini 对话 2026-11-04 下线：老名单里的 gemini 读出来就是 studio
  const old = contextFor({ kind: 'user', user: 'd', tier: 'pro', agents: ['claude', 'gemini'] });
  assert.deepEqual(old.agents, on.filter((id) => id === 'claude' || id === 'studio'));
  const none = contextFor({ kind: 'user', user: 'c', tier: 'pro', agents: [] });
  assert.deepEqual(none.agents, []);
  assert.equal(none.allowClaude, false);
});

test('全局开关关掉一个 agent：管理员和用户都立刻拿不到', () => {
  // 拿一个这棵树里真有的 agent 来关（发行版可能不带 Media Studio 这类扩展，例如 Muse Bridge）
  const id = enabledAgents().find((a) => a !== 'claude') || 'claude';
  const before = agentSwitches();
  try {
    setAgentSwitch(id, false);
    assert.equal(enabledAgents().includes(id), false);
    assert.equal(contextFor({ kind: 'admin' }).agents.includes(id), false);
    assert.equal(contextFor({ kind: 'user', user: 'a', tier: 'pro' }).agents.includes(id), false);
    // 落盘只改 agents 这一个键
    const cfg = JSON.parse(readFileSync(path.join(tmp, 'config.json'), 'utf8'));
    assert.equal(cfg.agents[id], false);
    assert.ok(cfg.token, '其它键原样保留');
    assert.equal(agentStatusList().find((a) => a.id === id).enabled, false);
  } finally {
    setAgentSwitch(id, before[id] !== false);
  }
  assert.equal(enabledAgents().includes(id), true);
});

test('插件沙箱只有 Claude，只读分享什么都没有', () => {
  assert.deepEqual(agentsFor({ kind: 'share' }), []);
  assert.deepEqual(agentsFor({ kind: 'snap' }), enabledAgents().filter((id) => id === 'claude'));
});

test('?ct= 与 x-csnap-token 不算凭据：当没带，按登录态判；请求里解析不出插件沙箱身份', () => {
  const by = (authed) => makeIdentify({ authOk: () => authed, getCookie: () => '' });
  const req = { url: '/api/sessions?ct=plugin-demo-g1', headers: { 'x-csnap-token': 'plugin-demo-g1' } };
  assert.equal(by(false)(req).kind, 'none');
  assert.equal(by(true)(req).kind, 'admin');
});

test('新账号把默认名单写成显式值，按系统定：Linux 全部都给，别的系统一家都不给；服务账号不分系统，两家；管理员可改', async () => {
  const made = async (name, opts) => { await users.createUser(name, 'password123', 'user', opts); return users.getUser(name).agents; };
  for (const platform of ['win32', 'darwin']) assert.deepEqual([await made('m-' + platform, { platform }), await made('s-' + platform, { platform, service: true })], [[], ['claude', 'studio']], platform);
  assert.deepEqual([await made('m-linux', { platform: 'linux' }), await made('s-linux', { platform: 'linux', service: true })], [[...AGENT_IDS], ['claude', 'studio']]);
  assert.deepEqual([users.getUser('s-linux').service, users.getUser('m-linux').service], [true, undefined]);
  const r = await users.createUser('newbie', 'password123', 'user');
  assert.ok(r.ok);
  const g = users.userGrants(users.getUser('newbie'));
  assert.deepEqual(g.agents, process.platform === 'linux' ? [...AGENT_IDS] : [], '不指定就按本机');
  assert.equal(g.service, false);
  users.setAgents('newbie', ['claude', 'bogus', 'claude']);
  assert.deepEqual(users.userGrants(users.getUser('newbie')).agents, ['claude']);
  users.setAgents('newbie', ['gemini']);   // 老控制台勾的 gemini：落盘就写成 studio
  assert.deepEqual(users.getUser('newbie').agents, ['studio']);
  users.setService('newbie', true);
  assert.equal(users.userGrants(users.getUser('newbie')).service, true);
});

test('登录令牌落盘只存哈希；旧明文键第一次读就迁移、照常能用', async () => {
  await users.createUser('alice', 'password123', 'pro');
  const tok = users.createSession('alice');
  const file = path.join(SYSTEM_DIR, 'sessions.json');
  const raw = readFileSync(file, 'utf8');
  assert.equal(raw.includes(tok), false, '明文令牌不该出现在 sessions.json 里');
  assert.equal(users.getSession(tok).user, 'alice');
  // 旧格式：键就是明文令牌。经 users 自己的写入口让热缓存失效（直接改文件要等 5 秒缓存过期）。
  const legacyTok = 'legacyTokenAbcdefghijklmnopqrstuv';
  const s = JSON.parse(readFileSync(file, 'utf8'));
  // 会话里落的是账号 id（老账号的 id 就是用户名；新账号是「名字-随机串」，S2-4）
  s[legacyTok] = { user: users.accountIdOf('alice'), created: Date.now() };
  writeFileSync(file, JSON.stringify(s));
  const other = users.createSession('alice');
  assert.equal(users.getSession(legacyTok)?.user, 'alice', '迁移前的明文键照常能认');
  users.migrateSessionKeys();
  assert.equal(readFileSync(file, 'utf8').includes(legacyTok), false, '迁移后文件里没有明文键');
  assert.equal(users.getSession(legacyTok)?.user, 'alice', '迁移后照常能认');
  users.deleteSession(legacyTok);
  assert.equal(users.getSession(legacyTok), null);
  users.deleteSession(tok);
  users.deleteSession(other);
  assert.equal(users.getSession(tok), null);
});

test('Linux 上文件工具的绝对路径是真绝对路径（以前被当成 cwd 相对路径放行）', () => {
  const cwd = '/data/users/bob';
  assert.equal(withinDir(cwd, '/data/config.json', 'linux'), false);
  assert.equal(withinDir(cwd, '/etc/passwd', 'linux'), false);
  assert.equal(withinDir(cwd, '/data/users/bob/notes.md', 'linux'), true);
  assert.equal(withinDir(cwd, 'notes.md', 'linux'), true);
  assert.equal(withinDir(cwd, '/data/users/bobby/x', 'linux'), false, '同前缀的邻居目录不算');
  assert.match(sandboxViolation('Read', { file_path: '/data/users/_system/sessions.json' }, cwd, 'linux') || '', /私有空间之外/);
  // Windows 维持「SDK 虚拟根」语义：/mine.txt 就是工作区里的 mine.txt
  assert.equal(withinDir('C:\\ws\\bob', '/mine.txt', 'win32'), true);
});

test('Linux 命令守卫：敏感目录的绝对路径拒，自己目录与系统工具放行，正则不误伤', () => {
  const cwd = '/data/users/bob';
  const roots = ['/data', '/app', '/home', '/root', '/proc'];
  const v = (cmd) => absPathViolation(cmd, cwd, { platform: 'linux', roots });
  assert.ok(v('cat /data/config.json'));
  assert.ok(v('cat /data/users/_system/sessions.json'));
  assert.ok(v('ls /data/users/alice'));
  assert.ok(v('cat /proc/1/environ'));
  assert.ok(v('grep -r token /home'));
  assert.equal(v('cat /data/users/bob/a.txt'), null);
  assert.equal(v('python3 /usr/bin/x.py > /dev/null'), null);
  assert.equal(v("awk '/^foo/ {print}' a.txt"), null);
  assert.equal(v("sed -n '/a/,/b/p' f"), null);
  assert.equal(v('ls /'), null);
});

test('Windows 命令守卫：Git Bash 的 /x/… 写法按盘符规则判', () => {
  const cwd = 'E:\\Users\\bob';
  const v = (cmd) => absPathViolation(cmd, cwd, { platform: 'win32', roots: [] });
  assert.ok(v('cat /e/Users/_system/sessions.json'));
  assert.ok(v('ls /c/Users'));
  assert.equal(v('cat /e/Users/bob/a.txt'), null);
  assert.equal(v("grep '/api/chat' x.js"), null);
});
