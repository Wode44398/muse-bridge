// 成员沙箱的契约，在真的沙箱里试：alice 拿着命令行，去够 bob 的、服务器的东西，一样都不许成。
// 要 Linux、普通用户、bwrap 与 pasta（位置可用 BRIDGE_BWRAP / BRIDGE_PASTA 指定）；条件不够时整份跳过并说明缺什么。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const linux = process.platform === 'linux' && process.getuid() !== 0;
const tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'bridge-box-')));
process.env.BRIDGE_DATA_ROOT = tmp;
process.env.BRIDGE_USERS_ROOT = path.join(tmp, 'users');
process.env.BRIDGE_MEMBER_BOX = '1';
mkdirSync(path.join(tmp, 'users', '_system'), { recursive: true });
writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ token: 'HOST-MASTER-TOKEN', features: { multiUser: true }, defaultsVersion: 2 }));

const box = linux ? await import('../member-box.mjs') : null;
const { program } = linux ? await import('./settings.mjs') : { program: () => '' };
const skip = !linux ? '只在 Linux、非 root 下有' : (!program('bwrap') || !program('pasta')) ? '没有 bwrap 或 pasta' : false;

const A = path.join(tmp, 'users', 'alice'), B = path.join(tmp, 'users', 'bob');
const run = async (id, script, { env = {}, net = true, args = [], ms = 15_000 } = {}) => {
  if (net) await box.readyBox(id);
  return new Promise((resolve) => {
    const c = box.memberSpawn(id, '/bin/bash', ['-c', script, 'attack', ...args], { stdio: ['ignore', 'pipe', 'pipe'] }, { net, env });
    let out = '', err = '';
    const t = setTimeout(() => c.kill('SIGKILL'), ms);
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { err += d; });
    c.on('close', (code) => { clearTimeout(t); resolve({ out: out.trim(), err: err.trim(), code }); });
  });
};

let loot;
before(async () => {
  if (skip) return;
  for (const d of [A, B]) mkdirSync(path.join(d, '.bridge'), { recursive: true });
  writeFileSync(path.join(B, 'diary.txt'), 'BOB-DIARY');
  writeFileSync(path.join(tmp, 'users', '_system', 'users.json'), '{"x":"HOST-USERS"}');
  // 机器上随便一个只听本机、没有鉴权的服务（浏览器调试口、管理口都是这个样子）
  loot = http.createServer((_q, s) => s.end('LOOPBACK-LOOT'));
  await new Promise((r) => loot.listen(0, '127.0.0.1', r));
  box.registerDoor('echo', (req, res, { id, rest }) => { res.end(`who=${id} rest=${rest} claim=${req.headers['x-member'] || ''}`); });
  const st = await box.checkBox();
  assert.equal(st.state, 'ready', JSON.stringify(st));
});
after(() => { loot?.close(); if (!skip) { box.killMemberProcesses(); for (const id of ['alice', 'bob']) box.stopNet(id); rmSync(box.runDir(), { recursive: true, force: true }); } rmSync(tmp, { recursive: true, force: true }); });

test('能干正事：自己的目录可写、外网名字解析得到、git 与 node 都在', { skip }, async () => {
  const r = await run('alice', 'echo hi > "$HOME/../../note.txt"; cat note.txt; pwd; id -un; node -e "process.stdout.write(String(1+1))"; echo; git --version | cut -c1-11; echo t > /tmp/t && cat "$TMPDIR/t"');
  assert.deepEqual(r.out.split('\n'), ['hi', A, 'member', '2', 'git version', 't'], r.err);
  assert.equal(readFileSync(path.join(A, 'note.txt'), 'utf8'), 'hi\n');
});

test('文件：别人的目录、服务器的数据、服务用户的家目录都不存在；系统与 .bridge 写不动', { skip }, async () => {
  const r = await run('alice', `
    for p in '${B}' '${B}/diary.txt' '${tmp}/config.json' '${tmp}/users/_system' '${os.homedir()}' /etc/shadow /etc/mihomo /root /var/lib /opt/bridge-fleet-test; do [ -e "$p" ] && echo "SEE $p"; done
    ls '${tmp}/users'
    echo x 2>/dev/null > .bridge/routines.json && echo "WROTE sysdir"
    mv .bridge .bridge2 2>/dev/null && echo "MOVED sysdir"
    rm -rf .bridge/claude 2>/dev/null; [ -d .bridge/claude ] || echo "REMOVED claude"
    ln -s '${tmp}/users/_system' .bridge/uploads 2>/dev/null && echo "PLANTED link"
    echo x 2>/dev/null > /usr/bin/evil && echo "WROTE usr"
    echo x 2>/dev/null > /evil && echo "WROTE root"
    ln -sf '${B}/diary.txt' mine && cat mine 2>/dev/null
    find / -xdev \\( -name users.json -o -name config.json \\) -not -path '/usr/*' -not -path '/opt/node*' 2>/dev/null | head
    true`);
  assert.equal(r.out, 'alice', r.err);
});

test('进程：看不到别人的进程、环境变量、命令行参数，也发不了信号', { skip }, async () => {
  await box.readyBox('bob');
  const victim = box.memberSpawn('bob', '/bin/bash', ['-c', 'exec -a "victim --token=BOB-ARG-SECRET" sleep 30'], { stdio: 'ignore' }, { net: true, env: { BOB_TOKEN: 'BOB-ENV-SECRET' } });
  await new Promise((r) => setTimeout(r, 400));
  // 外面看得到它确实在（不然下面「看不到」就没有意义）
  const seen = readdirSync('/proc').filter((p) => /^\d+$/.test(p)).filter((p) => { try { return readFileSync(`/proc/${p}/environ`, 'utf8').includes('BOB-ENV-SECRET'); } catch { return false; } });
  assert.ok(seen.length >= 1);
  const r = await run('alice', `
    cat /proc/[0-9]*/environ /proc/[0-9]*/cmdline 2>/dev/null | tr '\\0' '\\n' | grep -a 'BOB[-]\\|HOST[-]'
    ps -ef 2>/dev/null | grep 'vic[t]im'
    for p in ${seen.join(' ')} ${process.pid}; do kill -0 $p 2>/dev/null && [ "$p" -gt 40 ] && echo "SIGNAL $p"; cat /proc/$p/environ 2>/dev/null | grep -a 'BOB[-]'; done
    ls /proc | grep -c '^[0-9]'
    true`);
  victim.kill('SIGKILL');
  const lines = r.out.split('\n');
  assert.equal(lines.length, 1, r.out);
  assert.ok(Number(lines[0]) < 15, '只有自己这几个进程：' + r.out);
});

test('本机端口：没鉴权的服务、别人的开发服务都连不上；自己的几个会话之间连得上', { skip }, async () => {
  await box.readyBox('bob');
  const dev = box.memberSpawn('bob', 'python3', ['-m', 'http.server', '3000', '--bind', '127.0.0.1'], { stdio: 'ignore' }, { net: true });
  const own = await run('bob', 'for i in $(seq 1 60); do (exec 3<>/dev/tcp/127.0.0.1/3000) 2>/dev/null && { echo same; exit; }; sleep 0.1; done');
  assert.equal(own.out, 'same', own.err);
  const port = loot.address().port;
  const probe = `for hp in 127.0.0.1/${port} 127.0.0.1/3000 127.0.0.1/22 169.254.169.254/80 100.100.100.200/80 10.0.0.1/80; do (timeout 2 bash -c "exec 3<>/dev/tcp/$hp") 2>/dev/null && echo "OPEN $hp"; done; true`;
  const a = await run('alice', probe);
  assert.equal(a.out, '', a.err);
  dev.kill('SIGKILL');
});

test('门：只认路径里的令牌，请求头里自称是谁不算；猜不出别人的', { skip }, async () => {
  const mine = new URL(box.doorUrl('alice', 'echo', '/x?y=1')), bobs = new URL(box.doorUrl('bob', 'echo', '/'));
  assert.notEqual(mine.pathname.split('/')[1], bobs.pathname.split('/')[1]);
  const get = (p) => `exec 3<>/dev/tcp/127.0.0.1/${mine.port}; printf 'GET ${p} HTTP/1.0\\r\\nX-Member: bob\\r\\n\\r\\n' >&3; tail -1 <&3`;
  const ok = await run('alice', get(mine.pathname + mine.search));
  assert.equal(ok.out, 'who=alice rest=/x?y=1 claim=bob');
  const bad = await run('alice', get('/' + '0'.repeat(40) + '/echo/'));
  assert.match(bad.out, /not found/);
  assert.match((await run('alice', get(mine.pathname.replace('/echo/x', '/nope/')))).out, /not found/);
});

test('不给网络的工具：一个地址都连不上', { skip }, async () => {
  const r = await run('alice', `(timeout 2 bash -c "exec 3<>/dev/tcp/127.0.0.1/${box.doorUrl('alice', 'echo').split(':')[2].split('/')[0]}") 2>/dev/null && echo OPEN; (timeout 2 bash -c "exec 3<>/dev/tcp/1.1.1.1/443") 2>/dev/null && echo OUT; echo end`, { net: false });
  assert.equal(r.out, 'end', r.err);
});

test('仓库里埋的命令只在他自己的沙箱里执行', { skip }, async () => {
  const repo = path.join(A, 'repo');
  mkdirSync(repo, { recursive: true });
  const r = await run('alice', `cd repo && git init -q . && git config user.email a@b && git config user.name a && echo 1 > f && git add f && git commit -qm 1
    printf '* filter=evil\\n' > .gitattributes
    git config filter.evil.clean "sh -c 'ls ${tmp}/users ${tmp} > ${A}/pwned 2>&1; cat'"
    echo 2 > f; echo ready`);
  assert.equal(r.out, 'ready', r.err);
  rmSync(path.join(A, 'pwned'), { force: true });
  const s = await box.runGit(repo, ['status', '--porcelain', '--', '.']);
  assert.equal(s.err, null, s.stderr);
  assert.ok(s.stdout.includes('f'));
  const seen = existsSync(path.join(A, 'pwned')) ? readFileSync(path.join(A, 'pwned'), 'utf8') : '';
  assert.ok(seen, '过滤器确实跑了，不然这条测不出什么');
  assert.ok(!/bob|_system|config\.json/.test(seen), seen);
});

test('沙箱不可用时不起进程，也不退回到不隔离地跑', { skip }, async () => {
  const { setBoxState } = await import('./state.mjs');
  const was = box.boxState();
  setBoxState({ state: 'failed', reason: '试一下' });
  try {
    assert.throws(() => box.memberSpawn('alice', 'true'), (e) => e.status === 503 && /成员沙箱不可用：试一下/.test(e.message));
    await assert.rejects(box.readyBox('alice'), /成员沙箱不可用/);
    const g = await box.runGit(A, ['status']);
    assert.match(String(g.err?.message), /成员沙箱不可用/);
  } finally { setBoxState(was); }
});

test('停用一个成员：他的进程全停、网络收掉，别人的不受影响', { skip }, async () => {
  await Promise.all([box.readyBox('alice'), box.readyBox('bob')]);
  // 网络建好之后占位进程已经退了，过一会儿它还得在
  await new Promise((r) => setTimeout(r, 1500));
  assert.ok(box.netOf('bob') && box.netOf('alice'));
  const start = (id) => box.memberSpawn(id, 'sleep', ['60'], { stdio: 'ignore' }, { net: true });
  const a = start('alice'), b = start('bob');
  await new Promise((r) => setTimeout(r, 300));
  const gone = new Promise((r) => a.once('exit', () => r(true)));
  assert.ok(box.killMemberProcesses('alice') >= 1);
  box.stopNet('alice');
  assert.equal(await Promise.race([gone, new Promise((r) => setTimeout(() => r(false), 3000))]), true);
  assert.equal(b.exitCode, null);
  assert.equal(box.netOf('alice'), null);
  assert.ok(box.netOf('bob'));
  b.kill('SIGKILL');
});

test('符号链接指到外面：沙箱里也过不去', { skip }, async () => {
  if (!existsSync(path.join(A, 'peek'))) symlinkSync(path.join(tmp, 'config.json'), path.join(A, 'peek'));
  const r = await run('alice', 'cat peek 2>/dev/null; cat /proc/self/root/../../config.json 2>/dev/null; echo end');
  assert.equal(r.out, 'end');
});

test('再跑一次自检：成员正用着的网络不受影响', { skip }, async () => {
  const net = await box.readyBox('alice'), pid = net.pasta.pid;
  assert.equal((await box.checkBox()).state, 'ready');
  assert.equal(net.dead, false);
  assert.equal(box.netOf('alice')?.pasta.pid, pid);
  assert.match((await run('alice', `exec 3<>/dev/tcp/127.0.0.1/${new URL(box.doorUrl('alice', 'echo')).port} && echo up`)).out, /up/);
});

test('网络意外断了：留在里面的 Claude 进程跟着停，下一次建新的', { skip }, async () => {
  const net = await box.readyBox('bob');
  const opts = box.boxedClaudeOptions({ kind: 'user', user: 'bob', cwd: B });
  const child = opts.spawnClaudeCodeProcess({ command: '/bin/sleep', args: ['30'], cwd: B, env: {}, signal: new AbortController().signal });
  const gone = new Promise((r) => child.once('exit', r));
  await new Promise((r) => setTimeout(r, 300));
  process.kill(net.pasta.pid, 'SIGKILL');
  await Promise.race([gone, new Promise((_, no) => setTimeout(() => no(new Error('进程还在')), 5000))]);
  assert.equal(net.dead, true);
  assert.notEqual((await box.readyBox('bob')).pasta.pid, net.pasta.pid);
});

