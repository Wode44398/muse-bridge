// 记忆板的手册查找（runtime/handbooks.mjs）：四家各自的规则（来源见该文件头）用一棵临时目录钉住。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listHandbooks, estTokens, ancestorsTopDown, LIMITS } from './handbooks.mjs';

function tree() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'hb-'));
  const w = (rel, text) => { const p = path.join(root, rel); mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, text); return p; };
  // outer/ 是外层仓库，outer/proj/ 是独立仓库（工作目录），proj/sub 是子目录
  mkdirSync(path.join(root, 'outer', '.git'), { recursive: true });
  mkdirSync(path.join(root, 'outer', 'proj', '.git'), { recursive: true });
  w('home/.claude/CLAUDE.md', '# 用户\n\n## 全局一\n规则');
  w('home/.claude/rules/always.md', '总是读');
  w('home/.claude/rules/scoped.md', '---\npaths: src/**\n---\n碰到才读');
  w('outer/CLAUDE.md', '# 外层\n外层说明');
  w('outer/AGENTS.md', '外层 AGENTS：Codex 不读（不在 git 根以内）');
  w('outer/proj/CLAUDE.md', '# 项目\n项目说明');
  w('outer/proj/.claude/CLAUDE.md', '点目录里的');
  w('outer/proj/.claude/rules/r1.md', '项目规则');
  w('outer/proj/CLAUDE.local.md', '本地私有');
  w('outer/proj/AGENTS.md', '# 项目 AGENTS\n## 记忆\n内容');
  w('outer/proj/AGENTS.override.md', '覆盖版：Codex 与 dimensio 读它、不读同层 AGENTS.md');
  w('outer/proj/GEMINI.md', 'gemini 项目');
  w('outer/proj/.agents/rules/on.md', '---\ntrigger: always_on\n---\n常驻');
  w('outer/proj/.agents/rules/manual.md', '---\ntrigger: manual\n---\n手动');
  w('outer/proj/GUIDE.md', '项目 GUIDE');
  w('outer/proj/sub/AGENTS.md', '子目录：开在子目录时才读');
  w('codexhome/AGENTS.md', '账号目录的 AGENTS');
  w('home/.gemini/GEMINI.md', '全局 gemini');
  w('home/.dimensio/GUIDE.md', '全局 GUIDE');
  w('mem/MEMORY.md', Array.from({ length: 260 }, (_, i) => `- 第 ${i} 行`).join('\n'));
  return { root, p: (rel) => path.join(root, rel) };
}

const ids = (r, agent) => r.load[agent].map((e) => (e.kind === 'book' ? r.books.find((b) => b.id === e.id).path : 'MEM'));

test('四家的载入顺序与取舍', async (t) => {
  const { root, p } = tree();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const ws = p('outer/proj');
  const r = await listHandbooks(ws, {
    home: p('home'),
    canRead: (dir) => path.resolve(dir).startsWith(root),   // 临时目录在真实用户目录底下：别把真的 ~/.claude/CLAUDE.md 带进来
    claude: { configDir: p('home/.claude'), sandbox: false },
    codexHome: p('codexhome'), agyHome: p('home'), dimensio: { globalGuide: p('home/.dimensio/GUIDE.md') },
    memory: { claude: { dir: p('mem') }, codex: { dir: p('mem') } },
  });
  // Claude：用户级 → 用户 rules（带 paths: 的不算）→ 从上往下每层 CLAUDE.md、.claude/CLAUDE.md、rules、CLAUDE.local.md → MEMORY.md；不读 AGENTS.md
  assert.deepEqual(ids(r, 'claude'), [
    p('home/.claude/CLAUDE.md'), p('home/.claude/rules/always.md'), p('outer/CLAUDE.md'),
    p('outer/proj/CLAUDE.md'), p('outer/proj/.claude/CLAUDE.md'), p('outer/proj/.claude/rules/r1.md'), p('outer/proj/CLAUDE.local.md'), 'MEM',
  ]);
  // MEMORY.md 只进前 200 行
  const mem = r.load.claude.at(-1);
  assert.equal(mem.cut, true);
  assert.equal(mem.lines, 260);
  // Codex：账号目录的 AGENTS.md → git 根（outer/proj）到工作目录，每层第一个命中（override 优先）；外层仓库不读；带快照
  assert.deepEqual(ids(r, 'codex'), [p('codexhome/AGENTS.md'), p('outer/proj/AGENTS.override.md'), 'MEM']);
  // Antigravity：~/.gemini → 每层 GEMINI.md、AGENTS.md、always_on 的规则；没参与协作就没有快照
  assert.deepEqual(ids(r, 'agy'), [p('home/.gemini/GEMINI.md'), p('outer/proj/GEMINI.md'), p('outer/proj/AGENTS.md'), p('outer/proj/.agents/rules/on.md')]);
  // dimensio：git 根到工作目录的 AGENTS.override.md（替代 AGENTS.md）+ CLAUDE.md → 全局 GUIDE → 项目 GUIDE
  assert.deepEqual(ids(r, 'dimensio'), [p('outer/proj/AGENTS.override.md'), p('outer/proj/CLAUDE.md'), p('home/.dimensio/GUIDE.md'), p('outer/proj/GUIDE.md')]);
  // 子目录的、外层的 AGENTS.md、只在碰到路径时读的规则：不上板
  const paths = r.books.map((b) => b.path);
  for (const no of ['outer/proj/sub/AGENTS.md', 'outer/AGENTS.md', 'home/.claude/rules/scoped.md', 'outer/proj/.agents/rules/manual.md']) assert.ok(!paths.includes(p(no)), no);
  // 范围与读的人
  const book = (rel) => r.books.find((b) => b.path === p(rel));
  assert.equal(book('home/.claude/CLAUDE.md').scope, 'user');
  assert.equal(book('outer/CLAUDE.md').scope, 'parent');
  assert.equal(book('outer/proj/CLAUDE.md').scope, 'project');
  assert.equal(book('outer/proj/CLAUDE.local.md').scope, 'local');
  assert.deepEqual(book('outer/proj/CLAUDE.md').readers.sort(), ['claude', 'dimensio']);
  assert.equal(book('home/.claude/CLAUDE.md').show, '~/.claude/CLAUDE.md');
  assert.deepEqual(book('outer/proj/AGENTS.md').outline, [{ d: 2, t: '记忆' }]);
  assert.equal(book('outer/proj/AGENTS.md').title, '项目 AGENTS');
  // 板上的顺序：用户全局在前、本地在后
  assert.equal(r.books[0].scope, 'user');
  assert.equal(r.books.at(-1).scope, 'local');
});

test('沙箱身份不读 CLAUDE.md；身份读不了的目录不列；Codex 项目级合计 32 KiB 截断', async (t) => {
  const { root, p } = tree();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(p('outer/proj/AGENTS.override.md'), 'x'.repeat(LIMITS.codexProjectBytes + 5000));
  const ws = p('outer/proj');
  const r = await listHandbooks(ws, {
    home: p('home'),
    canRead: (dir) => path.resolve(dir).startsWith(root) && !path.resolve(dir).startsWith(p('home')),
    claude: { configDir: p('home/.claude'), sandbox: true },
    codexHome: p('codexhome'),
  });
  assert.equal(r.notes.claude, 'sandbox');
  assert.deepEqual(r.agents, ['claude', 'codex']);
  assert.deepEqual(r.load.claude, []);
  const codex = r.load.codex;
  assert.equal(codex.length, 2);
  assert.equal(codex[1].cut, true);
  assert.ok(codex[1].tok < estTokens('x'.repeat(LIMITS.codexProjectBytes + 5000)));
  // 用户目录读不了：用户级那几份都不在板上
  assert.ok(r.books.every((b) => b.scope !== 'user' || !b.path.startsWith(p('home'))));
});

test('祖先链不含盘根；token 估算中文按字', () => {
  const chain = ancestorsTopDown(path.resolve('/a/b/c'));
  assert.equal(chain.at(-1), path.resolve('/a/b/c'));
  assert.ok(!chain.includes(path.parse(path.resolve('/a')).root));
  assert.equal(estTokens('记忆板'), 3);
  assert.equal(estTokens('abcd'.repeat(19)), 20);
});
