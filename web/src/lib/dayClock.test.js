// node --test src/lib/dayClock.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { skyAt, CLOCK_TIMES, DAWN, DUSK } from './dayClock.js';

const at = (h, m = 0, s = 0) => skyAt(new Date(2026, 11, 3, h, m, s));

test('白天、夜里各停在两头', () => {
  assert.deepEqual(at(12), { t: 0, up: true, dark: false });
  assert.deepEqual(at(7, 30), { t: 0, up: true, dark: false });
  assert.deepEqual(at(16, 59, 59), { t: 0, up: true, dark: false });
  assert.deepEqual(at(23), { t: 1, up: true, dark: true });
  assert.deepEqual(at(0), { t: 1, up: true, dark: true });
  assert.deepEqual(at(4, 59), { t: 1, up: true, dark: true });
  assert.deepEqual(at(19, 36), { t: 1, up: true, dark: true });
});

test('傍晚一路变暗，18:18 过半', () => {
  let last = -1;
  for (let m = 17 * 60; m <= 19 * 60 + 36; m += 3) {
    const s = at(Math.floor(m / 60), m % 60);
    assert.ok(s.t >= last, `${m} 分处倒退了`);
    assert.equal(s.up, true);
    last = s.t;
  }
  assert.equal(at(18, 17).dark, false);
  assert.equal(at(18, 19).dark, true);
  assert.ok(at(17, 5).t < 0.01 && at(19, 30).t > 0.99, '两头走得慢');
});

test('清晨一路变亮，6:15 过半，这一程 up 为假', () => {
  let last = 2;
  for (let m = 5 * 60; m < 7 * 60 + 30; m += 3) {
    const s = at(Math.floor(m / 60), m % 60);
    assert.ok(s.t <= last, `${m} 分处倒退了`);
    assert.equal(s.up, false);
    last = s.t;
  }
  assert.equal(at(6, 14).dark, true);
  assert.equal(at(6, 16).dark, false);
});

test('相邻 20 秒之间挪得很小（壁纸直接落过去看不出跳）', () => {
  let worst = 0;
  for (let s = 17 * 3600; s < 19.6 * 3600; s += 20) {
    const a = skyAt(new Date(2026, 11, 3, 0, 0, s)).t, b = skyAt(new Date(2026, 11, 3, 0, 0, s + 20)).t;
    worst = Math.max(worst, b - a);
  }
  assert.ok(worst < 0.005, `最大一步 ${worst}`);
});

test('开机早绑定脚本里抄的「过半」钟点和时间表对得上', () => {
  const dawn = DAWN[0] + (DAWN[1] - DAWN[0]) / 2, dusk = DUSK[0] + (DUSK[1] - DUSK[0]) / 2;
  const cond = `h<${dawn}||h>=${dusk}?'dark':'light'`;
  for (const f of ['index.html', 'quick.html', 'solo.html']) {
    const s = readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
    assert.ok(s.includes(cond), `${f} 里没有 ${cond}`);
  }
  // 抄过去的判断和 skyAt 在一天里每一分钟都说的是同一件事（取每分钟的第 30 秒，避开正好压在过半那一刻的浮点误差）
  for (let m = 0; m < 1440; m++) {
    const h = (m + 0.5) / 60;
    assert.equal(h < dawn || h >= dusk, skyAt(new Date(2026, 11, 3, Math.floor(m / 60), m % 60, 30)).dark, `${Math.floor(m / 60)}:${m % 60}:30`);
  }
});

test('说明里用的钟点', () => {
  assert.deepEqual(CLOCK_TIMES, { dawn0: '5:00', dawn1: '7:30', dusk0: '17:00', dusk1: '19:36' });
});
