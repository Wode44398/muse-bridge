import test from 'node:test';
import assert from 'node:assert/strict';
import { effortValue, learnEfforts } from './efforts.mjs';

test('强度：内置档放行；目录里出现的新档登记后放行；乱写的、none / minimal 不发', () => {
  assert.equal(effortValue('ultra'), 'ultra');
  assert.equal(effortValue('persistent2'), undefined);
  learnEfforts([{ effort: 'persistent2' }, 'deep_think', { effort: 'Bad Name' }, { effort: 'none' }, null]);
  assert.equal(effortValue('persistent2'), 'persistent2');
  assert.equal(effortValue('deep_think'), 'deep_think');
  assert.equal(effortValue('Bad Name'), undefined);
  assert.equal(effortValue('none'), undefined);
  assert.equal(effortValue('minimal'), undefined);
  assert.equal(effortValue('bogus'), undefined);
  assert.equal(effortValue(undefined), undefined);
});
