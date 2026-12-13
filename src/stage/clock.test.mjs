// 演出时钟：逐帧模式下按到期先后叫醒演员、每叫醒一个都等全体静止；进程的 Date 跟着演出时间走。
// 单独一个文件：startShow 会把全局 Date 换掉。
import test from 'node:test';
import assert from 'node:assert/strict';
import { startShow, advance, registerActor, stageT, clockMode } from './clock.mjs';

const AT = Date.parse('2026-12-10T02:00:00Z');

test('逐帧推进：按到期先后叫醒，Date 等于开演时刻 + t，不许往回走', async () => {
  startShow(AT);
  assert.equal(clockMode(), 'wall');
  const log = [];
  const a = registerActor('a');
  const b = registerActor('b');
  const run = async (act, name, dues) => {
    for (const d of dues) { await act.sleep(d); log.push(`${name}@${d}:${Date.now() - AT}`); }
    act.done();
  };
  const pa = run(a, 'a', [300, 900]);
  const pb = run(b, 'b', [300, 600]);
  await advance(0);
  assert.equal(clockMode(), 'frame');
  assert.equal(Date.now(), AT);
  assert.deepEqual(log, []);
  await advance(700);
  // 同一时刻到期的按登记先后叫醒；叫醒时进程时间就是那个到期时刻
  assert.deepEqual(log, ['a@300:300', 'b@300:300', 'b@600:600']);
  assert.equal(stageT(), 700);
  assert.equal(new Date().getTime(), AT + 700);
  await advance(1000);
  assert.deepEqual(log.slice(3), ['a@900:900']);
  await Promise.all([pa, pb]);
  await assert.rejects(advance(500), /只能往前走/);
});

test('有演员一直不停下：advance 超时返回，报出卡住的是谁', async () => {
  const c = registerActor('stuck');   // 登记后一直处于 running
  const r = await advance(stageT() + 10, { maxMs: 50 }).catch((e) => e);
  c.done();
  assert.ok(r && Array.isArray(r.stalled));
  assert.equal(r.stalled[0].name, 'stuck');
});
