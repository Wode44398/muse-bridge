import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CHANGELOG, releaseOf } from './changelog.mjs';
import { APP_VERSION_CODE, APP_VERSION_NAME, APP_RELEASE_NOTES } from './versions.mjs';
import { checkConsistency, deriveTitle, escapeLit, insertRelease, nextName, parseChangelog, parseVersions, renderChangelog, renderVersions } from './release-bump.mjs';
import { queryChangelog } from '../runtime/changelog.mjs';

const versionsSrc = readFileSync(new URL('./versions.mjs', import.meta.url), 'utf8');

test('更新日志的当前版本和 versions.mjs 逐字一致', () => {
  assert.deepEqual(checkConsistency(versionsSrc, CHANGELOG), []);
  const cur = releaseOf(APP_VERSION_CODE);
  assert.equal(cur.name, APP_VERSION_NAME);
  assert.equal(cur.notes, APP_RELEASE_NOTES);
});

test('versions.mjs 只放当前一版（历史在 changelog.json，不再挪成注释）', () => {
  assert.ok(versionsSrc.length < 5000, `versions.mjs 有 ${versionsSrc.length} 字节`);
  assert.doesNotMatch(versionsSrc, /原 notes/);
});

test('每一版都有标题、说明、日期，按版本号从新到旧', () => {
  for (const e of CHANGELOG) {
    assert.ok(e.title && e.notes && e.name, `${e.code} 缺东西`);
    assert.match(e.date, /^\d{4}-\d{2}-\d{2}$/);
  }
  for (let i = 1; i < CHANGELOG.length; i++) assert.ok(CHANGELOG[i - 1].code > CHANGELOG[i].code);
});

test('查询：分页、搜索、版本号前缀、按月汇总、比某一版新的有几版', () => {
  const list = [
    { code: 12, name: '9.81', date: '2026-12-04', title: '壁纸并进外观', notes: '设置里的壁纸并进了外观' },
    { code: 11, name: '9.80', date: '2026-12-03', title: '修了一处', notes: '别的' },
    { code: 10, name: '9.79', date: '2026-11-30', title: '月尘', notes: '新壁纸「月尘」' },
    { code: 9, name: '8.10', date: '2026-11-02', title: '旧的', notes: '更旧' },
  ];
  const all = queryChangelog({ limit: 2 }, list);
  assert.equal(all.total, 4);
  assert.deepEqual(all.items.map((e) => e.code), [12, 11]);
  assert.deepEqual(all.months, [{ k: '2026-12', n: 2, first: 0 }, { k: '2026-11', n: 2, first: 2 }]);
  assert.deepEqual(all.days, { '2026-12-04': 1, '2026-12-03': 1, '2026-11-30': 1, '2026-11-02': 1 });
  assert.deepEqual(all.latest, { code: 12, name: '9.81' });
  assert.equal(all.newer, 0, '没给 since 不数');
  assert.deepEqual(queryChangelog({ offset: 3 }, list).items.map((e) => e.code), [9]);
  assert.deepEqual(queryChangelog({ q: '壁纸' }, list).items.map((e) => e.code), [12, 10]);
  assert.deepEqual(queryChangelog({ q: 'v9.8' }, list).items.map((e) => e.code), [12, 11]);
  assert.deepEqual(queryChangelog({ q: '8.1' }, list).items.map((e) => e.code), [9]);
  assert.equal(queryChangelog({ since: 10 }, list).newer, 2);
  assert.equal(queryChangelog({ limit: 999 }, list).items.length, 4);
  assert.equal(queryChangelog({ limit: 'x', offset: -5 }, list).offset, 0);
});

test('升号：版本名进位、说明转义来回一致、换不上就抛错', () => {
  assert.equal(nextName('9.84'), '9.85');
  assert.equal(nextName('6.99'), '7.0');
  assert.equal(nextName('7.0'), '7.01');
  const notes = "带单引号 ' 和反斜杠 \\ 的说明";
  const src = renderVersions(versionsSrc, { code: 1000, name: '99.1', notes });
  assert.deepEqual(parseVersions(src), { code: 1000, name: '99.1', notes });
  assert.ok(src.includes(escapeLit(notes)));
  assert.throws(() => renderVersions('export const X = 1;', { code: 1, name: '1.0', notes: 'a' }));
});

test('老办法升了号（changelog.json 没跟上、又留了「原 notes」注释）能被核对出来', () => {
  const v = parseVersions(versionsSrc);
  const bumped = renderVersions(versionsSrc, { code: v.code + 1, name: nextName(v.name), notes: '新的一版' }) + `// v${v.name} 原 notes：${v.notes}\r\n`;
  const problems = checkConsistency(bumped, CHANGELOG);
  assert.equal(problems.length, 2);
  const fixed = insertRelease([...CHANGELOG], { code: v.code + 1, name: nextName(v.name), date: '2026-12-05', title: deriveTitle('新的一版'), notes: '新的一版' });
  assert.deepEqual(checkConsistency(renderVersions(versionsSrc, { code: v.code + 1, name: nextName(v.name), notes: '新的一版' }), fixed), []);
  assert.deepEqual(parseChangelog(renderChangelog(fixed)).map((e) => e.code).slice(0, 2), [v.code + 1, v.code]);
});

test('没写标题时从说明里取', () => {
  assert.equal(deriveTitle('设置里的「壁纸」并进了「外观」：设置首页不再单独列'), '设置里的「壁纸」并进了「外观」');
  assert.equal(deriveTitle('修了一个问题。另外还有'), '修了一个问题');
  assert.equal(deriveTitle('Claude 的自动模式在第三方模型上不再白开了。自动模式每一步都要先过一道安全检查，而这道检查：'), 'Claude 的自动模式在第三方模型上不再白开了');
});
