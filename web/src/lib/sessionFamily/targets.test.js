// 会话协作工具的目标与链接查找（lib/sessionFamily/targets.js）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTarget, linkOfFamily, findLink, autoLinkForTool, spawnLinkForTool } from './targets.js';

test('to 的字面：四家前缀、工作组、调用号、parent、其余按 name', () => {
  assert.deepEqual(parseTarget('agy:0b7c'), { kind: 'session', agent: 'agy', id: '0b7c' });
  assert.deepEqual(parseTarget('codex:019a-xx'), { kind: 'session', agent: 'codex', id: '019a-xx' });
  assert.deepEqual(parseTarget('dimensio:s_1'), { kind: 'session', agent: 'dimensio', id: 's_1' });
  assert.deepEqual(parseTarget('claude:abc'), { kind: 'session', agent: 'claude', id: 'abc' });
  assert.deepEqual(parseTarget(' grp_0a1b2c3d '), { kind: 'group', id: 'grp_0a1b2c3d' });
  assert.deepEqual(parseTarget('call_0a1b2c3d'), { kind: 'call', id: 'call_0a1b2c3d' });
  assert.deepEqual(parseTarget('parent'), { kind: 'parent' });
  assert.deepEqual(parseTarget('gemini:x'), { kind: 'name', value: 'gemini:x' });
  assert.deepEqual(parseTarget('grp_xyz'), { kind: 'name', value: 'grp_xyz' });
  assert.deepEqual(parseTarget('fix-login'), { kind: 'name', value: 'fix-login' });
  assert.equal(parseTarget(''), null);
  assert.equal(parseTarget(undefined), null);
});

test('/api/collab/family 的一条换成统一形状；缺 agent 按 Claude', () => {
  assert.deepEqual(linkOfFamily({ id: 'a1', agent: 'agy', parent: 'c1', parentAgent: 'claude', title: 'T', name: 'n', at: 5, kind: 'fresh', root: 'c0' }),
    { child: 'a1', parent: 'c1', agent: 'agy', parentAgent: 'claude', title: 'T', name: 'n', at: 5 });
  assert.equal(linkOfFamily({ id: 'c2', parent: 'a1' }).agent, 'claude');
  // 新服务端带的调用号 / 自动开 / 卡片台账号原样带上
  assert.deepEqual(linkOfFamily({ id: 'a3', agent: 'agy', parent: 'c1', toolUseId: 'toolu_1', auto: true, task: 'task_00000001' }),
    { child: 'a3', parent: 'c1', agent: 'agy', parentAgent: 'claude', title: '', name: '', at: 0, toolUseId: 'toolu_1', auto: true, task: 'task_00000001' });
  assert.equal(linkOfFamily({ parent: 'x' }), null);
});

test('按 name / 标题找链接：先认这个父会话名下的、最新的优先；agent 给了只认这一家', () => {
  const links = [
    { child: 'a1', parent: 'p1', agent: 'agy', title: '录演示', name: 'demo' },
    { child: 'a2', parent: 'p2', agent: 'agy', title: '录演示', name: 'demo-2' },
    { child: 'x1', parent: 'p1', agent: 'codex', title: '审接口', name: 'api' },
    { child: '', parent: 'p1', agent: 'codex', title: '审接口', name: '' },
  ];
  assert.equal(findLink(links, { title: '录演示', parent: 'p1' }).child, 'a1');
  assert.equal(findLink(links, { title: '录演示', parent: 'p9' }).child, 'a2');
  assert.equal(findLink(links, { title: '录演示' }).child, 'a2');
  assert.equal(findLink(links, { name: 'api' }).child, 'x1');
  assert.equal(findLink(links, { title: '审接口', agent: 'agy' }), null);
  assert.equal(findLink(links, { title: '审接口', agent: 'codex' }).child, 'x1');   // 还没拿到 id 的那条不算
  assert.equal(findLink(links, {}), null);
});

test('自动开的别家会话：只认 auto、没有卡片台账号、不是 Claude 的那条', () => {
  const links = [
    { child: 'c1', toolUseId: 'tu1', auto: true, task: 'task_00000001', agent: 'claude' },
    { child: 'a1', toolUseId: 'tu2', auto: true, agent: 'agy' },
    { child: '', toolUseId: 'tu3', auto: true, agent: 'codex' },
    { child: 'a4', toolUseId: 'tu4', agent: 'agy' },
  ];
  assert.equal(autoLinkForTool(links, 'tu1'), null);
  assert.equal(autoLinkForTool(links, 'tu2').child, 'a1');
  assert.equal(autoLinkForTool(links, 'tu3').child, '');
  assert.equal(autoLinkForTool(links, 'tu4'), null);
  assert.equal(autoLinkForTool(links, ''), null);
});

test('按 toolUseId 找已开出的会话：任何一家都认（Claude 的链接不带 agent），没拿到会话 id 的不算，同一次调用取最后记下的', () => {
  const links = [
    { child: 'c1', parent: 'p', toolUseId: 'tu1', title: '写测试' },
    { child: '', parent: 'p', agent: 'agy', toolUseId: 'tu2', title: '录演示' },
    { child: 'x1', parent: 'p', agent: 'codex', toolUseId: 'tu3', title: '审接口' },
    { child: 'x2', parent: 'p', agent: 'codex', toolUseId: 'tu3', title: '审接口' },
    { child: 'a4', parent: 'p', agent: 'agy', toolUseId: 'tu4', auto: true },
  ];
  assert.equal(spawnLinkForTool(links, 'tu1').child, 'c1');
  assert.equal(spawnLinkForTool(links, 'tu2'), null);
  assert.equal(spawnLinkForTool(links, 'tu3').child, 'x2');
  assert.equal(spawnLinkForTool(links, 'tu4').child, 'a4');
  assert.equal(spawnLinkForTool(links, 'tu9'), null);
  assert.equal(spawnLinkForTool(links, ''), null);
  assert.equal(spawnLinkForTool(null, 'tu1'), null);
});

test('同一轮先被拒再重试成功：被拒的那次没有会话 id，不算开出来了；重试那次（另一次调用，或同一次调用后来补上 id）对得上', () => {
  // 另一次调用重试：tu1 被拒（只有 pending 的链接），tu2 开成了
  const links = [
    { child: '', parent: 'p', agent: 'codex', toolUseId: 'tu1', title: '审接口' },
    { child: 'x2', parent: 'p', agent: 'codex', toolUseId: 'tu2', title: '审接口' },
  ];
  assert.equal(spawnLinkForTool(links, 'tu1'), null);
  assert.equal(spawnLinkForTool(links, 'tu2').child, 'x2');
  // 同一次调用：先记下一条没有 id 的，重试成功后同一个 toolUseId 补上 id
  const again = [{ child: '', parent: 'p', agent: 'agy', toolUseId: 'tu3', title: '录演示' }];
  assert.equal(spawnLinkForTool(again, 'tu3'), null);
  again.push({ child: 'a3', parent: 'p', agent: 'agy', toolUseId: 'tu3', title: '录演示' });
  assert.equal(spawnLinkForTool(again, 'tu3').child, 'a3');
});
