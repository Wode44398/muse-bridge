import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probeDuration } from './mediaProbe.js';
import { createSlotQueue } from './mediaSlot.js';

const flush = () => new Promise((r) => setTimeout(r, 0));

test('probeDuration：经队列严格限制同时探测并发 ≤2，读完立即释放并放行后续视频', async () => {
  const created = [];
  let inFlight = 0;
  let peak = 0;
  const origDoc = globalThis.document;
  globalThis.document = {
    createElement(tag) {
      const el = {
        tag,
        dataset: {},
        preload: '',
        muted: false,
        duration: 0,
        _src: '',
        setAttribute() {},
        removeAttribute(k) { if (k === 'src') this._src = ''; },
        load() {},
        set src(v) {
          this._src = v;
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          created.push(this);
        },
        get src() { return this._src; },
        finishWith(sec) {
          inFlight -= 1;
          this.duration = sec;
          this.onloadedmetadata?.();
        },
      };
      return el;
    },
  };
  try {
    const q = createSlotQueue({ max: 2, holdTimeoutMs: 0 });
    const p1 = probeDuration('k1', 'https://example.invalid/1.mp4', 'video', 5000, q);
    const p2 = probeDuration('k2', 'https://example.invalid/2.mp4', 'video', 5000, q);
    const p3 = probeDuration('k3', 'https://example.invalid/3.mp4', 'video', 5000, q);
    const p4 = probeDuration('k4', 'https://example.invalid/4.mp4', 'video', 5000, q);
    await flush();

    assert.equal(created.length, 2, '同时最多发起 2 个 <video preload="metadata"> 探测');
    assert.equal(peak, 2);

    created[0].finishWith(12.5);
    await flush();
    assert.equal(created.length, 3);

    created[1].finishWith(24);
    await flush();
    assert.equal(created.length, 4);

    created[2].finishWith(8);
    created[3].finishWith(30);
    const results = await Promise.all([p1, p2, p3, p4]);
    assert.deepEqual(results, [12.5, 24, 8, 30]);
    assert.equal(peak, 2);
    assert.equal(q.stats().active, 0);
  } finally {
    globalThis.document = origDoc;
  }
});
