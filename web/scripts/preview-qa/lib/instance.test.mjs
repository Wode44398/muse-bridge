// 一次性实例的隔离：名字不撞、继承来的变量清干净、少一个目录就拒绝启动。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { backendProblems, cleanEnv, homeEnv, instanceName, sameRepo } from './instance.mjs';

const dir = path.resolve('/qa/inst-x');
const good = (over = {}) => ({ ...homeEnv(path.join(dir, 'home')), BRIDGE_DATA_ROOT: path.join(dir, 'data'), BRIDGE_USERS_ROOT: path.join(dir, 'users'),
  TEMP: path.join(dir, 'tmp'), TMP: path.join(dir, 'tmp'), VAULT_PATH: '/qa/vault', PORT: '8840', BRIDGE_MODULES_SKIP: 'dimensio,codex', BRIDGE_NO_AUTH: '1', ...over });
const authEnv = (over = {}) => { const e = good({ BRIDGE_HOST: '127.0.0.1', ...over }); if (!('BRIDGE_NO_AUTH' in over)) delete e.BRIDGE_NO_AUTH; return e; };
const config = { token: 'x'.repeat(24), features: { multiUser: true } };

test('实例名：缺省按工作树，带登录的另起一个，写了就照写的', () => {
  assert.equal(instanceName({}, '/w/cb-set-b3'), 'cb-set-b3');
  assert.equal(instanceName({ auth: true }, '/w/cb-set-b3'), 'cb-set-b3-auth');
  assert.notEqual(instanceName({}, '/w/cb-set-b3'), instanceName({}, '/w/cb-set-b7'));
  assert.equal(instanceName({ name: 'verify-x', auth: true }, '/w/cb-set-b3'), 'verify-x');
  assert.equal(instanceName({ name: true }, '/w/cb-set-b3'), 'cb-set-b3');
  assert.match(instanceName({}, '/w/名字 带 空格'), /^[\w-]+$/);
});

test('认得出是不是同一棵工作树起的', () => {
  assert.ok(sameRepo('/w/cb-set-b3', '/w/cb-set-b3/'));
  assert.ok(!sameRepo('/w/cb-set-b3', '/w/cb-set-b7'));
  assert.ok(!sameRepo('', '/w/cb-set-b7'));
});

test('继承来的变量：正式服、账号、各家服务的都清掉，其余留着，新值不和旧的并存', () => {
  const env = cleanEnv({ HOME: '/new', PORT: '8840' }, { PATH: '/bin', LOCALAPPDATA: '/l', Home: '/old', BRIDGE_TOKEN: 't', AGY_APP_DATA_DIR: 'd', CLAUDE_CODE_OAUTH_TOKEN: 'o',
    CLAUDECODE: '1', _CLAUDE_CODE_X: '1', ANTHROPIC_BASE_URL: 'u', OPENAI_API_KEY: 'k', PORT: '8787', VAULT_PATH: 'v' });
  assert.deepEqual(env, { PATH: '/bin', LOCALAPPDATA: '/l', HOME: '/new', PORT: '8840' });
});

test('启动前核对：齐全的过，少一个或指到外面的拒', () => {
  assert.deepEqual(backendProblems(good(), { dir }), []);
  for (const k of ['AGY_HOME_DIR', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'USERPROFILE', 'HOME', 'BRIDGE_DATA_ROOT', 'BRIDGE_USERS_ROOT', 'TEMP']) {
    assert.equal(backendProblems(good({ [k]: '' }), { dir }).length, 1, '缺 ' + k);
    assert.equal(backendProblems(good({ [k]: path.resolve('/home/me') }), { dir }).length, 1, k + ' 指到外面');
  }
  assert.equal(backendProblems(good({ HOME: dir }), { dir }).length, 1, '实例目录本身不算');
  assert.equal(backendProblems(good({ HOME: dir + '-other/home' }), { dir }).length, 1, '同名前缀的别的实例不算');
  assert.equal(backendProblems(good({ AGY_APP_DATA_DIR: '/x' }), { dir }).length, 1);
  assert.equal(backendProblems(good({ PORT: '8787' }), { dir }).length, 1);
  assert.equal(backendProblems(good({ BRIDGE_NO_AUTH: '' }), { dir }).length, 1);
});

test('启动前核对：agy 只许认文件凭据，dimensio 与 Codex 扩展必须跳过', () => {
  assert.match(backendProblems(good({ SSH_CONNECTION: '' }), { dir }).join(), /SSH_CONNECTION/);
  assert.match(backendProblems(good({ BRIDGE_MODULES_SKIP: 'dimensio' }), { dir }).join(), /codex/);
  assert.match(backendProblems(good({ BRIDGE_MODULES_SKIP: 'codex' }), { dir }).join(), /dimensio/);
  assert.equal(backendProblems(good({ BRIDGE_MODULES_SKIP: '' }), { dir }).length, 2);
  assert.deepEqual(backendProblems(good({ BRIDGE_MODULES_SKIP: 'all' }), { dir }), []);
});

test('带登录的实例：不许免鉴权、只听回环、令牌与多用户都在自己的 config.json 里', () => {
  const opts = { dir, auth: true, config };
  assert.deepEqual(backendProblems(authEnv(), opts), []);
  assert.equal(backendProblems(authEnv({ BRIDGE_NO_AUTH: '1' }), opts).length, 1);
  assert.equal(backendProblems(authEnv({ BRIDGE_TOKEN: 't' }), opts).length, 1);
  assert.equal(backendProblems(authEnv({ BRIDGE_HOST: '0.0.0.0' }), opts).length, 1);
  assert.equal(backendProblems(authEnv(), { ...opts, config: { token: 'short', features: { multiUser: true } } }).length, 1);
  assert.equal(backendProblems(authEnv(), { ...opts, config: { token: config.token } }).length, 1);
});
