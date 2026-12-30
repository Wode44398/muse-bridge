// 把别家的子会话移出会话树（removePeer.js）：先确认、确认了才发；表里已经没有的当作办成；别的失败要说出来。
import test from 'node:test';
import assert from 'node:assert/strict';
import { removePeer, NOT_IN_TREE } from './removePeer.js';

const httpErr = (status, error) => Object.assign(new Error('HTTP ' + status), { status, body: error ? { error } : null });
function run({ yes = true, remove = async () => ({ ok: true }) } = {}) {
  const log = [];
  const p = removePeer('cx-1', {
    confirm: async () => { log.push('confirm'); return yes; },
    remove: async (id) => { log.push('remove ' + id); return remove(id); },
    reload: async () => { log.push('reload'); },
    fail: (e) => { log.push('fail ' + e.status); },
  });
  return p.then((r) => ({ r, log }));
}

test('确认后只发这一条的 id，成了就重拉侧栏', async () => {
  assert.deepEqual(await run(), { r: true, log: ['confirm', 'remove cx-1', 'reload'] });
});

test('取消：什么都不发', async () => {
  assert.deepEqual(await run({ yes: false }), { r: false, log: ['confirm'] });
});

test('别的设备先移走了（404 会话树中没有此会话）：结果一样，不报错，重拉', async () => {
  assert.equal(NOT_IN_TREE, '会话树中没有此会话');
  assert.deepEqual(await run({ remove: async () => { throw httpErr(404, NOT_IN_TREE); } }), { r: true, log: ['confirm', 'remove cx-1', 'reload'] });
});

test('别的失败（断网、没有这个接口的 404、快照身份 403）：报出来，行留着', async () => {
  for (const e of [httpErr(0), httpErr(404), httpErr(404, 'not found'), httpErr(403, '无权限'), httpErr(500)]) {
    assert.deepEqual(await run({ remove: async () => { throw e; } }), { r: false, log: ['confirm', 'remove cx-1', 'fail ' + e.status] });
  }
});

test('没有 id：不弹确认框', async () => {
  let asked = 0;
  assert.equal(await removePeer('', { confirm: async () => { asked++; return true; } }), false);
  assert.equal(asked, 0);
});
