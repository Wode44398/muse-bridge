// 图片子进程池：解码器崩掉、挂死、起不来都只影响那一张，不影响本进程，也不留下子进程。
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { createImagePool } from './image-pool.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-image-pool-'));
const pools = [];
const make = (options) => { const p = createImagePool(options); pools.push(p); return p; };
after(async () => {
  await Promise.all(pools.map((p) => p.close()));
  fs.rmSync(tmp, { recursive: true, force: true });
});

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(check, what) {
  for (let i = 0; i < 100; i++) { if (check()) return; await new Promise((r) => setTimeout(r, 50)); }
  assert.fail('等不到：' + what);
}
const picture = (width, height, format = 'jpeg') => sharp({ create: { width, height, channels: 3, background: '#336699' } })[format]().toBuffer();

// 假的解码子进程：input 是要它怎么表现
const fake = path.join(tmp, 'fake.mjs');
fs.writeFileSync(fake, `
let busy = 0;
process.send({ ready: true });
process.on('disconnect', () => process.exit());
process.on('message', async (t) => {
  if (t.input === 'crash') process.abort();
  if (t.input === 'hang') return;
  if (t.input === 'last') { process.send({ id: t.id, ok: true, result: {} }, () => process.exit(3)); return; }
  busy++;
  await new Promise((r) => setTimeout(r, 30));
  process.send({ id: t.id, ok: true, result: { busy, pid: process.pid } });
  busy--;
});`);

test('真解码：读尺寸、写文件、回 Buffer，步骤按给的次序做', async () => {
  const pool = make({ size: 2 });
  const file = path.join(tmp, '图 1.jpg'), out = path.join(tmp, 'out.webp');
  fs.writeFileSync(file, await picture(800, 400));
  assert.deepEqual(await pool.metadata(file), { width: 800, height: 400, orientation: undefined, hasAlpha: false });
  await pool.render(file, [['rotate'], ['resize', 100, 100, { fit: 'inside' }], ['webp', { quality: 70 }]], { file: out });
  assert.equal((await sharp(fs.readFileSync(out)).metadata()).width, 100);
  const cut = await pool.render(await picture(300, 200, 'png'), [['extract', { left: 0, top: 0, width: 60, height: 40 }], ['png']]);
  assert.ok(Buffer.isBuffer(cut));
  assert.equal((await sharp(cut).metadata()).width, 60);
  await assert.rejects(pool.render(file, [['toFile', path.join(tmp, 'x')]]), /不支持的图片步骤/);
});

test('一批坏图并发：每张都以 IMAGE_DECODE 收场，子进程一个没崩，之后的好图照常', async () => {
  const pool = make({ size: 3 });
  const good = await picture(400, 300);
  await pool.metadata(good);
  const jobs = Array.from({ length: 240 }, (_, i) => {
    const bad = i % 2 ? Buffer.alloc(200 + i, i) : good.subarray(0, 4 + i);
    return pool.render(bad, [['rotate'], ['resize', 32, 32], ['webp']]).then(() => 'ok', (e) => e.code);
  });
  const before = pool.pids();
  assert.equal(before.length, 3);
  assert.deepEqual([...new Set(await Promise.all(jobs))], ['IMAGE_DECODE']);
  assert.deepEqual(pool.pids(), before);
  assert.equal((await pool.metadata(good)).width, 400);
});

test('子进程崩了只丢那一张：排着的和后来的照常', async () => {
  const pool = make({ size: 1, worker: fake });
  const all = await Promise.allSettled(['a', 'crash', 'b', 'c'].map((x) => pool.metadata(x)));
  assert.deepEqual(all.map((r) => r.status), ['fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
  assert.equal(all[1].reason.code, 'IMAGE_CRASHED');
});

test('子进程不是因为手里这张死的：换一个新的重做，不算到好图头上', async () => {
  const pool = make({ size: 1, worker: fake });
  await pool.metadata('a');
  for (let i = 0; i < 5; i++) {
    process.kill(pool.pids()[0], 'SIGKILL');   // 闲着时被结束，主进程还没收到 exit 就派了活
    assert.ok((await pool.metadata('good')).pid);
  }
  const all = await Promise.allSettled(['last', 'good', 'last', 'good'].map((x) => pool.metadata(x)));
  assert.deepEqual(all.map((r) => r.status), Array(4).fill('fulfilled'));
  await assert.rejects(pool.metadata('crash'), { code: 'IMAGE_CRASHED' });

  const pair = make({ size: 2, worker: fake });
  for (let i = 0; i < 8; i++) {
    await Promise.all([pair.metadata('a'), pair.metadata('b')]);
    for (const pid of pair.pids()) process.kill(pid, 'SIGKILL');   // 闲着的一起被结束
    assert.ok((await pair.metadata('good')).pid);
  }
});

test('挂死的到时间就结束那个子进程，不占着名额', async () => {
  const pool = make({ size: 1, worker: fake, timeoutMs: 3000 });
  await pool.metadata('a');
  const [pid] = pool.pids();
  const hung = pool.metadata('hang'), next = pool.metadata('b');
  await assert.rejects(hung, { code: 'IMAGE_TIMEOUT' });
  assert.equal(alive(pid), false);
  assert.notEqual((await next).pid, pid);
});

test('同时进行的不超过上限，每个子进程手里最多一张；闲够时间全部退出', async () => {
  const pool = make({ size: 3, worker: fake, idleMs: 300 });
  let most = 0;
  const seen = await Promise.all(Array.from({ length: 24 }, () => pool.metadata('x').then((r) => { most = Math.max(most, pool.pids().length); return r; })));
  assert.equal(most, 3);
  assert.ok(seen.every((r) => r.busy === 1));
  await until(() => pool.pids().length === 0, '闲置的子进程退出');
  assert.ok([...new Set(seen.map((r) => r.pid))].every((pid) => !alive(pid)));
  assert.equal((await pool.metadata('x')).busy, 1);
});

test('子进程起不来：报 IMAGE_UNAVAILABLE，不和坏图混为一谈', async () => {
  const pool = make({ size: 2, execPath: path.join(tmp, 'no-such-node') });
  const all = await Promise.allSettled([1, 2, 3].map(() => pool.metadata('x')));
  assert.deepEqual(all.map((r) => r.reason?.code), Array(3).fill('IMAGE_UNAVAILABLE'));
  assert.equal(pool.pids().length, 0);
  const broken = make({ size: 1, worker: path.join(tmp, 'no-such-worker.mjs') });
  await assert.rejects(broken.metadata('x'), { code: 'IMAGE_UNAVAILABLE' });
});

test('图片库不在（没装，或正赶上更新依赖）：一批图只起几个进程，装好以后自己恢复', async () => {
  const installed = path.join(tmp, 'installed'), starts = path.join(tmp, 'starts'), worker = path.join(tmp, 'updating.mjs');
  fs.writeFileSync(worker, `import fs from 'node:fs';
fs.appendFileSync(${JSON.stringify(starts)}, 'x');
const ok = fs.existsSync(${JSON.stringify(installed)});
process.send({ ready: true });
process.on('disconnect', () => process.exit());
process.on('message', (t) => process.send(ok ? { id: t.id, ok, result: {} } : { id: t.id, ok, code: 'IMAGE_UNAVAILABLE', message: '没装' }));`);
  const pool = make({ size: 3, worker, retryMs: 400 });
  const early = await Promise.allSettled(Array.from({ length: 100 }, () => pool.metadata('x')));
  assert.deepEqual([...new Set(early.map((r) => r.reason?.code))], ['IMAGE_UNAVAILABLE']);
  assert.ok(fs.statSync(starts).size <= 3, `起了 ${fs.statSync(starts).size} 个`);
  fs.writeFileSync(installed, '');
  await assert.rejects(pool.metadata('x'), { code: 'IMAGE_UNAVAILABLE' }, '还没到再试的时候');
  await new Promise((r) => setTimeout(r, 450));
  assert.deepEqual(await pool.metadata('x'), {});
});

test('只是后起的子进程载入不了：先前起来的照常干活，不受连累', async () => {
  const worker = path.join(tmp, 'second.mjs'), first = path.join(tmp, 'first');
  fs.writeFileSync(worker, `import fs from 'node:fs';
let ok = true; try { fs.writeFileSync(${JSON.stringify(first)}, '', { flag: 'wx' }); } catch { ok = false; }
process.send({ ready: true });
process.on('disconnect', () => process.exit());
process.on('message', (t) => setTimeout(() => process.send(ok ? { id: t.id, ok, result: {} } : { id: t.id, ok, code: 'IMAGE_UNAVAILABLE', message: '没装' }), ok ? 150 : 0));`);
  const pool = make({ size: 2, worker });
  await pool.metadata('x');
  const all = await Promise.allSettled(Array.from({ length: 6 }, () => pool.metadata('x')));
  assert.deepEqual(all.map((r) => r.status).sort(), [...Array(5).fill('fulfilled'), 'rejected'], '只有派给坏的那一张没做成');
});

test('名额满、唯一的子进程正在闲置退出：排在后面的任务也等得到结果', () => {
  const script = path.join(tmp, 'idle.mjs');
  const url = new URL('./image-pool.mjs', import.meta.url).href;
  fs.writeFileSync(script, `const { createImagePool } = await import(${JSON.stringify(url)});
const pool = createImagePool({ size: 1, worker: ${JSON.stringify(fake)}, idleMs: 20 });
for (let i = 0; i < 10; i++) { await pool.metadata('x'); const t = performance.now(); while (performance.now() - t < 25); await new Promise((r) => setTimeout(r, 0)); }
console.log('done');`);
  const r = spawnSync(process.execPath, [script], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(r.stdout.trim(), 'done', `退出码 ${r.status} ${r.stderr}`);
});

test('闲着的子进程不拖住主进程退出；主进程一走子进程跟着走', async () => {
  const script = path.join(tmp, 'main.mjs');
  const url = pathToFileURL(fileURLToPath(new URL('./image-pool.mjs', import.meta.url))).href;
  fs.writeFileSync(script, `const { createImagePool } = await import(${JSON.stringify(url)});
const pool = createImagePool({ size: 1, worker: process.argv[2], idleMs: 600000 });
await pool.metadata('x').catch(() => {}); console.log(pool.pids()[0]); if (process.argv[3]) { pool.metadata('hang'); process.kill(process.pid, 'SIGKILL'); }`);
  const real = fileURLToPath(new URL('./image-pool/worker.mjs', import.meta.url));
  for (const [worker, abrupt] of [[fake, ''], [fake, '1'], [real, ''], [real, '1']]) {
    const r = spawnSync(process.execPath, [script, worker, abrupt], { encoding: 'utf8', timeout: 20_000 });
    if (!abrupt) assert.equal(r.status, 0, r.stderr);
    const pid = Number(r.stdout.trim());
    assert.ok(pid > 0, r.stderr);
    await until(() => !alive(pid), '子进程跟着主进程退出');
  }
});

test('服务端代码都经这里解码：没有别处直接引 sharp', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const direct = [];
  for (const dir of ['src', 'modules', 'harness/server']) {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true, recursive: true })) {
      const file = path.join(entry.parentPath, entry.name);
      const rel = path.relative(root, file).split(path.sep).join('/');
      if (!entry.isFile() || !/\.(mjs|cjs|js|ts)$/.test(rel) || /\.test\.\w+$|(^|\/)node_modules\//.test(rel)) continue;
      if (/(?:\bfrom|\bimport|[(=])\s*['"]sharp['"]/.test(fs.readFileSync(file, 'utf8'))) direct.push(rel);
    }
  }
  assert.deepEqual(direct, ['src/runtime/image-pool/worker.mjs']);
});
