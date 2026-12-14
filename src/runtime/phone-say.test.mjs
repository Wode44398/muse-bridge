// 模型的话推到手机外壳：文字清洗、只推给这一轮动过的设备、中间的话 / 最后的答复 / 出错 / 收起的时机、失败不抛。
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(os.tmpdir(), 'bridge-phonesay-'));
const { cleanSayText, phoneSayTap, phoneTurnEnd, __resetSayForTest } = await import('./phone-say.mjs');
const { handleControlNext, handleControlResult, requestPhoneControl, listDevices, __resetForTest } = await import('./phone-control.mjs');

const identify = () => ({ kind: 'admin' });
function mkReq(url, body) {
  const req = new EventEmitter();
  req.url = url; req.headers = { 'user-agent': 'Dalvik/2.1.0 (Linux; U; Android 17; SM-F9760 Build/X)' };
  if (body !== undefined) setImmediate(() => { req.emit('data', Buffer.from(JSON.stringify(body))); req.emit('end'); });
  return req;
}
function mkRes() { const r = { ended: false }; r.writeHead = (s) => { r.status = s; return r; }; r.end = (b) => { r.body = b || ''; r.ended = true; }; return r; }
function phone(devId, { api = 3, fail = null } = {}) {
  const cmds = [];
  let stopped = false;
  (async () => {
    while (!stopped) {
      const res = mkRes();
      await handleControlNext(mkReq('/api/phone-control/next?wait=200&device=' + devId + (api ? '&api=' + api : '')), res, { identify });
      while (!res.ended) await new Promise((r) => setTimeout(r, 5));
      if (res.status !== 200) continue;
      const cmd = JSON.parse(res.body);
      cmds.push(cmd);
      const bad = fail && fail(cmd.op);
      await handleControlResult(mkReq('/api/phone-control/result?device=' + devId, bad ? { cmdId: cmd.cmdId, ok: false, error: bad } : { cmdId: cmd.cmdId, ok: true, result: cmd.op === 'say' || cmd.op === 'shell' ? null : { ok: 1 } }), mkRes(), { identify });
    }
  })();
  return { cmds, said: () => cmds.filter((c) => c.op === 'say' || c.op === 'shell').map((c) => ({ op: c.op, ...c.args })), stop: async () => { stopped = true; await new Promise((r) => setTimeout(r, 250)); } };
}
const settle = () => new Promise((r) => setTimeout(r, 120));
const touch = (devId, owner, agent = 'claude') => requestPhoneControl({ genKey: 'admin', deviceId: 'd:' + devId, op: 'tap', args: { by: 'coord', x: 0.5, y: 0.5, observe: 'none' }, timeoutMs: 2000, owner, ownerLabel: '「订外卖」', agent });
const strip = (list) => list.map(({ _owner, _agent, _label, ...rest }) => rest);
const fresh = () => { __resetForTest(); __resetSayForTest(); };

test('文字清洗：去 Markdown、压成一段、超过 400 字截断加「…」', () => {
  assert.equal(cleanSayText('## 结果\n\n- **已下单**：`黄焖鸡`\n- 见 [订单](https://x.y/1)\n\n> 预计 30 分钟'), '结果 已下单：黄焖鸡 见 订单 预计 30 分钟');
  assert.equal(cleanSayText('```js\nconst a = 1;\n```'), 'const a = 1;');
  assert.equal(cleanSayText('| 名称 | 价格 |\n|---|---|\n| 米饭 | 2 |'), '名称 价格 米饭 2');
  assert.equal(cleanSayText('snake_case_name 与 *重点* 与 ~~删掉~~ 与 ![图](a.png)'), 'snake_case_name 与 重点 与 删掉 与 图');
  assert.equal(cleanSayText('  \n\t '), '');
  const long = cleanSayText('字'.repeat(450));
  assert.equal([...long].length, 401);
  assert.ok(long.endsWith('…'));
  assert.equal(cleanSayText('😀'.repeat(401)).length, 400 * 2 + 1, '按字符截，不劈开表情');
});

test('动过手机之后：工具之间的话推 final:false，最后的答复推 final:true/done，然后放租约；动手机之前说的不推', async () => {
  fresh();
  const p = phone('say00001');
  await settle();
  phoneSayTap('admin', 'sessS', { type: 'text', text: '我先看看' });
  phoneSayTap('admin', 'sessS', { type: 'text', text: '手机。' });
  phoneSayTap('admin', 'sessS', { type: 'tool', name: 'mcp__phoneControl__phone_tap' });
  await touch('say00001', 'sessS');
  phoneSayTap('admin', 'sessS', { type: 'text', text: '已打开**美团**，' });
  phoneSayTap('admin', 'sessS', { type: 'text', text: '接着搜索。' });
  phoneSayTap('admin', 'sessS', { type: 'tool', name: 'mcp__phoneControl__phone_input' });
  phoneSayTap('admin', 'sessS', { type: 'tool', name: 'x' });   // 连着的工具调用：没有攒着的话就不推
  phoneSayTap('admin', 'sessS', { type: 'text', text: '订好了，预计 30 分钟送到。' });
  phoneSayTap('admin', 'sessS', { type: 'done', result: '订好了' });
  await settle();
  assert.deepEqual(strip(p.said()), [
    { op: 'say', text: '已打开美团，接着搜索。', final: false },
    { op: 'say', text: '订好了，预计 30 分钟送到。', final: true, state: 'done' },
  ]);
  assert.equal(p.said()[0]._agent, 'claude');
  assert.equal(p.said()[0]._owner, 'sessS');
  assert.equal(p.said()[0]._label, '「订外卖」');
  assert.equal(listDevices('admin')[0].lease, null, '轮末放了租约');
  // 下一轮没再动手机：说什么都不推
  phoneSayTap('admin', 'sessS', { type: 'text', text: '还有别的吗' });
  phoneSayTap('admin', 'sessS', { type: 'done' });
  await settle();
  assert.equal(p.said().length, 2);
  await p.stop();
  fresh();
});

test('只推给这一轮动过的那台；旧 apk 动过也不推；没有可说的就推 shell release', async () => {
  fresh();
  const a = phone('saydevA1');
  const b = phone('saydevB1');
  const old = phone('saydevO1', { api: 0 });
  await settle();
  await touch('saydevA1', 'sessM');
  await touch('saydevO1', 'sessM');
  phoneSayTap('admin', 'sessM', { type: 'done', result: '' });
  await settle();
  assert.deepEqual(strip(a.said()), [{ op: 'shell', event: 'release' }]);
  assert.deepEqual(b.said(), [], '没动过的那台不推');
  assert.deepEqual(old.said(), [], '旧 apk 不认 say / shell');
  await Promise.all([a.stop(), b.stop(), old.stop()]);
  fresh();
});

test('出错结束推一句原因（state:err）；被停推 shell release；子 agent 的话推 final:false；commentary 换条目就分段', async () => {
  fresh();
  const p = phone('sayerr01');
  await settle();
  await touch('sayerr01', 'sessE', 'codex');
  phoneSayTap('admin', 'sessE', { type: 'commentary', itemId: 'm1', text: '先打开设置' });
  phoneSayTap('admin', 'sessE', { type: 'commentary', itemId: 'm2', text: '再找蓝牙' });
  phoneSayTap('admin', 'sessE', { type: 'agent_msg', kind: 'text', text: '子 agent：已进入蓝牙页' });
  phoneSayTap('admin', 'sessE', { type: 'text', text: '蓝牙已' });
  phoneSayTap('admin', 'sessE', { type: 'error', message: 'Codex 调用失败：额度用完了' });
  await settle();
  assert.deepEqual(strip(p.said()), [
    { op: 'say', text: '先打开设置', final: false },
    { op: 'say', text: '再找蓝牙', final: false },
    { op: 'say', text: '子 agent：已进入蓝牙页', final: false },
    { op: 'say', text: '蓝牙已', final: false },
    { op: 'say', text: 'Codex 调用失败：额度用完了', final: true, state: 'err' },
  ]);
  assert.equal(p.said()[0]._agent, 'codex');
  // 被停：事件被压下的轮由轮次收尾兜底
  await touch('sayerr01', 'sessE', 'codex');
  phoneSayTap('admin', 'sessE', { type: 'text', text: '正在' });
  phoneTurnEnd('admin', 'sessE');
  phoneTurnEnd('admin', 'sessE');   // 重复收尾不再推
  await settle();
  assert.deepEqual(strip(p.said()).slice(5), [{ op: 'say', text: '正在', final: false }, { op: 'shell', event: 'release' }]);
  // interrupted 事件同样收起
  await touch('sayerr01', 'sessE', 'codex');
  phoneSayTap('admin', 'sessE', { type: 'interrupted' });
  await settle();
  assert.deepEqual(strip(p.said()).slice(7), [{ op: 'shell', event: 'release' }]);
  await p.stop();
  fresh();
});

test('推送失败吞掉：手机回错误 / 不在线都不抛，也不影响轮末放租约', async () => {
  fresh();
  const p = phone('sayfail1', { fail: (op) => (op === 'say' || op === 'shell' ? '未知操作：' + op : null) });
  await settle();
  await touch('sayfail1', 'sessF');
  assert.doesNotThrow(() => phoneSayTap('admin', 'sessF', { type: 'text', text: '好的' }));
  assert.doesNotThrow(() => phoneSayTap('admin', 'sessF', { type: 'done' }));
  await settle();
  assert.equal(listDevices('admin')[0].lease, null);
  await p.stop();
  assert.doesNotThrow(() => phoneSayTap('admin', null, { type: 'text', text: 'x' }));
  assert.doesNotThrow(() => phoneSayTap('admin', 'sessF', null));
  fresh();
});
