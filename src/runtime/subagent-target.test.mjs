// 子 agent 点名的型号能不能用（subagent-target.mjs）：能用的写成注册表里的 id，用不了的说清是哪个、为什么、有哪些可选。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-subagent-target-'));
process.env.BRIDGE_DATA_ROOT = tmp;
test.after(() => rmSync(tmp, { recursive: true, force: true }));

const P = await import('./claude-providers.mjs');
const { checkSubagentTarget, isClaudeName } = await import('./subagent-target.mjs');

const add = (name, models, over = {}, owner) => P.createProvider({ name, baseUrl: 'https://api.example.com/anthropic', apiKey: 'k', models, ...over }, owner);
const a = add('甲', [{ id: 'big-1' }, { id: 'Mixed-Case' }, { id: 'dup' }, { id: 'off-own', enabled: false }]);
const b = add('乙', [{ id: 'mimo-flash' }, { id: 'dup' }, { id: 'mixed-case' }, { id: 'off-1', enabled: false }, { id: 'draw-1', kind: 'other' }]);
const closed = add('丙', [{ id: 'sleepy' }], { enabled: false });
const home = { provider: P.getProvider(a.id), mainId: 'big-1' };
const ask = (name, over = {}) => checkSubagentTarget(name, { owner: P.HOST_OWNER, ...home, ...over });

test('没点名、主模型、本服务的型号：放行，写成注册表里的 id', () => {
  for (const v of ['', undefined, null]) assert.deepEqual(ask(v), { ok: true, name: v });
  assert.deepEqual(ask('big-1'), { ok: true, name: 'big-1' });
  assert.deepEqual(ask('BIG-1[1m]'), { ok: true, name: 'big-1' });
  assert.deepEqual(ask('mixed-case'), { ok: true, name: 'Mixed-Case' }, '别的服务有只差大小写的同名型号时，仍用本服务那个');
  assert.deepEqual(ask('dup'), { ok: true, name: 'dup' });
});

test('别的服务：全服唯一的裸名字与 custom: 写法放行', () => {
  assert.deepEqual(ask('MIMO-flash'), { ok: true, name: 'mimo-flash' });
  const id = P.customModelId(b.id, 'mimo-flash');
  assert.deepEqual(ask(id), { ok: true, name: id });
  assert.deepEqual(ask(id + '[1m]'), { ok: true, name: id });
});

test('Claude 型号与别名原样放行', () => {
  for (const v of ['claude-fable-5', 'claude-haiku-4-5', 'opus', 'sonnet[1m]', 'opusplan', 'haiku', 'default', 'inherit']) {
    assert.deepEqual(ask(v), { ok: true, name: v });
    assert.deepEqual(checkSubagentTarget(v, { owner: P.HOST_OWNER }), { ok: true, name: v });
  }
  assert.equal(isClaudeName('zz-haiku-typo'), false);
  assert.equal(isClaudeName('defaulted'), false);
});

test('custom: 与 auto: 写错：不管是不是子 agent 发的都报错', () => {
  const cases = [
    ['custom:h-12345678:big-1', 'format', /「custom:h-12345678:big-1」格式无效.*custom:p-<服务标识>:<型号>/],
    ['custom:', 'format', /格式无效/],
    ['custom:p-00000000:big-1', 'missing', /「custom:p-00000000:big-1」不存在/],
    [P.customModelId(b.id, 'nope'), 'missing', /不存在/],
    [P.customModelId(b.id, 'off-1'), 'disabled', /已停用/],
    [P.customModelId(closed.id, 'sleepy'), 'disabled', /已停用/],
    ['auto:xyz', 'auto', /「auto:xyz」不是有效的档位.*auto:top、auto:hard、auto:normal、auto:light/],
  ];
  for (const [name, why, re] of cases) for (const background of [false, true]) {
    const r = ask(name, { background });
    assert.equal(r.ok, false, name);
    assert.equal(r.why, why, name);
    assert.match(r.message, re);
    assert.match(r.message, /请求未发送/);
  }
});

test('裸名字不存在、重名、停用、不是对话型号：子 agent 报错，后台请求照旧', () => {
  const official = (name, over) => checkSubagentTarget(name, { owner: P.HOST_OWNER, ...over });
  const cases = [
    [ask, 'nope-model', 'missing', /「nope-model」不存在/],
    [ask, 'zz-haiku-typo', 'missing', /不存在/],
    [ask, 'off-1', 'disabled', /「off-1」已停用/],
    [ask, 'off-own', 'disabled', /已停用/],
    [ask, 'draw-1', 'kind', /「draw-1」不支持对话/],
    [official, 'dup', 'ambiguous', /多个服务提供模型「dup」/],
  ];
  for (const [f, name, why, re] of cases) {
    const r = f(name);
    assert.equal(r.ok, false, name);
    assert.equal(r.why, why, name);
    assert.match(r.message, re);
    assert.deepEqual(f(name, { background: true }), { ok: true, name });
  }
  const dup = official('dup').message;
  assert.ok(dup.includes(P.customModelId(a.id, 'dup')) && dup.includes(P.customModelId(b.id, 'dup')), dup);
});

test('报错带可选型号：最多 5 个，同一服务的、名字相近的在前；不列停用的', () => {
  const many = add('丁', Array.from({ length: 9 }, (_, i) => ({ id: `many-${i + 1}` })));
  try {
    const names = (r) => /可用模型包括：(.+)。$/.exec(r.message)[1].split('、');
    const near = names(ask('mimo-flush'));
    assert.equal(near.length, 5);
    assert.equal(near[0], 'mimo-flash');
    assert.ok(names(ask(P.customModelId(many.id, 'manny'))).every((x) => x.startsWith('many-')));
    const own = names(ask('zzz', { provider: P.getProvider(many.id), mainId: 'many-1' }));
    assert.ok(own.every((x) => x.startsWith('many-')), '一样近时先列会话自己那个服务的：' + own);
    assert.ok(!ask('nope').message.includes('off-1'));
  } finally { P.deleteProvider(many.id); }
});

test('过长、带换行的名字不会原样进报错', () => {
  const r = ask('x'.repeat(500) + '\n第二行');
  assert.ok(!r.message.includes('\n'));
  assert.ok(!r.message.includes('x'.repeat(121)));
});

test('成员：看不见的服务一律答「不存在」，不提它的存在，也不指去服务器设置', () => {
  const alice = 'u:alice';
  const own = add('Mine', [{ id: 'mine-1' }], {}, alice);
  try {
    const at = (name, over) => checkSubagentTarget(name, { owner: alice, provider: P.getProvider(own.id, alice), mainId: 'mine-1', ...over });
    assert.equal(at('mine-1').ok, true);
    for (const name of ['mimo-flash', 'off-1', 'dup', P.customModelId(b.id, 'mimo-flash')]) {
      const r = at(name);
      assert.equal(r.why, 'missing', name);
      assert.doesNotMatch(r.message, /设置|模型中心|乙/);
      assert.match(r.message, /请更换模型名称。可用模型包括：mine-1。$/);
    }
  } finally { P.deleteProvider(own.id, alice); }
});

test('一个可用型号都没有时不写空清单', () => {
  const r = checkSubagentTarget('nope', { owner: 'u:nobody' });
  assert.equal(r.why, 'missing');
  assert.doesNotMatch(r.message, /可用模型/);
});
