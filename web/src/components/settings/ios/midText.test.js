import test from 'node:test';
import assert from 'node:assert/strict';
import { splitMiddle } from './midText.js';

test('长地址拆成前后两段，拼回去一字不差', () => {
  const host = 'bridge-backup-line-02.example-domain.com';
  const [head, tail] = splitMiddle(host);
  assert.equal(head + tail, host);
  assert.equal(tail, 'e-domain.com');
  assert.ok(host.startsWith(head) && head.length > tail.length);
});

test('短地址与空值不拆', () => {
  assert.deepEqual(splitMiddle('192.168.1.10:8787'), ['192.168.1.10:8787', '']);
  assert.deepEqual(splitMiddle('同源'), ['同源', '']);
  assert.deepEqual(splitMiddle(undefined), ['', '']);
});
