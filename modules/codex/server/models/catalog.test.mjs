import test from 'node:test';
import assert from 'node:assert/strict';
import { clampTurn, supports, normalizeModel, _setCatalogForTest, _resetCatalogForTest } from './catalog.mjs';
import { CODEX_MODEL_DEFAULT } from '@bridge/core/config/capabilities.mjs';

const RAW = [
  { id: 'gpt-a', model: 'gpt-a', displayName: 'A', description: '', hidden: false, isDefault: false, defaultReasoningEffort: 'medium',
    supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'high' }], serviceTiers: [{ id: 'priority', name: 'Fast', description: '' }] },
  { id: 'gpt-b', model: 'gpt-b', displayName: 'B', description: '', hidden: false, isDefault: true, defaultReasoningEffort: 'low',
    supportedReasoningEfforts: [{ reasoningEffort: 'low' }], serviceTiers: [] },
];

test('目录夹紧：模型不在目录里换成默认模型；effort / Fast 按所选模型', (t) => {
  t.after(_resetCatalogForTest);
  _setCatalogForTest('cx-1', RAW);
  assert.deepEqual(clampTurn('cx-1', { model: 'gpt-a', effort: 'high', serviceTier: 'priority' }), { model: 'gpt-a', effort: 'high', serviceTier: 'priority', source: 'catalog' });
  assert.deepEqual(clampTurn('cx-1', { model: 'gpt-a', effort: 'ultra', serviceTier: 'bogus' }), { model: 'gpt-a', effort: 'medium', serviceTier: null, source: 'catalog' });
  assert.deepEqual(clampTurn('cx-1', { model: 'gpt-zzz', effort: 'high', serviceTier: 'priority' }), { model: 'gpt-b', effort: 'low', serviceTier: null, source: 'catalog' });
  assert.equal(supports('cx-1', 'gpt-a'), true);
  assert.equal(supports('cx-1', 'gpt-zzz'), false);
  assert.equal(supports('cx-unknown', 'anything'), true, '目录未知时不挡');
});

test('目录还没拿到：退回静态能力表', () => {
  const r = clampTurn('cx-none', { model: 'not-a-model', effort: 'nope', serviceTier: 'priority' });
  assert.equal(r.source, 'static');
  assert.equal(r.model, CODEX_MODEL_DEFAULT);
});

test('规整：缺 model 的丢掉；强度与服务档字段改成前端用的形状', () => {
  assert.equal(normalizeModel({ id: 'x' }), null);
  const m = normalizeModel(RAW[0]);
  assert.deepEqual(m.supportedReasoningEfforts.map((e) => e.effort), ['low', 'medium', 'high']);
  assert.deepEqual(m.serviceTiers, [{ id: 'priority', name: 'Fast' }]);
});
