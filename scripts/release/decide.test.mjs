import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyGuard, planResume, estimateCode, ticketView, pickGradleDaemons, MAX_ATTEMPTS } from './decide.mjs';

test('拷包判据：主目录有更高号就不拷', () => {
  assert.deepEqual(copyGuard({ mainCodes: [988, 989, 991], code: 990 }), { ok: false, reason: 'higher', by: 991 });
  assert.deepEqual(copyGuard({ mainCodes: [988, 989], code: 990 }), { ok: true });
  assert.deepEqual(copyGuard({ mainCodes: [], code: 990 }), { ok: true });
});

test('拷包判据：同号是别人出的不盖，是自己上次拷了一半的照拷', () => {
  assert.deepEqual(copyGuard({ mainCodes: [989, 990], code: 990 }), { ok: false, reason: 'same-code', by: 990 });
  assert.deepEqual(copyGuard({ mainCodes: [989, 990], code: 990, sameCodeIsOurs: true }), { ok: true });
});

const base = (o = {}) => ({ id: 'b1', code: 990, status: 'failed', phase: 'bumped', attempts: { build: 1 }, error: { phase: 'build' }, ...o });
const facts = (o = {}) => ({ bumpInMain: true, mainCodes: [989], sameCodeIsOurs: false, hasQueued: false, allowContinue: true, ...o });

test('续跑：做完的、放弃的、升号前就失败的不再碰', () => {
  assert.equal(planResume(null, facts()).action, 'none');
  for (const status of ['done', 'superseded', 'abandoned']) assert.equal(planResume(base({ status }), facts()).action, 'none');
  assert.equal(planResume(base({ gaveUp: true }), facts()).action, 'none');
  assert.equal(planResume(base({ phase: 'merging', error: { phase: 'bump' } }), facts()).action, 'none');
});

test('续跑：升号中途被杀——提交没进 main 就放回队列，进了就接着出包', () => {
  const b = base({ status: 'running', phase: 'merging', error: undefined });
  assert.equal(planResume(b, facts({ bumpInMain: false })).action, 'requeue');
  assert.deepEqual(planResume(b, facts({ bumpInMain: true })), { action: 'continue', setPhase: 'bumped', reason: '升号提交已在 main 里，接着出包' });
});

test('续跑：升了号没出成，队列空就就地重出，次数用完就放弃', () => {
  assert.equal(planResume(base(), facts()).action, 'continue');
  assert.equal(planResume(base({ attempts: { build: MAX_ATTEMPTS.build } }), facts()).action, 'give-up');
  assert.equal(planResume(base({ status: 'running' }), facts()).action, 'continue');
});

test('续跑：有新请求就并进下一版，不单独补出旧号', () => {
  assert.equal(planResume(base(), facts({ hasQueued: true })).action, 'fold');
  assert.equal(planResume(base({ phase: 'built' }), facts({ hasQueued: true })).action, 'fold');
});

test('续跑：处理完一版接着处理下一版之前不就地重做（失败了别马上原样重跑）', () => {
  assert.equal(planResume(base(), facts({ allowContinue: false })).action, 'none');
});

test('续跑：主目录已有更高号或别人出的同号，认定被带上', () => {
  assert.deepEqual(planResume(base(), facts({ mainCodes: [991] })), { action: 'superseded', by: 991, reason: '主目录已有更高的 991 号包' });
  assert.equal(planResume(base(), facts({ mainCodes: [990] })).action, 'superseded');
});

test('续跑：已拷进主目录只差排重启的，同号是自己的，补排重启（有新请求也先补）', () => {
  const b = base({ phase: 'deployed', error: { phase: 'restart' }, attempts: { restart: 1 } });
  assert.equal(planResume(b, facts({ mainCodes: [990] })).action, 'continue');
  assert.equal(planResume(b, facts({ mainCodes: [990], hasQueued: true })).action, 'continue');
  assert.equal(planResume(b, facts({ mainCodes: [991] })).action, 'superseded');
  assert.equal(planResume({ ...b, attempts: { restart: MAX_ATTEMPTS.restart } }, facts({ mainCodes: [990] })).action, 'give-up');
});

test('预计号：没在处理就是 main+1，正在处理就排到它后面', () => {
  assert.equal(estimateCode({ current: null, mainCode: 989 }), 990);
  assert.equal(estimateCode({ current: { status: 'running', code: 990 }, mainCode: 990 }), 991);
  assert.equal(estimateCode({ current: { status: 'running' }, mainCode: 989 }), 991);
});

test('请求状态的说法', () => {
  assert.equal(ticketView({ state: 'queued' }, null, { queuePos: 2 }).text, '排队中（第 2 条）');
  assert.equal(ticketView({ state: 'batched' }, { status: 'running', code: 990, phase: 'bumped' }).state, 'running');
  assert.equal(ticketView({ state: 'shipped' }, { status: 'done', code: 990 }, { liveCode: 989 }).state, 'shipped');
  assert.equal(ticketView({ state: 'shipped' }, { status: 'done', code: 990 }, { liveCode: 990 }).state, 'live');
  assert.equal(ticketView({ state: 'carried' }, { status: 'superseded', code: 990, supersededBy: { code: 991 } }, { liveCode: 991 }).state, 'live');
  const f = ticketView({ state: 'failed' }, { status: 'failed', code: 990, error: { phase: 'build', message: '退出码 1' } });
  assert.equal(f.state, 'failed');
  assert.match(f.text, /出包.*990.*退出码 1.*接着出/);
});

test('只收本出包工作树、本次出包之后起的 Gradle 守护进程', () => {
  const procs = [
    { pid: 1, created: '2026-12-20T10:05:00Z', path: 'C:\\Users\\you\\cb-release\\android\\.toolchain\\jdk17\\bin\\java.exe', commandLine: 'java ... org.gradle.launcher.daemon.bootstrap.GradleDaemon 8.7' },
    { pid: 2, created: '2026-12-20T10:05:00Z', path: 'C:\\Users\\you\\cb-apk618\\android\\.toolchain\\jdk17\\bin\\java.exe', commandLine: 'java GradleDaemon' },
    { pid: 3, created: '2026-12-20T09:00:00Z', path: 'C:\\Users\\you\\cb-release\\android\\.toolchain\\jdk17\\bin\\java.exe', commandLine: 'java GradleDaemon' },
    { pid: 4, created: '2026-12-20T10:05:00Z', path: 'C:\\Users\\you\\cb-release\\android\\.toolchain\\jdk17\\bin\\java.exe', commandLine: 'java -jar something-else.jar' },
  ];
  assert.deepEqual(pickGradleDaemons(procs, 'C:/Users/you/cb-release', '2026-12-20T10:00:00Z'), [{ pid: 1, created: '2026-12-20T10:05:00Z' }]);
});
