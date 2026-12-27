// 检查表自身的约束：字段齐全、引用的脚本在、演出台宿主文件和 AGENTS.md 那一节对得上。跑法：node --test scripts/check/
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RULES, TEST_RUNNERS, STAGE_HOSTS, i18nCounts } from './rules.mjs';
import { matchAny } from './glob.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('每行都有 id、标题、档位与跑法，id 不重复', () => {
  const seen = new Set();
  for (const r of RULES) {
    assert.ok(r.id && r.title, JSON.stringify(r));
    assert.ok(['quick', 'slow'].includes(r.tier), r.id);
    assert.ok(['files', 'once', 'tests'].includes(r.kind), r.id);
    assert.ok(r.kind === 'tests' || typeof r.command === 'function', r.id);
    assert.ok(r.always || r.externalDemo || r.include?.length, `${r.id} 没有触发路径`);
    assert.ok(!seen.has(r.id), `重复的 id：${r.id}`);
    seen.add(r.id);
  }
  for (const r of RULES.filter((x) => x.supersedes)) assert.ok(TEST_RUNNERS.some((t) => t.id === r.supersedes), r.id);
});

test('命令里引用的仓库脚本都在', () => {
  const ctx = { demoDirOf: () => 'E:/x-demo', testsOf: () => [] };
  for (const r of RULES.filter((x) => x.command)) {
    for (const cmd of [r.command(['E:/x-demo/src/a.svelte'], ctx)].flat()) {
      const script = cmd.argv.slice(1).find((a) => /\.(mjs|ts)$/.test(a) && !a.includes('*') && !a.startsWith('--'));
      if (!script) continue;
      const p = path.join(ROOT, cmd.cwd || '', script);
      assert.ok(existsSync(p), `${r.id}：找不到 ${p}`);
    }
  }
});

test('演出台宿主文件：AGENTS.md「演出台」一节点名的文件都在 STAGE_HOSTS 里，且都真实存在', () => {
  const md = readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8');
  const sec = md.slice(md.indexOf('## 演出台'));
  const named = [...sec.matchAll(/`([\w./-]+\.(?:mjs|js)|[\w./-]+\/)`/g)].map((m) => m[1])
    .filter((p) => !p.startsWith('src/stage') && !p.startsWith('scripts/') && !p.includes('.test.'));
  assert.ok(named.length >= 8, '没从 AGENTS.md 里读到宿主文件，那一节的写法变了？');
  let lastDir = '';
  for (let n of named) {
    // 列举里的「frames.mjs、task-events.mjs」后几个只写文件名，跟前一个同目录
    if (!n.includes('/')) n = lastDir + n;
    else lastDir = n.replace(/[^/]*$/, '');
    // AGENTS.md 里服务端路径相对 src/、前端路径相对 web/src/
    const cands = [`src/${n}`, `web/src/${n}`, n].map((p) => p.replace(/\/$/, '/x.mjs'));
    const hit = cands.find((p) => existsSync(path.join(ROOT, p.replace(/\/x\.mjs$/, ''))));
    assert.ok(hit, `AGENTS.md 点名的 ${n} 在仓库里找不到`);
    assert.ok(matchAny(hit, STAGE_HOSTS), `AGENTS.md 点名的 ${n}（${hit}）不在 STAGE_HOSTS 里`);
  }
  for (const g of STAGE_HOSTS.filter((x) => !x.includes('*'))) assert.ok(existsSync(path.join(ROOT, g)), `STAGE_HOSTS 里的 ${g} 不存在`);
});

test('i18n-check 统计行解析', () => {
  const out = 'DICT  web/src/i18n/en/a.js:1:1  …\n\n文件 4｜已包裹键 83｜LEFTOVER 0｜MISSING 2｜DYNAMIC 0｜SHADOW 0｜DICT 3｜STYLE 0｜PARSE 0\n';
  assert.deepEqual(i18nCounts(out), { LEFTOVER: 0, MISSING: 2, DYNAMIC: 0, SHADOW: 0, DICT: 3, STYLE: 0, PARSE: 0 });
  const judge = RULES.find((r) => r.id === 'i18n').judge;
  assert.equal(judge({ code: 1, out }).ok, false);
  const onlyDict = out.replace('MISSING 2', 'MISSING 0');
  assert.equal(judge({ code: 1, out: onlyDict }).ok, true, '只有全字典的既有冲突时不算失败');
  assert.equal(judge({ code: 0, out: onlyDict.replace('LEFTOVER 0', 'LEFTOVER 1') }).ok, false, 'LEFTOVER 退出码是 0 也要判失败');
});

test('设置清单一项：只把这次改到的旧文件交给指纹脚本，--full 看全部；别人留下的写成提醒', () => {
  const rule = RULES.find((r) => r.id === 'settings');
  const parity = (files, ctx) => rule.command(files, ctx).at(-1).argv.slice(2);
  assert.deepEqual(parity(['web/src/settings/manifest/me.js', 'web/src/components/settings/ios/A.svelte'], { full: false }), ['--changed', 'web/src/components/settings/ios/A.svelte']);
  assert.deepEqual(parity(['src/config/claude-settings.mjs'], {}), ['--changed', 'src/config/claude-settings.mjs']);
  assert.deepEqual(parity(['web/src/components/settings/ios/A.svelte'], { full: true }), []);
  assert.deepEqual(rule.judge({ code: 0, out: 'x\n提醒：另有 1 个旧设置文件和记录对不上\n' }), { ok: true, note: '提醒：另有 1 个旧设置文件和记录对不上' });
  assert.deepEqual([rule.judge({ code: 0, out: 'ok' }).note, rule.judge({ code: 1, out: '提醒：x' }).ok], ['', false]);
});
