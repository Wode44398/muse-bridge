// 成员默认能用什么（维护者 2026-12-23：登录自己账号的几项都默认开）：开着成员沙箱时，不用管理员逐项、逐人打开，就能登录自己的 Claude、
// ChatGPT、Google 账号；没开沙箱时三家都登不了；服主自己的订阅仍不给；管理员关掉哪一项、哪个人，当场生效。
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = mkdtempSync(path.join(os.tmpdir(), 'member-defaults-'));
after(() => { rmSync(root, { recursive: true, force: true }); });
Object.assign(process.env, { BRIDGE_DATA_ROOT: root, BRIDGE_USERS_ROOT: path.join(root, 'users'), VAULT_PATH: path.join(root, 'vault'), BRIDGE_MODULES_SKIP: 'codex,agy,studio,dimensio' });
mkdirSync(path.join(root, 'vault'), { recursive: true });
writeFileSync(path.join(root, 'config.json'), JSON.stringify({ token: 'x'.repeat(32), features: { multiUser: true }, defaultsVersion: 2 }));

const { AGENT_IDS, BOXED_AGENTS, BOX_DEFAULT_AGENTS } = await import('./config/agents.mjs');
const users = await import('./users.mjs');
const box = await import('./runtime/member-box.mjs');
const policy = await import('./runtime/policy.mjs');
const { config, CONFIG_PATH } = await import('./config/index.mjs');
const { contextFor, openToTier, userIdentity } = await import('./runtime/identity.mjs');
const { grantOf, ownGate } = await import('./runtime/member-accounts.mjs');
const { accountEvents, setAccountAgents } = await import('./runtime/account-lifecycle.mjs');
const { agentDeviceTokenCtx, mintAgentDeviceToken } = await import('./runtime/agent-device-token.mjs');
const { agentStatusList, boxDefaults } = await import('./runtime/agent-status.mjs');

const LOGINS = { claude: 'token', codex: 'chatgpt', agy: 'google' };
/** 这个人此刻能登录自己账号的是哪几家（分页给没给、开关开没开、沙箱行不行，三样都要） */
const canLogin = (n) => { const id = userIdentity(n), ctx = contextFor(id); return Object.keys(LOGINS).filter((a) => id.agents.includes(a) && openToTier(a, id.tier) && ownGate(ctx, grantOf(a, LOGINS[a])).ok); };
const grants = (n) => users.userGrants(users.getUser(n)).agents;
const raw = () => JSON.parse(readFileSync(path.join(root, 'users', '_system', 'users.json'), 'utf8'));
/** 沙箱里两家都放开了的一台 */
const opened = () => { config.memberBox = { enabled: true, agents: ['codex', 'agy'] }; box._forceBoxForTest(true); };
let n = 0;
// 改默认名单之前建的成员：名单里明写着两家，没有「关掉过」的记录
const make = async (tier = 'user') => { const name = 'm' + ++n; await users.createUser(name, 'pw-12345-x', tier, { service: true }); users.setService(name, false); return name; };
const fresh = async (platform, tier = 'user') => { const name = 'm' + ++n; await users.createUser(name, 'pw-12345-x', tier, { platform }); return name; };
/** 名单里有、他这一档此刻也用得上的 */
const usable = (n) => { const id = userIdentity(n); return id.agents.filter((a) => openToTier(a, id.tier)); };
beforeEach(() => { opened(); policy.setPolicy({ member: { ownAccounts: true, ownChatgpt: true, ownGoogle: true, ownKeys: true } }); });

test('策略默认值：登录自己账号的三项，新装、老部署补缺都是开；服主的订阅新装仍关、老部署照旧；写着 false 的不动', () => {
  const pick = (m) => ['ownAccounts', 'ownChatgpt', 'ownGoogle', 'ownKeys', 'hostSubscription', 'hostChatgpt', 'hostAgy'].map((k) => m[k]);
  assert.deepEqual(pick(JSON.parse(readFileSync(CONFIG_PATH, 'utf8')).policy.member), [true, true, true, true, false, false, false], '第一次启动写下的');
  assert.deepEqual(pick(policy.recommendedPolicy().member), [true, true, true, true, false, false, false]);
  assert.deepEqual(pick(policy.fillPolicyDefaults(undefined, { legacy: true }).raw.member), [true, true, true, true, true, true, true]);
  // 只缺新加的那一项：别的写着什么就是什么
  for (const legacy of [true, false]) {
    const { raw: r } = policy.fillPolicyDefaults({ member: { ownAccounts: false, ownChatgpt: false, hostSubscription: false, hostChatgpt: false } }, { legacy });
    assert.deepEqual([r.member.ownAccounts, r.member.ownChatgpt, r.member.ownGoogle, r.member.hostSubscription], [false, false, true, false]);
  }
});

test('Linux 上新建的成员：开着沙箱五家都有，普通档也是；没开沙箱时 Codex 与 Antigravity 只有完全信任档用得上', async () => {
  const [a, b] = [await fresh('linux'), await fresh('linux', 'pro')];
  assert.deepEqual([usable(a), usable(b)], [[...AGENT_IDS], [...AGENT_IDS]]);
  assert.deepEqual([canLogin(a), canLogin(b)], [['claude', 'codex', 'agy'], ['claude', 'codex', 'agy']]);
  setAccountAgents(a, grants(a).filter((x) => x !== 'dimensio' && x !== 'agy'));
  assert.deepEqual(usable(a), ['claude', 'studio', 'codex'], '逐人关得掉');
  box._forceBoxForTest(false);
  assert.deepEqual([usable(await fresh('linux')), usable(b)], [['claude', 'studio', 'dimensio'], [...AGENT_IDS]]);
});

test('Windows 上新建的成员：一家都没有，管理员勾哪家有哪家；数据搬到开着沙箱的 Linux 上也不会自己多出来', async () => {
  const [a, b] = [await fresh('win32'), await fresh('win32', 'pro')];
  assert.deepEqual([grants(a), grants(b), canLogin(a)], [[], [], []]);
  setAccountAgents(a, ['claude']);
  assert.deepEqual([grants(a), canLogin(a)], [['claude'], ['claude']]);
});

test('控制台建号时先勾上哪几家：和服务端实际写的一致', () => {
  const given = (platform) => Object.fromEntries(agentStatusList(platform).map((a) => [a.id, a.given]));
  box._forceBoxForTest(false);
  const linux = given('linux'), win = given('win32');
  assert.deepEqual([linux.claude, linux.studio, linux.dimensio], ['all', 'all', 'box']);
  assert.deepEqual([win.claude, win.studio, win.dimensio], ['service', 'service', '']);
});

test('开着沙箱：以前建的普通档成员，不用逐人勾、不用逐项开，三家都能登录自己的账号；完全信任档一样', async () => {
  const [a, b] = [await make(), await make('pro')];
  assert.deepEqual([canLogin(a), canLogin(b)], [['claude', 'codex', 'agy'], ['claude', 'codex', 'agy']]);
  assert.deepEqual([raw()[a].agents, boxDefaults()], [['claude', 'studio'], ['codex', 'agy']], '默认给的不写进名单');
});

test('那一家在沙箱里还没放开：默认也不给；dimensio 不用点名，以前建的成员仍由管理员逐人勾', async () => {
  const a = await make();
  config.memberBox = { enabled: true };
  assert.deepEqual([canLogin(a), grants(a), boxDefaults()], [['claude'], ['claude', 'studio'], []], '老配置没写过 Codex：升级后不自己放开');
  assert.deepEqual([[...BOXED_AGENTS], [...BOX_DEFAULT_AGENTS]], [['claude', 'studio', 'codex', 'agy', 'dimensio'], ['codex', 'agy']]);
  assert.equal(openToTier('dimensio', 'user'), true);
});

test('整台服务器的开关：关得掉、开得了；别的键不动；没有开关的几家写了也不认', async () => {
  const a = await make(), base = { enabled: true, lan: true, readOnly: ['/opt/node'] };
  config.memberBox = box.withBoxAgent(base, 'codex', false);
  assert.deepEqual([config.memberBox, canLogin(a), openToTier('codex', 'pro')], [{ ...base, agents: [], agentsOff: ['codex'] }, ['claude'], false]);
  assert.deepEqual(box.withBoxEnabled(box.withBoxEnabled(config.memberBox, false), true), { ...config.memberBox, agents: ['agy'] }, '停用再启用沙箱：关掉过的 Codex 不回来，没关过的 Antigravity 一并放开');
  config.memberBox = box.withBoxAgent(config.memberBox, 'agy', true);
  assert.deepEqual([config.memberBox.agents, config.memberBox.agentsOff, canLogin(a)], [['agy'], ['codex'], ['claude', 'agy']]);
  config.memberBox = box.withBoxAgent(config.memberBox, 'codex', true);
  assert.deepEqual([config.memberBox.agents, config.memberBox.agentsOff, canLogin(a)], [['agy', 'codex'], [], ['claude', 'codex', 'agy']]);
  assert.deepEqual([box.withBoxAgent(true, 'agy', true).enabled, box.withBoxAgent(undefined, 'agy', true).enabled], [true, false], '老写法只有真假，开没开照旧');
  assert.deepEqual(box.boxAgents({ enabled: true, agentsOff: ['claude', 'dimensio'] }), ['claude', 'studio', 'dimensio']);
  assert.deepEqual([undefined, false, { enabled: false, lan: true }].map((v) => box.withBoxEnabled(v, true)), [{ enabled: true, agents: ['codex', 'agy'] }, { enabled: true, agents: ['codex', 'agy'] }, { enabled: true, lan: true, agents: ['codex', 'agy'] }], '新启用沙箱：两家一并放开');
  assert.deepEqual([true, { enabled: true, agents: ['agy'] }].map((v) => box.withBoxEnabled(v, true)), [{ enabled: true }, { enabled: true, agents: ['agy'] }], '本来就开着的：不顺手放开');
});

test('没开沙箱：三家都登不了，普通档没有 Codex 与 Antigravity，和以前一样', async () => {
  const [a, b] = [await make(), await make('pro')];
  box._forceBoxForTest(false);
  assert.deepEqual([canLogin(a), canLogin(b), grants(a), grants(b), boxDefaults()], [[], [], ['claude', 'studio'], ['claude', 'studio'], []]);
  assert.equal(ownGate(contextFor(userIdentity(a)), 'ownAccounts').why, 'off');
});

test('管理员关掉某一项：那一家当场登不了，别的不受影响；再打开就恢复', async () => {
  const a = await make();
  for (const [grant, left] of [['ownAccounts', ['codex', 'agy']], ['ownChatgpt', ['claude', 'agy']], ['ownGoogle', ['claude', 'codex']]]) {
    policy.setPolicy({ member: { [grant]: false } });
    assert.deepEqual(canLogin(a), left, grant);
    policy.setPolicy({ member: { [grant]: true } });
  }
  assert.deepEqual(canLogin(a), ['claude', 'codex', 'agy']);
});

test('管理员对某个人关掉：当场没有，令牌跟着失效，正跑着的有人来收；之后改别的、关开沙箱都不会自己回来', async () => {
  const a = await make(), id = users.accountId(users.getUser(a)), token = mintAgentDeviceToken(id, 'agy'), seen = [];
  const on = (e) => seen.push([e.id, e.agents]);
  accountEvents.on('narrowed', on);
  try {
    assert.equal(agentDeviceTokenCtx(token)?.ctx.user, id);
    assert.deepEqual(setAccountAgents(a, grants(a).filter((x) => x !== 'agy')).agents, ['claude', 'studio', 'codex']);
    assert.deepEqual([canLogin(a), agentDeviceTokenCtx(token), seen], [['claude', 'codex'], null, [[id, ['agy']]]]);
    setAccountAgents(a, grants(a).filter((x) => x !== 'studio'));
    box._forceBoxForTest(false); assert.deepEqual(grants(a), ['claude']); opened();
    assert.deepEqual(grants(a), ['claude', 'codex']);
    assert.deepEqual(raw()[a].agents, ['claude'], '默认给的没有混进名单：关了沙箱就跟着没有');
    setAccountAgents(a, [...grants(a), 'agy']);
    assert.deepEqual([canLogin(a), raw()[a].agentsOff, raw()[a].agents], [['claude', 'codex', 'agy'], ['studio'], ['claude']], '勾回来也不写进名单：关了沙箱，完全信任档不能因此多出一家');
    assert.equal(seen.length, 2, '加分页、没变的都不算收');
  } finally { accountEvents.off('narrowed', on); }
});

test('升级前的老记录：名单没动过、只加过的都给；管理员收过默认那两家的，没列出来的一律按关掉算', () => {
  for (const [agents, want] of [[['claude', 'studio'], ['claude', 'studio', 'codex', 'agy']], [undefined, ['claude', 'studio', 'codex', 'agy']], [['claude', 'gemini'], ['claude', 'studio', 'codex', 'agy']],
    [['claude', 'studio', 'dimensio'], ['claude', 'studio', 'codex', 'agy', 'dimensio']], [['claude'], ['claude']], [['claude', 'dimensio'], ['claude', 'dimensio']], [[], []]]) {
    assert.deepEqual(users.userGrants({ name: 'old', ...(agents ? { agents } : {}) }).agents, AGENT_IDS.filter((x) => want.includes(x)), JSON.stringify(agents));
  }
});

test('服务账号是服主自己的程序：不默认给', async () => {
  const a = await make('pro');
  users.setService(a, true);
  assert.deepEqual(grants(a), ['claude', 'studio']);
});
