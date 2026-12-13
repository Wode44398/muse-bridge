// 集成修补 E2：从没往来过的 <agent>:<id>——内核的 agentOf 会把它当 Claude；解析出的那一家要显式带下去，
// 发起方 / 目标的标题与状态按显式的那一家问驱动。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.BRIDGE_DATA_ROOT = mkdtempSync(path.join(tmpdir(), 'family-e2-root-'));
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const F = await import('./session-family.mjs');
const { tryStartGen } = await import('./gen.mjs');
const { _clearSpacesCache, _setPluginStoreFile } = await import('../collab/spaces.mjs');

const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const SID_RE = /^[a-z]+-sess-[0-9]{4}$/;
const fake = (agent, title, st = 'idle') => ({
  agent, label: agent, live: () => [], caps: { steer: true, idRe: SID_RE }, available: () => true,
  state: () => st, title: () => title, report: () => title + ' 的回答', sessionCwd: () => '',
  spawn: async () => ({ ok: false }), deliver: async () => ({ ok: true, how: 'woke' }),
});

let dir, ctx, n = 0;
beforeEach(() => {
  F._resetFamily();
  _clearSpacesCache();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = mkdtempSync(path.join(tmpdir(), 'family-e2-'));
  _setPluginStoreFile(path.join(dir, 'no-plugin-store.json'));
  ctx = { key: 'e2-' + (++n), kind: 'admin', dataDir: dir, claudeProjects: path.join(dir, 'projects.json'), configDir: path.join(dir, 'cfg'), cwd: dir, agents: ['claude', 'agy', 'codex'] };
});

test('chat.send 直接点名：发起方是从没往来过的 agy 会话——信封里的标题问 agy 的驱动，带 agent="agy"', async () => {
  F._setDriverForTest('agy', fake('agy', 'agy 那个会话'));
  const G = 'agy-sess-0001';
  assert.equal(F.agentOf(ctx, G), 'claude', '前提：内核认不出它是哪家的');
  const steered = [];
  tryStartGen(ctx.key, { sessionId: B, done: false, events: [], subscribers: new Set(), steer: (m) => { steered.push(m.message); return true; } });
  const r = await F.sendFor(ctx, { agent: 'agy', sid: G, cwd: dir }, { to: `claude:${B}`, text: '你好', direct: true, receipt: true });
  assert.equal(r.how, 'inserted');
  assert.match(steered[0], /<session-message from="agy-sess-0001" name="" title="agy 那个会话" relation="linked" agent="agy" call="call_[0-9a-f]{8}" nonce=/);
});

test('infoFor：协作空间里按 <agent>:<id> 问一个从没往来过的 Codex 会话——agent / 标题 / 状态 / 回答都按 Codex 问', async () => {
  const space = path.join(dir, 'space');
  mkdirSync(space, { recursive: true });
  writeFileSync(path.join(dir, 'collab-spaces.json'), JSON.stringify({ v: 1, spaces: [{ path: space, since: 1, askFirst: false, agents: null, limits: null }] }));
  _clearSpacesCache();
  const X = 'codex-sess-0007';
  F._setDriverForTest('codex', { ...fake('codex', 'Codex 线程', 'working'), sessionCwd: () => space });
  const info = await F.infoFor(ctx, { agent: 'claude', sid: B, cwd: space }, { ids: [`codex:${X}`] });
  assert.deepEqual(info[`codex:${X}`], { agent: 'codex', title: 'Codex 线程', state: 'working', report: 'Codex 线程 的回答' });
  assert.equal(F.agentOf(ctx, X), 'claude', '问一下不留往来记录：agentOf 仍认不出，靠显式带下去');
  assert.equal(await F.sessionTitleOf(ctx, X, 'codex'), 'Codex 线程', 'sessionTitleOf 也收显式的那一家');
});
