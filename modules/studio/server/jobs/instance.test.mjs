// 几个服务进程共用一份数据：排着的任务只提交一次，谁也不动别人正在管的，原来的进程没了才接手。
// 真的起子进程（同一个文件带 child 参数），上游是假的：每次提交往 sent.log 追加一行，由测试决定何时出结果。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
// 等到上游至少收到这些，再多等一会儿看有没有多出来的
async function settled(w, want) {
  for (const t = Date.now(); w.sent().length < want.length && Date.now() - t < 8000;) await wait(20);
  await wait(200);
  assert.deepEqual(w.sent(), want);
}

if (process.argv[2] === 'child') await child(process.env.BRIDGE_DATA_ROOT);
else suite();

async function child(root) {
  await (await import('@bridge/core/modules/registry.mjs')).loadModules();
  const jobs = await import('../jobs.mjs');
  const { _beatForTests } = await import('./instance.mjs');
  const { adapterFor } = await import('../adapters/index.mjs');
  const P = await import('../providers.mjs');
  const admin = (await import('@bridge/core/runtime/identity.mjs')).contextFor({ kind: 'admin' });
  const held = new Map();
  adapterFor('openai').run = (req) => new Promise((ok) => { appendFileSync(path.join(root, 'sent.log'), req.prompt + '\n'); held.set(req.prompt, () => ok({ assets: [{ bytes: PNG, mime: 'image/png' }] })); });
  const list = () => Object.fromEntries(jobs.listJobs('admin').jobs.map((j) => [j.prompt, j.state + (j.queue ? j.queue.position : '')]));
  const ops = {
    service: () => P.createProvider({ dialect: 'openai', preset: 'openai-compat', name: '假上游', baseUrl: 'http://8.8.8.8/v1', apiKey: 'k-test-0001', retries: 0, models: [{ id: 'img', kind: 'image' }] }, 'admin').id,
    start: ({ prompt, svc }) => jobs.startJob(admin, { kind: 'image', key: svc + '/img', prompt }).job.id,
    boot: (production) => { jobs.resumeInterrupted({ production }); return list(); },
    list,
    beat: (n) => { for (let i = 0; i < n; i++) _beatForTests(); return list(); },
    finish: async (prompt) => { held.get(prompt)(); await wait(); return list(); },
    cancel: (id) => jobs.cancelJob('admin', id).state,
    job: (id) => jobs.getJob('admin', id),
  };
  process.on('message', async ({ op, arg, n }) => {
    try { process.send({ n, value: await ops[op](arg) }); } catch (e) { process.send({ n, error: e.message, status: e.status }); }
  });
  process.send({ ready: true });
}

function suite() {
  const roots = [], alive = new Set();
  after(() => { for (const p of alive) p.kill(); for (const r of roots) try { rmSync(r, { recursive: true, force: true }); } catch {} });
  function world(limits, copyOf) {
    const root = mkdtempSync(path.join(os.tmpdir(), 'studio-instance-')), env = { ...process.env };
    roots.push(root);
    delete env.NODE_TEST_CONTEXT;
    if (copyOf) cpSync(copyOf, root, { recursive: true });
    mkdirSync(path.join(root, 'vault'), { recursive: true });
    writeFileSync(path.join(root, 'config.json'), JSON.stringify({ token: 'x'.repeat(32), vaultPath: path.join(root, 'vault'), usersRoot: path.join(root, 'users'), studioHost: { maxQueued: 20, ...limits } }));
    Object.assign(env, { BRIDGE_DATA_ROOT: root, BRIDGE_USERS_ROOT: path.join(root, 'users'), BRIDGE_CLAUDE_IN_CHROME: '0', BRIDGE_NO_AUTH: '', BRIDGE_VERTEX_RELAY: '', BRIDGE_MODULES_SKIP: 'codex,dimensio,agy' });
    return {
      root,
      sent: () => (existsSync(path.join(root, 'sent.log')) ? readFileSync(path.join(root, 'sent.log'), 'utf8').trim().split('\n').sort() : []),
      disk: () => JSON.parse(readFileSync(path.join(root, 'studio-providers', 'jobs.json'), 'utf8')).jobs.map((j) => j.prompt).sort(),
      claim: (id) => { const d = path.join(root, 'studio-providers', 'running', 'claims'); mkdirSync(d, { recursive: true }); writeFileSync(path.join(d, id), ''); },
      async server() {
        const p = fork(fileURLToPath(import.meta.url), ['child'], { env, execArgv: ['--import', new URL('../../../../src/modules/register.mjs', import.meta.url).href], silent: true });
        alive.add(p);
        const waiting = new Map();
        let n = 0, log = '';
        p.stderr.on('data', (d) => { log += d; });
        await new Promise((ok, no) => {
          p.on('message', (m) => { if (m.ready) return ok(); const w = waiting.get(m.n); waiting.delete(m.n); if (m.error) w.no(Object.assign(new Error(m.error), { status: m.status })); else w.ok(m.value); });
          p.once('exit', () => no(new Error('子进程没起来：' + log)));
        });
        const call = (op, arg) => new Promise((ok, no) => { waiting.set(++n, { ok, no }); p.send({ op, arg, n }); });
        call.kill = () => new Promise((ok) => { alive.delete(p); p.once('exit', ok); p.kill('SIGKILL'); });
        return call;
      },
    };
  }
  /** 正式服务 A：a、b 在跑，c、d 在排队。 */
  async function busy() {
    const w = world({ maxActive: 2 }), A = await w.server(), svc = await A('service'), ids = {};
    await A('boot', true);
    for (const prompt of ['a', 'b', 'c', 'd']) ids[prompt] = await A('start', { prompt, svc });
    await settled(w, ['a', 'b']);
    return { w, A, svc, ids };
  }

  test('第二个服务进程只看不接手：打开创作页、过多久都不提交；原来的照常跑完，每条只提交一次', { timeout: 60_000 }, async () => {
    const { w, A, svc, ids } = await busy();
    // 一个是调试实例，一个是没抢到端口又没退出的第二份正式服务
    const D = await w.server(), Z = await w.server();
    const same = { a: 'running', b: 'running', c: 'queued', d: 'queued' };
    assert.deepEqual([await D('boot', false), await Z('boot', true)], [same, same]);
    for (let i = 0; i < 8; i++) { await A('beat', 1); await D('beat', 1); await Z('beat', 1); await wait(20); }
    assert.deepEqual([await D('list'), await Z('list')], [same, same]);
    assert.deepEqual(w.sent(), ['a', 'b']);
    await assert.rejects(D('cancel', ids.c), (e) => e.status === 409 && /另一个服务进程/.test(e.message));
    // 它自己发起的照常能跑；两边轮流写盘，谁也不把谁的任务盖掉
    await D('start', { prompt: 'e', svc });
    await settled(w, ['a', 'b', 'e']);
    await A('finish', 'a');
    await settled(w, ['a', 'b', 'c', 'e']);
    assert.deepEqual(w.disk(), ['a', 'b', 'c', 'd', 'e'], '写回前先并上别的进程刚记下的');
    await D('finish', 'e');
    assert.deepEqual(await A('list'), { a: 'done', b: 'running', c: 'running', d: 'queued1', e: 'done' });
    await A('finish', 'b');
    await settled(w, ['a', 'b', 'c', 'd', 'e']);
    for (const p of ['c', 'd']) await A('finish', p);
    const done = { a: 'done', b: 'done', c: 'done', d: 'done', e: 'done' };
    assert.deepEqual([await A('list'), await D('list'), await Z('list')], [done, done, done]);
    assert.deepEqual(w.sent(), ['a', 'b', 'c', 'd', 'e']);
    await Promise.all([A.kill(), D.kill(), Z.kill()]);
  });

  test('正式服务没了：两个新进程一起接手，排着的也只提交一次；在跑的报中断', { timeout: 60_000 }, async () => {
    const { w, A } = await busy();
    const [B, C] = await Promise.all([w.server(), w.server()]);
    await A.kill();
    await Promise.all([B('boot', true), C('boot', true)]);
    await settled(w, ['a', 'b', 'c', 'd']);
    for (const S of [B, C]) for (const p of ['c', 'd']) await S('finish', p).catch(() => {});
    assert.deepEqual(await B('beat', 1), { a: 'error', b: 'error', c: 'done', d: 'done' });
    assert.deepEqual(w.sent(), ['a', 'b', 'c', 'd']);
    await Promise.all([B.kill(), C.kill()]);
  });

  test('只剩调试实例：等确认正式服务不会回来了才接手', { timeout: 60_000 }, async () => {
    const { w, A } = await busy();
    const D = await w.server();
    await D('boot', false);
    await A.kill();
    assert.deepEqual(await D('beat', 5), { a: 'running', b: 'running', c: 'queued', d: 'queued' });
    await settled(w, ['a', 'b']);
    await D('beat', 2);
    await settled(w, ['a', 'b', 'c', 'd']);
    await D.kill();
  });

  test('数据目录复制一份另起服务：排着的不在那边再提交一遍，在跑的也不重发；原来的照常跑完', { timeout: 60_000 }, async () => {
    for (const production of [true, false]) {
      const { w, A } = await busy();
      const copy = world({ maxActive: 2 }, w.root), S = await copy.server();
      await S('boot', production);
      // 原来那个进程的标记在副本里不再续期，过一会儿就会被当成没了
      const seen = await S('beat', 8);
      assert.deepEqual([seen.a, seen.b, seen.c, seen.d], ['error', 'error', 'error', 'error']);
      await settled(copy, ['a', 'b']);   // 这两行是复制过来的
      await A('finish', 'a'); await A('finish', 'b');
      await settled(w, ['a', 'b', 'c', 'd']);
      await Promise.all([A.kill(), S.kill()]);
    }
  });

  for (const how of ['换掉整个目录', '先清空目录里的内容再拷回去']) test('用备份还原回原处（' + how + '）：备份里排着的可能早就提交过，不再提交，说明原因', { timeout: 60_000 }, async () => {
    const { w, A, ids } = await busy();
    const live = path.join(w.root, 'studio-providers'), backup = path.join(w.root, 'backup');
    cpSync(live, backup, { recursive: true });
    await A('finish', 'a'); await A('finish', 'b');
    await settled(w, ['a', 'b', 'c', 'd']);
    await A.kill();
    if (how === '换掉整个目录') renameSync(live, live + '-old');
    else for (const n of readdirSync(live)) rmSync(path.join(live, n), { recursive: true });
    cpSync(backup, live, { recursive: true });
    const B = await w.server();
    await B('boot', true); await B('beat', 8);
    await settled(w, ['a', 'b', 'c', 'd']);
    const c = await B('job', ids.c);
    assert.deepEqual([c.state, c.error], ['error', '数据目录已移动或复制，为避免重复计费，排队任务未开始']);
    await B.kill();
  });

  test('提交权已被别的进程占下：不提交，说明原因', { timeout: 60_000 }, async () => {
    const { w, A, ids } = await busy();
    w.claim(ids.c);
    await A('finish', 'a');
    const j = await A('job', ids.c);
    assert.equal(j.state, 'error');
    assert.match(j.error, /可能已由另一个服务进程提交/);
    await settled(w, ['a', 'b', 'd']);
    await A.kill();
  });
}
