import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createStore } from './store.mjs';
import { runExecutor, commitMessage } from './executor.mjs';

// 假的外界：main 是一条提交链，主目录里的包是一张表；每个动作记进 calls，测试按需替换某个动作
function fakeWorld(over = {}) {
  const w = {
    chain: ['c0', 'f1', 'f2'], codeAt: { c0: 989, f1: 989, f2: 989 }, disk: null,
    apks: [{ code: 989, file: 'main/989.apk' }], sha: { 'main/989.apk': 'old' },
    wtHead: null, reflog: 0, n: 0, calls: [], t: Date.parse('2026-12-20T10:00:00Z'),
  };
  const tip = () => w.chain[w.chain.length - 1];
  const env = {
    now: () => new Date((w.t += 1000)),
    sleep: async (ms) => { w.calls.push(['sleep', ms]); w.t += ms; },
    startTime: () => 'T0',
    killIfSame: (pid) => { w.calls.push(['kill', pid]); return 'killed'; },
    mainTip: () => tip(),
    mainBranchCheckedOut: () => true,
    mainCodes: (ref) => { const head = w.codeAt[ref && ref !== 'refs/heads/main' ? ref : tip()]; return { head, disk: w.disk ?? w.codeAt[tip()] }; },
    isAncestor: (a, b) => { const i = w.chain.indexOf(a), j = w.chain.indexOf(b === 'refs/heads/main' ? tip() : b); return i >= 0 && j >= 0 && i <= j; },
    prepareWorktree: (c) => { w.wtHead = c; w.reflog++; w.calls.push(['prepare', c]); },
    snapshot: () => ({ head: w.wtHead, reflog: `r${w.reflog}`, dirty: '' }),
    bump: (a) => {
      w.calls.push(['bump', a.expect, a.title, a.notes]);
      const cur = w.codeAt[w.wtHead];
      if (a.expect !== cur) return { ok: false, mismatch: true, out: `versions.mjs 现在是 ${cur}，不是 --expect 的 ${a.expect}` };
      w.pending = cur + 1;
      return { ok: true, code: cur + 1, name: `11.${cur + 1 - 913}`, out: 'ok' };
    },
    commitBump: ({ message }) => {
      const sha = `bump${++w.n}`;
      w.codeAt[sha] = w.pending; w.wtHead = sha; w.reflog++; w.lastMessage = message;
      w.calls.push(['commit', sha]);
      return { ok: true, sha, files: ['src/config/versions.mjs', 'src/config/changelog.json'] };
    },
    ffMain: (sha) => { w.calls.push(['ff', sha]); w.chain.push(sha); return { ok: true }; },
    buildApk: async ({ code, onSpawn }) => { onSpawn?.(4242); w.calls.push(['build', code, w.wtHead]); return { ok: true, apk: `wt/${code}.apk`, sha256: `sha${code}` }; },
    reapGradle: () => [],
    buildWeb: async () => { w.calls.push(['web']); return { ok: true }; },
    mainApks: () => w.apks.slice(),
    carrierContains: (code) => { w.calls.push(['carrier', code]); return w.carrier || { ok: true, via: `bump-of-${code}` }; },
    sha256: async (f) => w.sha[f] || f,
    copyApkVersioned: (code, src) => { w.apks.push({ code, file: `main/${code}.apk` }); w.sha[`main/${code}.apk`] = `sha${code}`; w.calls.push(['copyApk', code, src]); },
    copyApkGeneric: (src) => { w.calls.push(['copyGeneric', src]); },
    copyWeb: () => { w.calls.push(['copyWeb']); return { ok: true, out: '' }; },
    scheduleRestart: (code) => { w.calls.push(['restart', code]); return { ok: true, scheduled: `BridgeRestart${code}`, waiting: '' }; },
    noteRestart: (code, text) => { w.calls.push(['note', code, text]); },
    liveCode: async () => 0,
  };
  for (const [k, f] of Object.entries(over)) { const orig = env[k]; env[k] = (...a) => f(w, orig, ...a); }
  return { w, env, names: () => w.calls.map((c) => c[0]) };
}

const okLock = () => ({ acquire: () => ({ ok: true }), release() {}, holder: () => null });

function withStore(fn) {
  return async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'release-exec-'));
    try { await fn(createStore(dir)); } finally { rmSync(dir, { recursive: true, force: true }); }
  };
}

function enqueue(store, commit, title, notes, extra = {}) {
  const t = { id: store.newId('r'), createdAt: new Date().toISOString(), state: 'queued', commit, title, notes, ...extra };
  store.saveTicket(t);
  return t;
}

test('两条请求合成一版：升一个号、出一包、拷一次、排一次重启', withStore(async (store) => {
  const a = enqueue(store, 'f1', 'Codex 下一句输入建议', '① 按 Tab 接受；② 可关闭');
  const b = enqueue(store, 'f2', '修复账号重复显示', '同一账号只显示一次');
  const { w, env } = fakeWorld();
  const r = await runExecutor({ env, store, lock: okLock() });
  assert.equal(r.batches, 1);
  const bumps = w.calls.filter((c) => c[0] === 'bump');
  assert.equal(bumps.length, 1);
  assert.deepEqual(bumps[0], ['bump', 989, 'Codex 下一句输入建议、修复账号重复显示', '① 按 Tab 接受；② 可关闭；③ 同一账号只显示一次。']);
  assert.deepEqual(w.calls.filter((c) => c[0] === 'build'), [['build', 990, 'bump1']]);
  assert.deepEqual(w.calls.filter((c) => c[0] === 'restart'), [['restart', 990]]);
  // 顺序：升号 → 快进 → 出包 → 网页端 → 拷 apk → 拷网页端 → 排重启
  const order = w.calls.map((c) => c[0]).filter((n) => ['bump', 'ff', 'build', 'web', 'copyApk', 'copyGeneric', 'copyWeb', 'restart'].includes(n));
  assert.deepEqual(order, ['bump', 'ff', 'build', 'web', 'copyApk', 'copyGeneric', 'copyWeb', 'restart']);
  for (const t of [a, b]) assert.equal(store.getTicket(t.id).state, 'shipped');
  const batch = store.listBatches()[0];
  assert.equal(batch.status, 'done');
  assert.equal(batch.code, 990);
  assert.match(w.lastMessage, /^v11\.77 \/ 990：Codex 下一句输入建议、修复账号重复显示\n/);
}));

test('提交说明列出每条请求', () => {
  const m = commitMessage({ id: 'b1', name: '11.77', code: 990, title: 'T' }, [{ id: 'r1', commit: 'abcdef1234', title: 'A' }]);
  assert.equal(m, 'v11.77 / 990：T\n\n发版队列 b1 合并 1 条请求：\n- r1 abcdef12 A\n');
});

test('快进 main 时别人刚提交了：按新的 main 重新升号', withStore(async (store) => {
  enqueue(store, 'f1', 'A', '甲');
  let first = true;
  const { w, env } = fakeWorld({
    ffMain: (w, orig, sha) => {
      if (first) { first = false; w.chain.push('other'); w.codeAt.other = 990; return { ok: false, reason: 'not-ff', out: 'Not possible to fast-forward' }; }
      return orig(sha);
    },
  });
  await runExecutor({ env, store, lock: okLock() });
  assert.deepEqual(w.calls.filter((c) => c[0] === 'bump').map((c) => c[1]), [989, 990]);
  assert.deepEqual(w.calls.filter((c) => c[0] === 'build'), [['build', 991, 'bump2']]);
  assert.equal(store.listBatches()[0].status, 'done');
}));

test('主目录 versions.mjs 有没提交的升号：等一会再看，期间不升号', withStore(async (store) => {
  enqueue(store, 'f1', 'A', '甲');
  let checks = 0;
  const { w, env } = fakeWorld({ mainCodes: (w, orig, ref) => { const r = orig(ref); return ++checks === 1 ? { ...r, disk: 990 } : r; } });
  await runExecutor({ env, store, lock: okLock() });
  const names = w.calls.map((c) => c[0]);
  assert.ok(names.indexOf('sleep') < names.indexOf('bump'));
  assert.equal(store.listBatches()[0].status, 'done');
}));

test('升号脚本报别的错：整版失败、明确记下，不出包', withStore(async (store) => {
  const t = enqueue(store, 'f1', 'A', '甲');
  const { w, env } = fakeWorld({ bump: () => ({ ok: false, mismatch: false, out: '升号前两边就对不上，先跑 --adopt' }) });
  await runExecutor({ env, store, lock: okLock() });
  const b = store.listBatches()[0];
  assert.equal(b.status, 'failed');
  assert.equal(b.error.phase, 'bump');
  assert.match(b.error.message, /--adopt/);
  assert.equal(store.getTicket(t.id).state, 'failed');
  assert.ok(!w.calls.some((c) => c[0] === 'build'));
}));

test('出包失败：记成失败；下次执行者启动（队列空）就地重出同一号，成功后照常拷包排重启', withStore(async (store) => {
  const t = enqueue(store, 'f1', 'A', '甲');
  const fail = fakeWorld({ buildApk: async () => ({ ok: false, why: 'build-apk.ps1 退出码 1' }) });
  await runExecutor({ env: fail.env, store, lock: okLock() });
  let b = store.listBatches()[0];
  assert.equal(b.status, 'failed');
  assert.equal(b.error.phase, 'build');
  assert.equal(b.phase, 'bumped');
  assert.equal(store.getTicket(t.id).state, 'failed');
  assert.ok(!fail.w.calls.some((c) => c[0] === 'copyApk'));

  // 第二个执行者：同一个 main（升号提交已在里面）
  const ok = fakeWorld();
  ok.w.chain = fail.w.chain; ok.w.codeAt = fail.w.codeAt;
  const r = await runExecutor({ env: ok.env, store, lock: okLock() });
  assert.equal(r.batches, 0);
  assert.ok(!ok.w.calls.some((c) => c[0] === 'bump'), '续跑不再升号');
  assert.deepEqual(ok.w.calls.filter((c) => c[0] === 'build'), [['build', 990, 'bump1']]);
  b = store.listBatches()[0];
  assert.equal(b.status, 'done');
  assert.equal(b.attempts.build, 2);
  assert.equal(store.getTicket(t.id).state, 'shipped');
}));

test('出包失败两次就不再自动重出', withStore(async (store) => {
  enqueue(store, 'f1', 'A', '甲');
  const bad = () => fakeWorld({ buildApk: async () => ({ ok: false, why: '坏了' }) });
  const one = bad();
  await runExecutor({ env: one.env, store, lock: okLock() });
  const two = bad(); two.w.chain = one.w.chain; two.w.codeAt = one.w.codeAt;
  await runExecutor({ env: two.env, store, lock: okLock() });
  const three = bad(); three.w.chain = one.w.chain; three.w.codeAt = one.w.codeAt;
  await runExecutor({ env: three.env, store, lock: okLock() });
  assert.equal(three.w.calls.filter((c) => c[0] === 'build').length, 0);
  assert.equal(store.listBatches()[0].gaveUp, true);
}));

test('出包失败后又来新请求：旧的并进下一版，一次出完，两条都算这一版', withStore(async (store) => {
  const a = enqueue(store, 'f1', 'A 功能', '甲');
  const fail = fakeWorld({ buildApk: async () => ({ ok: false, why: '坏了' }) });
  await runExecutor({ env: fail.env, store, lock: okLock() });
  const b = enqueue(store, 'f2', 'B 功能', '乙');
  const ok = fakeWorld();
  ok.w.chain = fail.w.chain; ok.w.codeAt = fail.w.codeAt;
  await runExecutor({ env: ok.env, store, lock: okLock() });
  const [old, next] = store.listBatches();
  assert.equal(old.status, 'superseded');
  assert.equal(old.supersededBy.folded, true);
  assert.equal(next.status, 'done');
  assert.equal(next.code, 991);
  assert.deepEqual(next.tickets, [a.id, b.id]);
  assert.equal(next.title, 'A 功能、B 功能');
  assert.equal(ok.w.calls.filter((c) => c[0] === 'build').length, 1);
  assert.equal(store.getTicket(a.id).state, 'shipped');
}));

test('出包期间出包工作树被外力切走：这一包作废，不拷', withStore(async (store) => {
  enqueue(store, 'f1', 'A', '甲');
  const { w, env } = fakeWorld({ buildApk: async (w, orig, a) => { const r = await orig(a); w.reflog++; w.wtHead = 'someone-else'; return r; } });
  await runExecutor({ env, store, lock: okLock() });
  const b = store.listBatches()[0];
  assert.equal(b.status, 'failed');
  assert.equal(b.error.phase, 'tamper');
  assert.ok(!w.calls.some((c) => c[0] === 'copyApk' || c[0] === 'restart'));
}));

test('拷包前主目录已有更高号：不拷、不另排重启，记成被带上，写重启日志 note', withStore(async (store) => {
  const t = enqueue(store, 'f1', 'A', '甲');
  const { w, env } = fakeWorld({ buildWeb: async (w) => { w.apks.push({ code: 991, file: 'main/991.apk' }); return { ok: true }; } });
  await runExecutor({ env, store, lock: okLock() });
  const b = store.listBatches()[0];
  assert.equal(b.status, 'superseded');
  assert.equal(b.supersededBy.code, 991);
  assert.ok(!w.calls.some((c) => ['copyApk', 'copyGeneric', 'copyWeb', 'restart'].includes(c[0])));
  assert.ok(w.calls.some((c) => c[0] === 'note' && c[1] === 990));
  assert.equal(store.getTicket(t.id).state, 'carried');
}));

test('拷完带号的包后才冒出更高号：通用名的包和网页端都不再拷', withStore(async (store) => {
  enqueue(store, 'f1', 'A', '甲');
  const { w, env } = fakeWorld({ copyApkVersioned: (w, orig, code, src) => { orig(code, src); w.apks.push({ code: 991, file: 'main/991.apk' }); } });
  await runExecutor({ env, store, lock: okLock() });
  assert.ok(w.calls.some((c) => c[0] === 'copyApk'));
  assert.ok(!w.calls.some((c) => ['copyGeneric', 'copyWeb', 'restart'].includes(c[0])));
  assert.equal(store.listBatches()[0].status, 'superseded');
}));

test('出好之前别的会话手工出了同一号：不盖它', withStore(async (store) => {
  enqueue(store, 'f1', 'A', '甲');
  const { w, env } = fakeWorld({ buildWeb: async (w) => { w.apks.push({ code: 990, file: 'main/990.apk' }); w.sha['main/990.apk'] = 'theirs'; return { ok: true }; } });
  await runExecutor({ env, store, lock: okLock() });
  assert.ok(!w.calls.some((c) => c[0] === 'copyApk'));
  assert.equal(store.listBatches()[0].status, 'superseded');
}));

test('执行者在升号提交进 main 之后被杀：下一个执行者先收掉残留的出包进程，再接着出包，不重复升号', withStore(async (store) => {
  const t = enqueue(store, 'f1', 'A', '甲');
  const { w, env } = fakeWorld();
  w.chain.push('bump9'); w.codeAt.bump9 = 990;
  store.saveBatch({ id: 'b0', createdAt: '2026-12-20T09:00:00Z', status: 'running', phase: 'merging', code: 990, name: '11.77', bumpCommit: 'bump9',
    tickets: [t.id], commits: ['f1'], title: 'A', notes: '甲', attempts: { bump: 1, build: 0, web: 0, deploy: 0, restart: 0 }, child: { step: 'build', pid: 777, pidStart: 'x' } });
  store.saveTicket({ ...store.getTicket(t.id), state: 'batched', batchId: 'b0' });
  await runExecutor({ env, store, lock: okLock() });
  assert.deepEqual(w.calls.find((c) => c[0] === 'kill'), ['kill', 777]);
  assert.ok(!w.calls.some((c) => c[0] === 'bump'));
  assert.deepEqual(w.calls.filter((c) => c[0] === 'build'), [['build', 990, 'bump9']]);
  assert.equal(store.getBatch('b0').status, 'done');
}));

test('执行者在升号提交进 main 之前被杀：请求放回队列重来', withStore(async (store) => {
  const t = enqueue(store, 'f1', 'A', '甲');
  store.saveBatch({ id: 'b0', createdAt: '2026-12-20T09:00:00Z', status: 'running', phase: 'merging', code: 990, bumpCommit: 'lost',
    tickets: [t.id], commits: ['f1'], title: 'A', notes: '甲', attempts: { bump: 1 } });
  store.saveTicket({ ...store.getTicket(t.id), state: 'batched', batchId: 'b0' });
  const { w, env } = fakeWorld();
  await runExecutor({ env, store, lock: okLock() });
  assert.equal(store.getBatch('b0').status, 'abandoned');
  assert.equal(w.calls.filter((c) => c[0] === 'bump').length, 1);
  assert.equal(store.getTicket(t.id).state, 'shipped');
}));

test('已有执行者持锁：这次不接手，什么都不做', withStore(async (store) => {
  enqueue(store, 'f1', 'A', '甲');
  const { w, env } = fakeWorld();
  const r = await runExecutor({ env, store, lock: { acquire: () => ({ ok: false, holder: { pid: 1 } }), release() {}, holder: () => ({ pid: 1 }) } });
  assert.equal(r.held, true);
  assert.equal(w.calls.length, 0);
}));

test('执行者处理期间新来的请求留给下一版', withStore(async (store) => {
  enqueue(store, 'f1', 'A', '甲');
  let added = false;
  const { w, env } = fakeWorld({
    buildApk: async (w, orig, a) => { if (!added) { added = true; enqueue(store, 'f2', 'B', '乙'); } return orig(a); },
  });
  const r = await runExecutor({ env, store, lock: okLock() });
  assert.equal(r.batches, 2);
  assert.deepEqual(store.listBatches().map((b) => [b.code, b.tickets.length, b.status]), [[990, 1, 'done'], [991, 1, 'done']]);
  assert.deepEqual(w.calls.filter((c) => c[0] === 'restart').map((c) => c[1]), [990, 991]);
}));

test('已有重启在等：搭车并写 note', withStore(async (store) => {
  enqueue(store, 'f1', 'A', '甲');
  const { w, env } = fakeWorld({ scheduleRestart: () => ({ ok: true, scheduled: '', waiting: 'BridgeRestart989' }) });
  await runExecutor({ env, store, lock: okLock() });
  assert.ok(w.calls.some((c) => c[0] === 'note' && /搭 BridgeRestart989/.test(c[2])));
  assert.equal(store.listBatches()[0].status, 'done');
}));

test('排重启失败：落成失败；下次启动只补排重启，不重出包', withStore(async (store) => {
  enqueue(store, 'f1', 'A', '甲');
  const one = fakeWorld({ scheduleRestart: () => ({ ok: false, out: 'schtasks 拒绝' }) });
  await runExecutor({ env: one.env, store, lock: okLock() });
  let b = store.listBatches()[0];
  assert.equal(b.status, 'failed');
  assert.equal(b.error.phase, 'restart');
  const two = fakeWorld();
  Object.assign(two.w, { chain: one.w.chain, codeAt: one.w.codeAt, apks: one.w.apks, sha: one.w.sha });
  await runExecutor({ env: two.env, store, lock: okLock() });
  assert.deepEqual(two.w.calls.filter((c) => ['build', 'copyApk', 'restart'].includes(c[0])).map((c) => c[0]), ['restart']);
  b = store.listBatches()[0];
  assert.equal(b.status, 'done');
}));

test('核实不了带上本版的那一包：不拷、不排重启，落成需要人看的失败，不再自动重做', withStore(async (store) => {
  const t = enqueue(store, 'f1', 'A', '甲');
  const { w, env } = fakeWorld({ buildWeb: async (w) => { w.apks.push({ code: 991, file: 'main/991.apk' }); w.carrier = { ok: false, via: 'zzz' }; return { ok: true }; } });
  await runExecutor({ env, store, lock: okLock() });
  const b = store.listBatches()[0];
  assert.equal(b.status, 'failed');
  assert.equal(b.error.phase, 'deploy');
  assert.equal(b.gaveUp, true);
  assert.match(b.error.message, /不含本版的提交/);
  assert.ok(!w.calls.some((c) => ['copyApk', 'copyWeb', 'restart'].includes(c[0])));
  assert.equal(store.getTicket(t.id).state, 'failed');
}));

test('出包工作树一直坏着（prepareWorktree 次次抛普通错误）：有限次退避后判失败、放锁退出，不空转', withStore(async (store) => {
  const t = enqueue(store, 'f1', 'A', '甲');
  let n = 0;
  const { w, env } = fakeWorld({ prepareWorktree: () => { n++; throw new Error('index.lock: File exists'); } });
  let released = 0;
  const lock = { acquire: () => ({ ok: true }), release() { released++; }, holder: () => null };
  const r = await runExecutor({ env, store, lock });
  assert.equal(r.held, false);
  assert.equal(n, 3, '连续 3 次出错就停');
  assert.equal(store.listBatches().length, 1, '不会一轮轮生成新的记录');
  const b = store.listBatches()[0];
  assert.equal(b.status, 'failed');
  assert.equal(b.error.phase, 'bump');
  assert.match(b.error.message, /index\.lock/);
  assert.equal(store.getTicket(t.id).state, 'failed');
  assert.ok(w.calls.filter((c) => c[0] === 'sleep').length >= 2, '每次出错之间有退避');
  assert.ok(released >= 1);
  // 再起一个执行者也不会把这一版捡回来重来
  const again = fakeWorld({ prepareWorktree: () => { n++; throw new Error('index.lock'); } });
  await runExecutor({ env: again.env, store, lock: okLock() });
  assert.equal(n, 3);
  assert.equal(store.listBatches().length, 1);
}));

test('快进被主目录里没提交的 en/server.js 挡住：请求留在这一版里退避等待，状态写明在等哪个文件，别人提交后照常出', withStore(async (store) => {
  const t = enqueue(store, 'f1', 'A', '甲');
  let blocked = 3, seenWaiting = null;
  const { w, env } = fakeWorld({
    ffMain: (w, orig, sha) => {
      if (blocked-- > 0) {
        const b = store.listBatches()[0];
        if (b.waiting) seenWaiting = b.waiting;
        return { ok: false, reason: 'dirty', files: ['web/src/i18n/en/server.js'], out: 'would be overwritten' };
      }
      return orig(sha);
    },
  });
  await runExecutor({ env, store, lock: okLock() });
  assert.deepEqual(seenWaiting.files, ['web/src/i18n/en/server.js']);
  const sleeps = w.calls.filter((c) => c[0] === 'sleep').map((c) => c[1]);
  assert.deepEqual(sleeps.slice(0, 3), [20000, 40000, 80000], '指数退避');
  const b = store.listBatches()[0];
  assert.equal(b.status, 'done');
  assert.equal(b.code, 990);
  assert.equal(b.waiting, undefined);
  assert.equal(store.getTicket(t.id).state, 'shipped');
}));

test('一直被挡住：到总时限才判失败，失败原因里写明挡路的文件', withStore(async (store) => {
  enqueue(store, 'f1', 'A', '甲');
  const { env } = fakeWorld({ ffMain: () => ({ ok: false, reason: 'dirty', files: ['src/config/changelog.json'], out: '' }) });
  await runExecutor({ env, store, lock: okLock(), limits: { waitTotalMs: 30 * 60000 } });
  const b = store.listBatches()[0];
  assert.equal(b.status, 'failed');
  assert.match(b.error.message, /changelog\.json/);
  assert.equal(b.code, undefined, '没占号');
}));

test('等待期间新来的请求并进同一版', withStore(async (store) => {
  const a = enqueue(store, 'f1', 'A 功能', '甲');
  let blocked = 1;
  const { env } = fakeWorld({
    ffMain: (w, orig, sha) => {
      if (blocked-- > 0) { enqueue(store, 'f2', 'B 功能', '乙'); return { ok: false, reason: 'dirty', files: ['x'], out: '' }; }
      return orig(sha);
    },
  });
  const r = await runExecutor({ env, store, lock: okLock() });
  assert.equal(r.batches, 1);
  const b = store.listBatches()[0];
  assert.equal(b.tickets.length, 2);
  assert.equal(b.title, 'A 功能、B 功能');
  assert.equal(store.getTicket(a.id).state, 'shipped');
}));

test('执行者在出包途中被杀两次后放弃：状态落成失败，不再显示在出', withStore(async (store) => {
  const t = enqueue(store, 'f1', 'A', '甲');
  const { w, env } = fakeWorld();
  w.chain.push('bump9'); w.codeAt.bump9 = 990;
  store.saveBatch({ id: 'b0', createdAt: '2026-12-20T09:00:00Z', status: 'running', phase: 'bumped', code: 990, name: '11.77', bumpCommit: 'bump9',
    tickets: [t.id], commits: ['f1'], title: 'A', notes: '甲', attempts: { bump: 1, build: 2, web: 0, deploy: 0, restart: 0 } });
  store.saveTicket({ ...store.getTicket(t.id), state: 'batched', batchId: 'b0' });
  await runExecutor({ env, store, lock: okLock() });
  const b = store.getBatch('b0');
  assert.equal(b.status, 'failed');
  assert.equal(b.gaveUp, true);
  assert.equal(b.error.phase, 'build');
  assert.equal(store.getTicket(t.id).state, 'failed');
  assert.ok(!w.calls.some((c) => c[0] === 'build'));
}));

test('执行者一次次在升号途中被杀：请求最多放回队列 3 次，之后标失败', withStore(async (store) => {
  const t = enqueue(store, 'f1', 'A', '甲');
  store.saveTicket({ ...store.getTicket(t.id), state: 'batched', batchId: 'b0', requeues: 3 });
  store.saveBatch({ id: 'b0', createdAt: '2026-12-20T09:00:00Z', status: 'running', phase: 'merging', tickets: [t.id], commits: ['f1'], title: 'A', notes: '甲', attempts: { bump: 1 } });
  const { w, env } = fakeWorld();
  await runExecutor({ env, store, lock: okLock() });
  assert.equal(store.getTicket(t.id).state, 'failed');
  assert.ok(!w.calls.some((c) => c[0] === 'bump'));
}));

test('登记时要求不排重启：出包、拷包照做，不排重启', withStore(async (store) => {
  enqueue(store, 'f1', 'A', '甲', { noRestart: true });
  const { w, env } = fakeWorld();
  await runExecutor({ env, store, lock: okLock() });
  const b = store.listBatches()[0];
  assert.equal(b.status, 'done');
  assert.equal(b.restart.skipped, '登记时要求不排重启');
  assert.ok(w.calls.some((c) => c[0] === 'copyApk'));
  assert.ok(!w.calls.some((c) => c[0] === 'restart'));
}));

test('非正式主目录：排重启那一步报跳过，照样算完成', withStore(async (store) => {
  enqueue(store, 'f1', 'A', '甲');
  const { env } = fakeWorld({ scheduleRestart: () => ({ ok: true, skipped: '主目录不是正式服的程序目录（彩排），不排重启' }) });
  await runExecutor({ env, store, lock: okLock() });
  const b = store.listBatches()[0];
  assert.equal(b.status, 'done');
  assert.match(b.restart.skipped, /彩排/);
}));

test('执行者到了寿命上限：不再开新的一版', withStore(async (store) => {
  enqueue(store, 'f1', 'A', '甲');
  const { w, env } = fakeWorld();
  const r = await runExecutor({ env, store, lock: okLock(), limits: { lifetimeMs: 0 } });
  assert.equal(r.batches, 0);
  assert.ok(!w.calls.some((c) => c[0] === 'bump'));
}));
