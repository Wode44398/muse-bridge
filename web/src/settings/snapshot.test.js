// 九种身份各看得见哪些页、哪些行，存在 snapshots/<清单名>.json 里。改了清单就要重写并一起提交，审查时看得出多了什么、少了什么。
//   SETTINGS_SNAPSHOT=write node --test web/src/settings/snapshot.test.js
// 「旧版」是还没搬的页。「行 ? 条件」：要看数据才定；「行 | 条件」：有条件，这个身份已经满足。行后写着类型、和行 id 不同的键、去处、要不要确认。
// shell.json 记根页上各组顶上、末尾的行。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { FILES, GROUPS, PAGES } from './manifest/index.js';
import { HERE, WHO, makeCx, outline, outlineGroups } from './testkit.js';

const DIR = new URL('snapshots/', HERE);
const WRITE = process.env.SETTINGS_SNAPSHOT === 'write';

const flat = (o) => new Set(Object.entries(o || {}).flatMap(([page, rows]) => (Array.isArray(rows) ? [page, ...rows.map((r) => `${page} › ${r}`)] : [`${page}（${rows}）`])));
const changes = (was, now) => [...[...flat(now)].filter((x) => !flat(was).has(x)).map((x) => '多了 ' + x), ...[...flat(was)].filter((x) => !flat(now).has(x)).map((x) => '少了 ' + x)];

const PARTS = { ...Object.fromEntries(Object.entries(FILES).map(([name, pages]) => [name, (cx) => outline(cx, pages)])), shell: (cx) => outlineGroups(cx) };
for (const [name, look] of Object.entries(PARTS)) {
  test(`${name}：九种身份看得见的和存档一致`, () => {
    const now = Object.fromEntries(Object.entries(WHO).map(([who, cx]) => [who, look(cx)]));
    const file = new URL(`${name}.json`, DIR);
    if (WRITE) { writeFileSync(file, JSON.stringify(now, null, 1) + '\n'); return; }
    const was = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    const diff = Object.keys(WHO).flatMap((who) => changes(was[who], now[who]).map((x) => `${who}：${x}`));
    assert.equal(diff.length, 0, `\n${diff.join('\n')}\n是有意改的就重写存档，连同清单一起提交：SETTINGS_SNAPSHOT=write node --test web/src/settings/snapshot.test.js`);
    assert.deepEqual(was, now, '次序变了，重写存档');
  });
}

test('存档和清单一一对应，身份九种', () => {
  assert.equal(Object.keys(WHO).length, 9);
  assert.deepEqual(readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort(), Object.keys(PARTS).sort());
});

test('条件写反、放宽、改绑、去掉确认，快照都看得出', () => {
  const admin = makeCx({ on: 'android', probes: ['serverAdmin'] }), member = makeCx({ who: ['member'], on: 'android' });
  const notify = PAGES.find((p) => p.id === 'device/notify');
  const look = (page) => JSON.stringify([admin, member].map((cx) => outline(cx, [page])));
  /** 改一处，前后要不一样 */
  const seen = (what, base, edit) => { const p = structuredClone({ ...base, title: 'x' }); edit(p); assert.notEqual(look(p), look({ ...base, title: 'x' }), what); };
  const row = (p, id) => p.sections.flatMap((s) => s.rows).find((r) => r.id === id);
  assert.equal(look(structuredClone(notify)), look(notify), '没改时一样');
  seen('整节的条件取反', notify, (p) => { p.sections[1].when = [{ not: [{ is: 'notify.on' }] }]; });
  seen('一行的条件取反', notify, (p) => { row(p, 'notify.tone').when = [{ not: [{ is: 'notify.sound' }] }]; });
  seen('去掉行内小动作的条件', notify, (p) => { delete row(p, 'notify.battery').acts[0].when; });
  seen('绑到别的键', notify, (p) => { row(p, 'notify.on').bind = 'notify.sound'; });
  seen('加一个谁都看得见的浮起动作', notify, (p) => { p.dock = [{ type: 'action', id: 'notify.wipe', label: 'x', act: 'notify.wipe' }]; });
  seen('条件里的身份放宽，本来就满足的人那里也看得出', { ...notify, when: [{ who: ['member', 'admin'] }] }, (p) => { delete p.when; });

  const base = { id: 'x/p', group: 'me', title: 'x', tabs: [{ id: 'a', title: 'a', when: [{ who: 'admin' }] }, { id: 'b', title: 'b' }], sections: [
    { id: 'one', tab: 'a', save: 'form', rows: [{ type: 'toggle', id: 'x.a', label: 'x', bind: 'x.a', when: [{ is: 'x.mode', in: ['a'] }], confirm: 'ask' }] },
    { id: 'two', tab: 'b', acts: [{ id: 'go', label: 'x', act: 'x.go', when: [{ who: 'admin' }] }], rows: [
      { type: 'choice', id: 'x.b', label: 'x', bind: 'x.b', options: [{ value: 1, label: 'x' }, { value: 2, label: 'x', when: [{ who: 'admin' }] }] },
      { type: 'panel', id: 'x.c', panel: 'P', find: [{ row: 'x.d', label: 'x', when: [{ who: 'admin' }] }] }] }] };
  assert.deepEqual(outline(member, [base]), { 'x/p': ['标签 b', '[two] 在标签 b', 'x.b：choice，选项 1', 'x.c：panel P'] }, '标签看不见，里面的行也不列');
  seen('in 换了取值', base, (p) => { p.sections[0].rows[0].when[0].in = ['b']; });
  seen('去掉确认', base, (p) => { delete p.sections[0].rows[0].confirm; });
  seen('整表保存改成即时提交', base, (p) => { delete p.sections[0].save; });
  seen('去掉标签的条件', base, (p) => { delete p.tabs[0].when; });
  seen('去掉节上小动作的条件', base, (p) => { delete p.sections[1].acts[0].when; });
  seen('去掉选项的条件', base, (p) => { delete p.sections[1].rows[0].options[1].when; });
  seen('去掉面板条目的条件', base, (p) => { delete p.sections[1].rows[1].find[0].when; });

  const setup = (edit) => { const gs = structuredClone(GROUPS.map((g) => ({ ...g, title: 'x', head: g.head?.map((r) => ({ ...r, label: 'x' })) }))); edit(gs.find((g) => g.id === 'agents').head[0]); return JSON.stringify([admin, member].map((cx) => outlineGroups(cx, gs))); };
  assert.notEqual(setup((r) => { r.when = []; }), setup(() => {}), '组顶上那一行的条件清空');
});
