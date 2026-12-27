import test from 'node:test';
import assert from 'node:assert/strict';
import { PAGES } from '../manifest/index.js';
import { claude } from '../manifest/make.js';
import { fracToPct, pctToFrac } from './convert.js';
import { adaptersOf, refsOf, splitRef } from './refs.js';

test('只切第一个点', () => assert.deepEqual(splitRef('studio.defaults.image'), ['studio', 'defaults.image']));

test('页、条件、小动作、面板条目里引用的都算，动作不算', () => {
  const page = { id: 'x/y', group: 'device', title: '', value: 'a.sum', when: [{ any: [[{ is: 'b.on' }], [{ not: [{ is: 'c.on' }] }]] }], arg: { title: 'a.name', exists: 'a.exists' },
    sections: [{ id: 's', when: [{ is: 'd.on' }], acts: [{ id: 'r', label: '', act: 'z.r', when: [{ is: 'j.can' }] }], rows: [claude('keepAwake'), { type: 'list', id: 'l.l', label: '', items: 'e.items', sub: { ref: 'f.note' } },
      { type: 'status', id: 's.s', label: '', bind: 'g.v', acts: [{ id: 'go', label: '', act: 'h.go', when: [{ is: 'i.can' }] }] }, { type: 'action', id: 'z.z', label: '', act: 'z.run' }, { type: 'panel', id: 'p.p', panel: 'P', uses: ['k.v'] }] }] };
  assert.deepEqual([...refsOf(page)].sort(), ['a.exists', 'a.name', 'a.sum', 'b.on', 'c.on', 'claude.keepAwake', 'd.on', 'e.items', 'f.note', 'g.v', 'i.can', 'j.can', 'k.v']);
  assert.deepEqual(adaptersOf(page).sort(), ['a', 'b', 'c', 'claude', 'd', 'e', 'f', 'g', 'i', 'j', 'k']);
});

test('面板写明的键也算：进页时要替它取数', () => {
  assert.deepEqual([...refsOf({ id: 'x/y', group: 'device', title: '', sections: [{ id: 's', rows: [{ type: 'panel', id: 'p.p', panel: 'P', uses: ['a.one', 'b.two'] }] }] })], ['a.one', 'b.two']);
});

test('通知、通用两页各只用自己的适配层', () => {
  const of = (id) => adaptersOf(PAGES.find((p) => p.id === id));
  assert.deepEqual(of('device/notify'), ['notify']);
  assert.deepEqual(of('device/general'), ['general']);
});

test('比例和百分数来回换', () => {
  assert.equal(fracToPct(0.8), 80);
  assert.equal(fracToPct(null), null);
  assert.equal(pctToFrac(80), 0.8);
  assert.equal(pctToFrac(0), null);
  assert.equal(pctToFrac(null), null);
  for (let n = 1; n <= 100; n++) assert.equal(fracToPct(pctToFrac(n)), n);
});
