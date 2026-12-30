import test from 'node:test';
import assert from 'node:assert/strict';
import { createSender, errorText, newKey, refused } from './send.js';
import { fresher, isWaiting, jobStart, queueAhead, queueText, ranSeconds } from './jobs.js';
import { inkTarget } from '../../components/studio/wall/fx.js';
import { tookOf } from '../../components/studio/wall/when.js';

const fail = (status, body) => Object.assign(new Error('x'), { status, body });
const offline = () => new TypeError('Failed to fetch');
const cap = (o = {}) => ({ total: { limit: 8, running: 0, available: 8 }, queue: { limit: 20, queued: 0, available: 20 }, kinds: {}, ...o });

// 假服务端：按键去重，记下每次收到的键
function server(plan = []) {
  const jobs = new Map(), keys = [], looked = [];
  let n = 0;
  return {
    jobs, keys, looked,
    async create(body) {
      keys.push(body.idempotencyKey);
      const step = plan.shift();
      if (step?.refuse) throw step.refuse;
      const old = jobs.get(body.idempotencyKey);
      if (old) return { accepted: true, job: old, replayed: true };
      if (step?.lost !== 'request') jobs.set(body.idempotencyKey, { id: 'j' + (++n), state: 'running' });
      if (step?.lost) throw step.error || offline();
      return { accepted: true, job: jobs.get(body.idempotencyKey) };
    },
    async lookup(key) { looked.push(key); return { job: jobs.get(key) || null }; },
  };
}
const body = { kind: 'video', key: 'fake/v', prompt: '海浪', params: {}, inputs: [] };

test('幂等键：符合服务端格式、每次不同；没有 randomUUID 的环境也能用', () => {
  const plain = { getRandomValues: (b) => crypto.getRandomValues(b) };
  for (const c of [undefined, plain, {}]) {
    const a = newKey(c), b = newKey(c);
    assert.match(a, /^[A-Za-z0-9._:-]{8,128}$/);
    assert.notEqual(a, b);
  }
});

test('每次点击一个新键：同一句话连点两次是两单，同时在途也不共用', async () => {
  const s = server(), send = createSender(s);
  const [a, b] = await Promise.all([send(body), send(body)]);
  assert.ok(a.ok && b.ok);
  assert.notEqual(a.job.id, b.job.id);
  assert.equal(new Set(s.keys).size, 2);
});

test('回包丢了：按键查到原任务就当受理，不重发', async () => {
  const s = server([{ lost: 'reply' }]), send = createSender(s);
  const r = await send(body);
  assert.deepEqual(r, { ok: true, job: { id: 'j1', state: 'running' } });
  assert.equal(s.keys.length, 1);
  assert.equal(s.looked[0], s.keys[0]);
});

test('结果不明：不自动重发；用户再点沿用旧键，服务端只回原任务，不下第二单', async () => {
  const s = server([{ lost: 'reply' }]);
  let down = true;
  const send = createSender({ ...s, lookup: async () => { if (down) throw offline(); return { job: null }; } });
  const first = await send(body);
  assert.equal(first.ok, false);
  assert.equal(first.unclear, true);
  assert.match(first.error, /未收到服务器确认/);
  assert.equal(s.keys.length, 1);
  down = false;
  const again = await send({ ...body });
  assert.ok(again.ok);
  assert.equal(s.keys[1], s.keys[0]);
  assert.equal(s.jobs.size, 1);
  // 结果明确之后，再点就是新的一单
  await send(body);
  assert.notEqual(s.keys[2], s.keys[0]);
  assert.equal(s.jobs.size, 2);
});

test('结果不明之后又被拒：键照样留着，第三次点仍只有一单；文案不说「未受理」', async () => {
  const no = [fail(503, { code: 'unavailable', accepted: false, retryAfter: 5, error: '任务记录读取失败' }), fail(401, { error: 'unauthorized' }), fail(404, '')];
  for (const refuse of no) {
    const s = server([{ lost: 'reply' }, { refuse }]);
    let down = true;
    const send = createSender({ ...s, lookup: async (k) => { if (down) throw offline(); return s.lookup(k); } });
    assert.equal((await send(body)).unclear, true);
    const second = await send(body);
    assert.deepEqual([second.ok, second.unclear], [false, true]);
    assert.doesNotMatch(second.error, /未受理/);
    down = false;
    assert.ok((await send(body)).ok);
    assert.deepEqual([new Set(s.keys).size, s.jobs.size], [1, 1], String(refuse.status));
  }
  // 服务端按键认过、说满了的，照实说满了；键也留着
  const s = server([{ lost: 'request' }, { refuse: fail(429, { code: 'busy', accepted: false, error: '满', capacity: cap({ total: { limit: 8, running: 8, available: 0 } }) }) }]), send = createSender({ ...s, lookup: async () => { throw offline(); } });
  await send(body);
  assert.match((await send(body)).error, /已达上限（8 项）。本次未受理/);
  await send(body);
  assert.equal(new Set(s.keys).size, 1);
});

test('结果不明之后又被拒，而服务端答得出「没有这个任务」：说清这次为什么被拒，键照样留着', async () => {
  const s = server([{ lost: 'request' }, { refuse: fail(400, { error: '不支持的参数' }) }]);
  let down = true;
  const send = createSender({ ...s, lookup: async (k) => { if (down) throw offline(); return s.lookup(k); } });
  assert.match((await send(body)).error, /未收到服务器确认/);
  down = false;
  assert.deepEqual(await send(body), { ok: false, error: '不支持的参数', unclear: true });
  assert.ok((await send(body)).ok);
  assert.deepEqual([new Set(s.keys).size, s.jobs.size], [1, 1]);
});

test('改过内容就是新请求，不沿用旧键', async () => {
  const s = server([{ lost: 'request' }]), send = createSender(s);
  await send(body);
  await send({ ...body, prompt: '海浪，夜晚' });
  assert.notEqual(s.keys[0], s.keys[1]);
});

test('再点时原任务已在页面上：说明没有重复提交，下一次点击才是新任务', async () => {
  const s = server([{ lost: 'reply' }]);
  const send = createSender({ ...s, lookup: async () => { throw offline(); }, known: (id) => id === 'j1' });
  await send(body);
  const again = await send(body);
  assert.deepEqual(again, { ok: false, error: '此前的提交已受理，本次未重复提交' });
  assert.equal(s.jobs.size, 1);
  assert.ok((await send(body)).ok);
  assert.equal(s.jobs.size, 2);
});

test('明确没受理就换新键，也不去查', async () => {
  const s = server([{ refuse: fail(429, { code: 'queue_full', accepted: false, error: '满' }) }, { refuse: fail(503, { code: 'unavailable', accepted: false, error: '写不了' }) }]);
  const send = createSender(s);
  await send(body); await send(body); await send(body);
  assert.equal(new Set(s.keys).size, 3);
  assert.equal(s.looked.length, 0);
});

test('什么算没受理：5xx 与断网不算，除非服务端自己说了', () => {
  assert.equal(refused(fail(400, { error: 'x' })), true);
  assert.equal(refused(fail(503, { accepted: false })), true);
  assert.equal(refused(fail(503, { error: '读取失败' })), false);
  assert.equal(refused(fail(502, '<html>')), false);
  assert.equal(refused(fail(408, '')), false);
  assert.equal(refused(offline()), false);
});

test('查询一直没有回音也不会卡住', async () => {
  const send = createSender({ create: async () => { throw offline(); }, lookup: () => new Promise(() => {}), wait: 10 });
  assert.equal((await send(body)).unclear, true);
});

test('旧版服务端：不认识查询参数、回包没有 job 字段时按不明处理', async () => {
  const send = createSender({ create: async () => { throw offline(); }, lookup: async () => ({ jobs: [{ id: 'other' }] }) });
  assert.equal((await send(body)).unclear, true);
});

test('失败文案：总上限、种类上限、队列满、次数用完、写不进、断网各说各的', () => {
  const total = cap({ total: { limit: 8, running: 8, available: 0 }, kinds: { video: { limit: 8, available: 0 } } });
  const only = cap({ total: { limit: 30, running: 20, available: 10 }, kinds: { video: { limit: 20, running: 20, available: 0 } } });
  assert.equal(errorText(fail(429, { code: 'busy', accepted: false, error: '…', retryAfter: 20, capacity: total }), 'video'), '同时进行的任务已达上限（8 项）。本次未受理、未扣次数，约 20 秒后可重试');
  assert.equal(errorText(fail(429, { code: 'busy', accepted: false, error: '…', capacity: only }), 'video'), '同时进行的视频任务已达上限（20 项）。本次未受理、未扣次数，请稍后重试');
  assert.equal(errorText(fail(429, { code: 'queue_full', accepted: false, error: '…', capacity: total }), 'video'), '等待队列已满（上限 20 项）。本次未受理、未扣次数，请稍后重试');
  assert.equal(errorText(fail(429, { code: 'quota', accepted: false, title: '今日额度已用尽', error: '今日已使用 5 条视频，单日上限 5 条，次日 0 点恢复。' }), 'video'), '今日已使用 5 条视频，单日上限 5 条，次日 0 点恢复。');
  assert.match(errorText(fail(503, { code: 'unavailable', accepted: false, retryAfter: 5, error: '…' })), /无法读写任务记录，本次未受理/);
  assert.equal(errorText(fail(503, { code: 'unavailable', accepted: false, error: '文件已损坏，请联系管理员' })), '文件已损坏，请联系管理员', '等也没用的，用服务端的原话');
  assert.equal(errorText(fail(401, {})), '需要登录');
  assert.equal(errorText(fail(400, { error: '不支持的参数' })), '不支持的参数');
  assert.match(errorText(offline()), /未收到服务器确认/);
  assert.match(errorText(fail(502, '<html>')), /未收到服务器确认/);
});

const q = (id, createdAt, position, extra) => ({ id, state: 'queued', queue: { position }, createdAt, ...extra });

test('前方几项：按受理先后现数，前面的开跑或取消后跟着变', () => {
  const jobs = [q('c', 300, 3), q('b', 200, 2), q('a', 100, 1), { id: 'r', state: 'running', createdAt: 50 }];
  assert.equal(queueAhead(jobs[0], jobs), 2);
  assert.equal(queueText(jobs[0], jobs), '排队中，前方 2 项');
  jobs[2].state = 'running'; jobs[2].queue = null;
  assert.equal(queueAhead(jobs[0], jobs), 1);
  jobs[1].state = 'canceled';
  assert.equal(queueText(jobs[0], jobs), '排队中');
  // 同一毫秒受理的按服务端给的次序
  assert.equal(queueAhead(q('y', 9, 2), [q('x', 9, 1), q('y', 9, 2)]), 1);
  assert.equal(queueAhead(q('x', 9, 1), [q('x', 9, 1), q('y', 9, 2)]), 0);
});

test('旧版服务端的 queued 不带 queue：不算在等待', () => {
  assert.equal(isWaiting({ state: 'queued' }), false);
  assert.equal(queueText({ state: 'queued' }, []), '排队中');
});

test('计时与墨色从开跑算起，等待时间不计入用时', () => {
  const now = Date.now();
  const waiting = q('w', now - 60000, 1);
  assert.equal(ranSeconds(waiting, now), 0);
  assert.equal(inkTarget(waiting), 0);
  const run = { state: 'running', createdAt: now - 60000, startedAt: now - 5000 };
  assert.equal(ranSeconds(run, now), 5);
  assert.ok(inkTarget(run) < inkTarget({ ...run, startedAt: undefined }));
  assert.equal(jobStart({ createdAt: 7 }), 7);
  assert.equal(tookOf({ createdAt: 1000, startedAt: 61000, finishedAt: 66000 }), '5s');
  assert.equal(tookOf({ createdAt: 1000, finishedAt: 6000 }), '5s');
});

test('晚到的创建回包不把已开跑的任务拉回排队', () => {
  const prev = { id: 'a', state: 'running', startedAt: 9, queue: null };
  assert.deepEqual(fresher(prev, { id: 'a', state: 'queued', queue: { position: 1 }, prompt: 'p' }), { id: 'a', prompt: 'p' });
  const done = { id: 'a', state: 'done' };
  assert.equal(fresher(prev, done), done);
  const first = q('n', 1, 1);
  assert.equal(fresher(null, first), first);
});
