// 安装脚本里成员沙箱那一段：把函数取出来，系统命令换成假的，看各种机器上开不开、留不留规则。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'install-box-'));
test.after(() => rmSync(tmp, { recursive: true, force: true }));
process.env.BRIDGE_DATA_ROOT = tmp;
const src = readFileSync(fileURLToPath(new URL('./install.sh', import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const pick = (name) => src.match(new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}`, 'm'))[0];
const literal = src.match(/^MEMBER_BOX_CONFIG='(.+)'$/m)[1];
// Windows 上 PATH 里的 bash 可能是 WSL 的那个，用 Git 自带的
const bash = process.platform === 'win32' ? ['C:/Program Files/Git/bin/bash.exe', 'C:/Program Files/Git/usr/bin/bash.exe'].find(existsSync) : 'bash';
const skip = bash ? false : '没有 bash';

/** have：装着的命令；apt：装不装得上；userns：'free' 不限制 | 'rule' 加了规则才行 | 'never' 怎么都不行 */
function run({ have = '', apt = true, userns = 'free' }) {
  const rule = path.join(tmp, 'rule-' + Math.random().toString(36).slice(2)).replaceAll('\\', '/');
  const r = spawnSync(bash, ['-c', `set -euo pipefail
MODE=system; DATA='${tmp.replaceAll('\\', '/')}'; REPO=/repo; NODE_BIN=node_probe; BOX_RULE='${rule}'; HAVE=' ${have} '; LOADED=0
say() { :; }; as_root() { "$@"; }; as_svc() { "$@"; }
command() { case "$2" in apt-get) return 0 ;; esac; case "$HAVE" in *" $2 "*) return 0 ;; esac; return 1; }
env() { case "$*" in *box-check.mjs*) node_probe ;; *) echo APT; ${apt ? 'HAVE=" bwrap pasta nsenter ip "' : 'return 100'} ;; esac; }
sysctl() { echo ${userns === 'free' ? 0 : 1}; }
apparmor_parser() { case "$1" in -r) LOADED=1 ;; -R) LOADED=0 ;; esac; }
node_probe() { if ${userns === 'free' ? 'true' : userns === 'rule' ? '[ "$LOADED" = 1 ]' : 'false'}; then echo ready; else echo '日志'; echo '系统禁止普通用户创建命名空间'; return 1; fi; }
${pick('box_runs')}
${pick('prepare_member_box')}
if prepare_member_box; then echo ON; else echo "OFF $BOX_WHY"; fi`], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return { out: r.stdout.trim().split('\n'), rule: existsSync(rule) ? readFileSync(rule, 'utf8') : '' };
}
const ALL = 'bwrap pasta nsenter ip';

test('写进配置的和在设置里点「启用」的一样', async () => {
  const { withBoxEnabled } = await import('../../src/runtime/member-box/settings.mjs');
  assert.deepEqual(JSON.parse(literal), withBoxEnabled(undefined, true));
});

test('脚本语法', { skip }, () => { const r = spawnSync(bash, ['-n'], { input: src, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); });

test('都装着、不限制：直接启用，不碰软件源，不加规则', { skip }, () => assert.deepEqual(run({ have: ALL }), { out: ['ON'], rule: '' }));
test('缺包：装上再启用', { skip }, () => assert.deepEqual(run({ have: 'nsenter ip' }).out, ['APT', 'ON']));
test('Ubuntu 限制普通用户：给 bwrap 加规则后启用', { skip }, () => {
  const r = run({ have: ALL, userns: 'rule' });
  assert.deepEqual(r.out, ['ON']);
  const doc = readFileSync(fileURLToPath(new URL('../../docs/deploy-linux.md', import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(r.rule, doc.match(/<<'RULE'\n([\s\S]*?)RULE\n/)[1], '和部署文档里手动加的那条一样');
});
test('加了规则也起不来：撤掉规则，不启用，说明原因', { skip }, () => {
  const r = run({ have: ALL, userns: 'never' });
  assert.match(r.out[0], /^OFF 系统禁止普通用户创建命名空间$/); assert.equal(r.rule, '');
});
test('包装不上（Ubuntu 22.04）：不启用，说明原因，安装不中断', { skip }, () => assert.match(run({ apt: false }).out[1], /^OFF .*passt/));
