// 开跑时写进台账的「服务端自己发的」标记：进程死在启动准备阶段时，据它决定请不请用户重新发送（runtime/inflight.mjs）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { initInflight } from '../../runtime/inflight.mjs';
import { announceStart } from './turn-ledger.mjs';

const root = mkdtempSync(path.join(tmpdir(), 'turn-ledger-'));
test.after(() => rmSync(root, { recursive: true, force: true }));
initInflight(root);

const from = (kind) => ({ origin: { kind, from: [] } });
let n = 0;
/** 开一轮，返回落在台账上的标记。 */
function ledger(turn) {
  const sessionId = 's-' + (++n), ctx = { key: 'admin', cwd: root };
  announceStart({ plan: { sessionId, ctx, family: turn.family }, announced: new Map(), gen: { sessionId, startedAt: Date.now(), ...turn } });
  return JSON.parse(readFileSync(path.join(root, 'inflight-runs.json'), 'utf8')).find((r) => r.sessionId === sessionId).auto;
}

test('自动「继续」与空闲压缩记成自动；人发的、定时任务的不记', () => {
  assert.equal(ledger({ autoTurn: true }), true);
  assert.equal(ledger({ autoTurn: true, family: from('idle-compact') }), true);
  assert.equal(ledger({}), undefined);
  assert.equal(ledger({ autoTurn: true, family: from('routine') }), undefined);
});
