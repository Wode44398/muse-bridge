// 重置卡：花掉就没了，所以钉住两件事：没真用掉时不说用掉了；没等到结果再试不会多扣一张。谁能碰见 ../routes/pool-cards.test.mjs。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as accounts from './accounts.mjs';
import { createHome } from './homes.mjs';
import { _setHostFactoryForTest, _resetHostsForTest } from './hosts.mjs';
import { _resetLimitsForTest, cooling, markLimited, resetCredits } from './limits.mjs';
import { cardsView, listResetCards, useResetCard, _resetCardsForTest } from './reset-cards.mjs';

const soon = () => Math.floor(Date.now() / 1000) + 3600;
const card = (id, more = {}) => ({ id, resetType: 'codexRateLimits', status: 'available', grantedAt: 1_798_000_000, expiresAt: 1_800_000_000, title: 'Full reset', description: null, ...more });
const limits = (used, credits) => ({ rateLimits: { limitId: 'codex', primary: { usedPercent: used, windowDurationMins: 300, resetsAt: soon() } }, rateLimitResetCredits: credits });

function setup(t, consume) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'codex-cards-'));
  const codexHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = path.join(dir, 'local');   // 别碰真的 ~/.codex
  accounts._setRegistryFileForTest(path.join(dir, 'accounts.json'));
  _resetLimitsForTest(); _resetHostsForTest(); _resetCardsForTest();
  const S = { used: 100, credits: { availableCount: 2, credits: [card('b', { expiresAt: 1_801_000_000 }), card('a')] }, calls: [] };
  const server = {
    id: 'cx-1', ready: true, readyAt: 1, proc: { pid: 1 }, turns: new Map(), serverRequests: new Map(), starting: null,
    async ensureStarted() {}, subscribe: () => () => {}, async stop() { return true; }, resetBackoff() {},
    status: () => ({ state: 'ready', pid: 1, activeTurns: 0, pendingServerRequests: 0, lastError: null }),
    async request(method, params) {
      if (method === 'account/rateLimits/read') return limits(S.used, params?.excludeResetCreditDetails ? { ...S.credits, credits: null } : S.credits);
      if (method === 'account/rateLimitResetCredit/consume') { S.calls.push(params); return consume(S, params); }
      return { account: { type: 'chatgpt', planType: 'plus', email: 'a@example.test' }, workspaceRouting: { chatgptAccountId: 'acct' } };
    },
  };
  _setHostFactoryForTest(() => server);
  const add = (id, more = {}) => { const home = createHome(id); mkdirSync(home, { recursive: true }); writeFileSync(path.join(home, 'auth.json'), '{}'); accounts.upsertAccount({ id, label: id, kind: 'chatgpt', home, ...more }); };
  add('cx-1');
  t.after(() => {
    _setHostFactoryForTest(null); _resetHostsForTest(); _resetLimitsForTest(); _resetCardsForTest();
    if (codexHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = codexHome;
    rmSync(dir, { recursive: true, force: true });
  });
  return { S, add };
}
const spend = (S, id) => { S.used = 0; S.credits = { availableCount: S.credits.availableCount - 1, credits: S.credits.credits.filter((c) => c.id !== id) }; return { outcome: 'reset' }; };

test('列出：只留可用的，快到期的在前，时间换成毫秒；张数一并记进名单', async (t) => {
  const { S } = setup(t);
  S.credits.credits.push(card('spent', { status: 'redeemed' }));
  const r = await listResetCards('cx-1');
  assert.deepEqual([r.count, r.cards.map((c) => c.id)], [2, ['a', 'b']]);
  assert.equal(r.cards[0].expiresAt, 1_800_000_000_000);
  assert.equal(resetCredits('cx-1'), 2);
});

test('只知道张数、读不到明细时给 null，不说成没有；真的没有给空表', () => {
  assert.deepEqual(cardsView({ availableCount: 3, credits: null }), { count: 3, cards: null });
  assert.deepEqual(cardsView({ availableCount: 1, credits: [] }), { count: 1, cards: null });
  assert.deepEqual(cardsView({ availableCount: 0, credits: null }), { count: 0, cards: [] });
  assert.equal(cardsView({ availableCount: 1, credits: [card('x', { expiresAt: null })] }).cards[0].expiresAt, null);
});

test('用掉指定的一张：解开冷却，带回新的额度与剩下的卡', async (t) => {
  const { S } = setup(t, (s, p) => spend(s, p.creditId));
  markLimited('cx-1', { until: Date.now() + 3600_000 });
  const r = await useResetCard('cx-1', { creditId: 'a' });
  assert.equal(S.calls[0].creditId, 'a');
  assert.deepEqual([r.outcome, r.count, r.cards.map((c) => c.id), r.limits.buckets[0].windows[0].usedPercent], ['reset', 1, ['b'], 0]);
  assert.equal(cooling('cx-1'), null);
});

test('无需重置、没有这张卡：报错，不解冷却', async (t) => {
  let outcome = 'nothingToReset';
  setup(t, () => ({ outcome }));
  markLimited('cx-1', { until: Date.now() + 3600_000 });
  await assert.rejects(useResetCard('cx-1', { creditId: 'a' }), (e) => e.status === 409 && e.code === 'nothingToReset');
  outcome = 'noCredit';
  await assert.rejects(useResetCard('cx-1', { creditId: 'a' }), (e) => e.status === 409 && e.code === 'noCredit');
  assert.ok(cooling('cx-1'));
});

test('没等到结果：不说用掉了；再试沿用同一个编号，得到结果后换新的', async (t) => {
  let step = 0;
  const { S } = setup(t, (s) => { step += 1; if (step === 1) throw new Error('rate limit reset consume timed out'); return step === 2 ? { ...spend(s, 'a'), outcome: 'alreadyRedeemed' } : spend(s, 'b'); });
  await assert.rejects(useResetCard('cx-1'), (e) => e.status === 502 && e.code === 'unknown');
  assert.equal((await useResetCard('cx-1', { idempotencyKey: 'other' })).outcome, 'alreadyRedeemed');
  await useResetCard('cx-1', { idempotencyKey: 'third' });
  const [a, b, c] = S.calls.map((x) => x.idempotencyKey);
  assert.equal(a, b); assert.notEqual(b, c);
  assert.ok(S.calls.every((x) => !('creditId' in x)));   // 上游不收空的 creditId
});

test('没等到结果后换了一张再点：先把上一次问清楚，那次用掉了就到此为止，不碰第二张', async (t) => {
  let step = 0;
  const { S } = setup(t, (s, p) => { step += 1; if (step === 1) { spend(s, p.creditId); throw new Error('timed out'); } return s.calls[0].idempotencyKey === p.idempotencyKey ? { outcome: 'alreadyRedeemed' } : spend(s, p.creditId || 'b'); });
  await assert.rejects(useResetCard('cx-1', { creditId: 'a', idempotencyKey: 'k1' }), (e) => e.code === 'unknown');
  const r = await useResetCard('cx-1', { idempotencyKey: 'k2' });   // 旧外壳：不指定哪一张，编号也是新的
  assert.deepEqual([r.outcome, r.count, S.calls[1].creditId], ['alreadyRedeemed', 1, 'a']);
});

test('上一次问清楚了没用成，这次点的是另一张：接着用这一张', async (t) => {
  let step = 0;
  const { S } = setup(t, (s, p) => { step += 1; if (step === 1) throw new Error('timed out'); return p.creditId === 'a' ? { outcome: 'noCredit' } : spend(s, p.creditId); });
  await assert.rejects(useResetCard('cx-1', { creditId: 'a', idempotencyKey: 'k1' }));
  assert.equal((await useResetCard('cx-1', { creditId: 'b', idempotencyKey: 'k1' })).outcome, 'reset');
  assert.deepEqual(S.calls.map((x) => x.creditId), ['a', 'a', 'b']);
  assert.notEqual(S.calls[2].idempotencyKey, S.calls[0].idempotencyKey);   // 两张卡不能共用一个编号
});

test('用成了、回包没送到：带同一个编号再来照用成了答，不再扣；换了编号才是要用下一张', async (t) => {
  const { S } = setup(t, (s, p) => spend(s, s.credits.credits.at(-1).id));
  await useResetCard('cx-1', { idempotencyKey: 'k1' });
  const r = await useResetCard('cx-1', { idempotencyKey: 'k1' });
  assert.deepEqual([r.outcome, r.count, S.calls.length], ['reset', 1, 1]);
  await useResetCard('cx-1', { idempotencyKey: 'k2' });
  assert.equal(S.calls.length, 2);
});

test('同一个 ChatGPT 账号的另一份登录一起解冷却；登录失效的那种不动', async (t) => {
  const { add } = setup(t, (s, p) => spend(s, p.creditId));
  const same = { chatgptAccountId: 'acct', email: 'a@example.test' }, until = Date.now() + 3600_000;
  accounts.upsertAccount({ id: 'cx-1', ...same }); add('cx-2', same); add('cx-3', same); add('cx-4', { chatgptAccountId: 'other', email: 'b@example.test' });
  for (const id of ['cx-1', 'cx-2', 'cx-4']) markLimited(id, { until }); markLimited('cx-3', { until, reason: 'auth' });
  await useResetCard('cx-1', { creditId: 'a' });
  assert.deepEqual(['cx-1', 'cx-2', 'cx-3', 'cx-4'].map((id) => !!cooling(id)), [false, false, true, true]);
});

test('同一个账号同时只用一张', async (t) => {
  let go; const wait = new Promise((r) => { go = r; });
  const { S } = setup(t, async (s, p) => { await wait; return spend(s, p.creditId); });
  const first = useResetCard('cx-1', { creditId: 'a' });
  await assert.rejects(useResetCard('cx-1', { creditId: 'b' }), (e) => e.code === 'busy');
  go(); await first;
  assert.equal(S.calls.length, 1);
});

test('API Key、停用、没登录的账号：不起进程，直接说明', async (t) => {
  const { add, S } = setup(t);
  add('cx-key', { kind: 'apikey' }); add('cx-off', { disabled: true }); add('cx-new', { pending: true });
  for (const [id, code] of [['cx-key', 'no-cards'], ['cx-off', 'account-disabled'], ['cx-new', 'not-signed-in']]) {
    await assert.rejects(listResetCards(id), (e) => e.code === code);
    await assert.rejects(useResetCard(id), (e) => e.code === code);
  }
  await assert.rejects(listResetCards('nope'), (e) => e.status === 404);
  assert.equal(S.calls.length, 0);
});
