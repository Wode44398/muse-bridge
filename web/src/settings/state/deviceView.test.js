import test from 'node:test';
import assert from 'node:assert/strict';
import { AUDIT, auditLine, behind, canSee, cmpVersion, deviceItems, mergeAudit, ownerName, presence, sysRows } from './deviceView.js';

const now = new Date(2026, 11, 22, 14, 0).getTime(), iso = (ago) => new Date(now - ago).toISOString(), H = 3600_000;
const dev = (id, o = {}) => ({ id, name: id, owner: 'admin', kind: 'desktop', platform: 'win32', online: true, revoked: false, client: { version: '12.6.0', caps: [], tier: 'control' }, ...o });
const release = { version: '12.7.1' }, users = [{ id: 'river-ab12', name: '溪流' }];

test('版本逐段按数字比；没上报版本、没有发布的不说可更新', () => {
  assert.ok(cmpVersion('2026.9.19', '2026.10.1') < 0); assert.equal(cmpVersion('1.2', '1.2.0'), 0);
  assert.equal(behind(dev('a'), release), true);
  assert.equal(behind(dev('a', { client: null }), release), false); assert.equal(behind(dev('a'), null), false);
});

test('看得见屏幕：在线，并且没把权限关掉', () => {
  assert.equal(canSee(dev('a')), true);
  assert.equal(canSee(dev('a', { online: false })), false);
  assert.equal(canSee(dev('a', { client: { caps: ['fs'], tier: 'off' } })), false);
});

test('主人：名单里有的换成登录名，没读到名单时写编号', () => {
  assert.deepEqual([ownerName('admin', []), ownerName('u:river-ab12', users), ownerName('u:gone-1', users)], ['管理员', '溪流', 'gone-1']);
});

test('在线、上次在线、从未连接、已吊销', () => {
  assert.deepEqual([dev('a'), dev('a', { online: false, lastOfflineAt: iso(20 * H) }), dev('a', { online: false }), dev('a', { revoked: true })].map((d) => presence(d, now).text), ['在线', '昨天 18:00', '从未连接', '已吊销']);
});

test('名单：在线的在前，吊销的要打开才列、排在最后', () => {
  const list = [dev('gone', { revoked: true, online: false }), dev('off', { online: false }), dev('on', { owner: 'u:river-ab12', sameMachine: true })];
  assert.deepEqual(deviceItems(list, { users, release, revoked: false }).map((x) => x.id), ['on', 'off']);
  const all = deviceItems(list, { users, release, revoked: true });
  assert.deepEqual(all.map((x) => x.id), ['on', 'off', 'gone']);
  assert.equal(all[0].sub, '溪流 · Windows · 客户端 12.6.0');
  assert.deepEqual([all[0].tags, all[2].tags], [['与服务器同机', '可更新'], []]);
});

test('记录：配对的归在安全，生成配对码不列，两个接口的按时间排在一起', () => {
  const list = mergeAudit([{ t: iso(3 * H), ev: 'op', ok: true }, { t: iso(1 * H), ev: 'device_revoke' }], [{ t: iso(2 * H), ev: 'fail', why: 'bad-code' }, { t: iso(0), ev: 'mint' }]);
  assert.deepEqual(list.map((e) => e.ev), ['device_revoke', 'fail', 'op']);
  assert.deepEqual(list.filter(AUDIT.security).map((e) => e.ev), ['device_revoke', 'fail']);
  assert.deepEqual(list.filter(AUDIT.ops).map((e) => e.ev), ['op']);
});

test('一条记录写成字：失败的操作和被拒的访问标红', () => {
  const o = { who: (k) => ownerName(k, users), device: (id) => id.toUpperCase(), now };
  assert.deepEqual(auditLine({ t: iso(H), ev: 'op', device: 'a', op: 'shell', by: 'claude', ok: false, ms: 12, err: 'x' }, o), { at: '今天 13:00', what: '操作', on: 'A', text: 'shell · claude · 失败 · 12 ms · x', bad: true });
  assert.equal(auditLine({ t: iso(H), ev: 'op', ok: true, op: 'shell', ms: 1 }, o).bad, false);
  assert.equal(auditLine({ t: iso(H), ev: 'forward_create', port: 5173, by: 'u:river-ab12' }, o).text, '端口 5173 · 溪流');
  assert.deepEqual([auditLine({ t: iso(H), ev: 'fail', why: 'bad-code', ip: '192.0.2.4', pair: true }, o)].map((x) => [x.what, x.text, x.bad]), [['配对失败', '配对码错误 · 192.0.2.4', true]]);
  assert.equal(auditLine({ t: iso(H), ev: 'brand_new' }, o).what, 'brand_new');   // 以后加的事件照原名写，不丢
});

test('系统信息只列给了的几样，内存写用了多少', () => {
  assert.deepEqual(sysRows({ hostname: 'h', platform: 'win32', arch: 'x64', memTotal: 32 * 2 ** 30, memFree: 20 * 2 ** 30 }).map((x) => x.value), ['h', 'win32 x64', '12.0 / 32.0 GB']);
  assert.deepEqual(sysRows(null), []);
});
