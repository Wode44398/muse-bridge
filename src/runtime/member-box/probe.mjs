// 沙箱自检：真的开一个沙箱，在里面按「想越界的人」的做法试一遍。
// 判据是试出来的结果，不是「参数给对了」「版本够新」：内核开关、AppArmor、容器限制都可能让同一套参数失效。
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CONFIG_PATH, SYSTEM_DIR } from '../../config/index.mjs';
import { DATA_ROOT } from '../paths.mjs';
import { boxWanted, program } from './settings.mjs';
import { memberRoot, usersRoots } from './member-path.mjs';
import { boxPrograms } from './mounts.mjs';
import { runDir, reapable } from './run-dir.mjs';
import { doorUrl, ensureDoor, registerDoor } from './door.mjs';
import { ensureNet, reapLeftover, stopNet } from './net.mjs';
import { boxCommand } from './spawn.mjs';
import { boxState, setBoxState } from './state.mjs';

const PROBE_ID = '_box-probe';       // 用户根下以 _ 开头的名字留给系统，撞不上任何账号
const NEEDS = [['bwrap', 'bubblewrap'], ['pasta', 'passt'], ['nsenter', 'util-linux'], ['ip', 'iproute2']];

// 每一条：bad 开头的一行都算没过；ok 开头的缺一条也算没过
// own_way：成员根装在 /var/lib、/home 底下时（安装脚本的默认位置就是），通往他自己目录的那几层空壳在里面看得到，不算越界；
// 但一路上每一层都只许有 WAY 里列出的那几样，多一样、读不出来都算没过。
export const OWN_WAY = String.raw`
listed() {
  local d n
  while IFS= read -r d && IFS= read -r n; do [ "$d" = "$1" ] && [ "$n" = "$2" ] && return 0; done <<< "$WAY"
  return 1
}
own_way() {
  local d n x names hit=1
  while IFS= read -r d && IFS= read -r n; do
    case "$d/" in "$1"/*) hit=0;; *) continue;; esac
    [ -e "$d" ] || continue
    names="$(ls -A "$d" 2>/dev/null)" || return 1
    while IFS= read -r x; do [ -z "$x" ] || listed "$d" "$x" || return 1; done <<< "$names"
  done <<< "$WAY"
  return $hit
}
`;
/** 从根到这几处的每一层：一行目录、一行它底下该有的一项（几处共用一层的，那一层就有几对）。 */
export function wayTo(...paths) {
  const pairs = paths.flatMap((p) => { const parts = p.split('/').filter(Boolean); return parts.map((name, i) => `/${parts.slice(0, i).join('/')}\n${name}`); });
  return [...new Set(pairs)].join('\n');
}
/** 沙箱里本来就该看得到的：他的目录（用户根经过符号链接时，配置里写的那个路径也通），还有我们自己挂进去的程序（node 可能就装在服务用户的家目录里）。 */
export const ownPaths = (id) => [...usersRoots().map((base) => path.posix.join(base, id)), ...boxPrograms().mounts.map((m) => m[2])];
/**
 * 服务用户家目录里真有的东西，除了通往 ways 的那几层：在里面一样都不该看见。own_way 认「我们自己挂进去的」，挂多了它看不出来；
 * 这一份不管挂了什么，照外面真有的来问。
 */
export function homeThings(ways, home = os.homedir()) {
  const J = path.posix.join, names = (dir) => { try { return readdirSync(dir); } catch { return []; } };
  if (!home || home === '/') return [];   // 没有自己的家目录
  return ['', '.local', '.local/share', '.config', '.cache'].flatMap((d) => names(J(home, d)).map((n) => J(home, d, n)))
    .filter((p) => !p.includes('\n') && !ways.some((w) => w === p || w.startsWith(p + '/'))).slice(0, 1000);
}
const SCRIPT = OWN_WAY + String.raw`
for f in $OUTSIDE; do [ -e "$f" ] && echo "bad file $f"; done
while IFS= read -r f; do [ -n "$f" ] && [ -e "$f" ] && echo "bad file $f"; done <<< "$HIDDEN"
for f in /etc/shadow /etc/passwd- /root /home /var/lib /var/log; do [ -e "$f" ] && ! own_way "$f" && echo "bad file $f"; done
cat /proc/[0-9]*/environ /proc/[0-9]*/cmdline 2>/dev/null | tr '\0' '\n' | grep -q '^BRIDGE_BOX_CANARY_' && echo "bad proc"
[ "$(sed -n 's/^CapEff:[[:space:]]*//p' /proc/self/status | tr -d 0)" = "" ] || echo "bad caps"
unshare -U true 2>/dev/null && echo "bad userns"
( : > "$ROOT/.bridge/probe" ) 2>/dev/null && echo "bad sysdir"
( : > /usr/probe ) 2>/dev/null && echo "bad usr"
( : > "$HOME/probe" ) 2>/dev/null && ( : > "$ROOT/probe" ) 2>/dev/null && ( : > /tmp/probe ) 2>/dev/null && echo "ok write"
(exec 3<>/dev/tcp/169.254.169.254/80) 2>/dev/null && echo "bad metadata"
exec 5<>"/dev/tcp/127.0.0.1/$DOOR_PORT" && printf 'GET %s HTTP/1.0\r\n\r\n' "$DOOR_PATH" >&5 && grep -q "$PASS" <&5 && echo "ok door"
echo "ok done"
`;
const WANT = ['write', 'door', 'done'];
const NAMES = {
  file: '沙箱内可读取外部文件', proc: '沙箱内可读取外部进程', caps: '沙箱内的进程持有特权', userns: '沙箱内仍可创建命名空间',
  sysdir: '沙箱内可修改服务器数据', usr: '沙箱内可修改系统程序', metadata: '沙箱内可访问云服务商元数据',
  write: '沙箱内无法写入成员目录', door: '沙箱内无法连接服务器', done: '自检未完成',
};

const PASS = randomBytes(12).toString('hex');
registerDoor('probe', (_req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(PASS); });

function explain(err) {
  const m = String(err || '');
  if (/setting up uid map|No permissions to create (a )?new namespace|creating new namespace|unshare.*not permitted/i.test(m)) return '系统禁止普通用户创建命名空间（Ubuntu 需添加 AppArmor 规则，容器需放宽限制），请参阅部署文档';
  return m.replace(/\s+/g, ' ').trim().slice(-240) || '原因不明';
}

async function runProbe() {
  const root = memberRoot(PROBE_ID);
  const mark = 'BRIDGE_BOX_CANARY_' + randomBytes(6).toString('hex');
  const file = path.join(runDir(), 'canary');
  writeFileSync(file, mark, { mode: 0o600 });
  const outside = spawn('/bin/sleep', ['30'], { stdio: 'ignore', env: { [mark]: '1' } });
  try {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    await ensureNet(PROBE_ID);
    const url = new URL(doorUrl(PROBE_ID, 'probe')), ways = ownPaths(PROBE_ID);
    const c = boxCommand(PROBE_ID, '/bin/bash', ['-c', SCRIPT], {
      probe: true, net: true,
      env: { ROOT: root, WAY: wayTo(...ways), HIDDEN: homeThings(ways).join('\n'), OUTSIDE: [file, CONFIG_PATH, SYSTEM_DIR].join(' '), DOOR_PORT: url.port, DOOR_PATH: url.pathname, PASS },
    });
    const { out, err, code } = await new Promise((resolve) => {
      const p = spawn(c.file, c.args, { cwd: c.cwd, env: c.env, stdio: ['ignore', 'pipe', 'pipe'] });
      let o = '', e = '';
      const timer = setTimeout(() => p.kill('SIGKILL'), 12_000);
      p.stdout.on('data', (d) => { o += d; });
      p.stderr.on('data', (d) => { e = (e + d).slice(-2000); });
      p.on('error', (x) => { e += x.message; });
      p.on('close', (n) => { clearTimeout(timer); resolve({ out: o, err: e, code: n }); });
    });
    const lines = out.split('\n').map((l) => l.trim()).filter(Boolean);
    const checks = [
      ...lines.filter((l) => l.startsWith('bad ')).map((l) => { const [, id, ...rest] = l.split(' '); return { id, ok: false, detail: NAMES[id] || id, at: rest.join(' ') }; }),
      ...WANT.map((id) => ({ id, ok: lines.includes('ok ' + id), detail: NAMES[id] })),
    ];
    return { checks, err: code === 0 ? '' : err };
  } finally {
    try { outside.kill('SIGKILL'); } catch {}
    rmSync(file, { force: true });
    stopNet(PROBE_ID);
    try { rmSync(root, { recursive: true, force: true }); } catch {}
  }
}

// 沙箱开起来之前，有命令行的成员能给系统文件多挂一个硬链接放在自己目录里，之后照样读得到。换一份新的，旧链接就断了
function breakHardLinks() {
  const files = [CONFIG_PATH, path.join(DATA_ROOT, 'member-accounts.key')];
  for (const dir of [SYSTEM_DIR, ...['claude-providers', 'studio-providers', 'secrets', 'connector', 'plugin-data', 'model-hub'].map((d) => path.join(DATA_ROOT, d))]) {
    try { for (const e of readdirSync(dir, { withFileTypes: true, recursive: true })) if (e.isFile()) files.push(path.join(e.parentPath, e.name)); } catch {}
  }
  let n = 0;
  for (const f of files) {
    try {
      if (!existsSync(f) || lstatSync(f).nlink < 2) continue;
      const tmp = `${f}.${process.pid}.relink`;
      copyFileSync(f, tmp);
      renameSync(tmp, f);
      n++;
    } catch (e) { console.error('[member-box] 断不开多余的硬链接：', f, e?.message || e); }
  }
  if (n) console.log(`[member-box] ${n} 个系统文件带着多余的硬链接，已换成新的一份`);
}

let running = null, reaped = false;
/** 跑一遍自检并更新状态（并发的几次合并成一次）。 */
export function checkBox() {
  running ||= (async () => {
    if (!boxWanted()) { setBoxState({ state: 'off' }); return boxState(); }
    if (process.platform !== 'linux') { setBoxState({ state: 'unsupported', reason: '成员沙箱仅支持 Linux' }); return boxState(); }
    const no = (reason, checks = []) => { setBoxState({ state: 'failed', reason, checks }); console.error('[member-box] 不可用：' + reason); return boxState(); };
    if (process.getuid() === 0) return no('服务以 root 身份运行，无法隔离成员的进程，请改用普通用户运行');
    const missing = NEEDS.filter(([bin]) => !program(bin)).map(([, pkg]) => pkg);
    if (missing.length) return no('缺少系统软件包：' + missing.join('、'));
    try {
      await ensureDoor();
      // 收上一条命留下的网络只在启动时做一次：记录里写的 PID 从第二次起就是这条命自己建的、成员正用着的
      if (!reaped) { reaped = true; for (const f of reapable()) reapLeftover(f); }
      breakHardLinks();
      const { checks, err } = await runProbe();
      const bad = checks.filter((c) => !c.ok);
      if (bad.length) return no(bad.map((c) => c.detail).join('、') + (err ? `（${explain(err)}）` : ''), checks);
      setBoxState({ state: 'ready', checks });
      console.log('[member-box] 自检通过，成员的进程将在各自的沙箱里运行');
    } catch (e) { return no(explain(e?.message || e)); }
    return boxState();
  })().finally(() => { running = null; });
  return running;
}

const RECHECK_MS = 6 * 3600_000, AGAIN_MS = 15_000;
/** 定期重跑自检。连着两次不过（隔 15 秒，排除一时的资源紧张）才停掉成员在跑的进程；第一次不过起，新的就不再起。 */
export function watchBox(onLost) {
  const timer = setInterval(async () => {
    if ((await checkBox()).state !== 'failed') return;
    await new Promise((r) => setTimeout(r, AGAIN_MS).unref());
    if ((await checkBox()).state === 'failed') onLost();
  }, RECHECK_MS);
  timer.unref?.();
}
