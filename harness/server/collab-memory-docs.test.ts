// 组员会话的项目指令瘦身（collab-memory-docs.ts，12-09）：协作空间有共用记忆时，组员的 AGENTS.md 里讲记忆库读写的几节折成一行指针，
// 别的小节（误放在记忆一节下面的取数通道、语言）原样留着；代码块里的 # 不当标题；讲 memory leak 的开发小节不折；空间外原样。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, afterEach } from "node:test";
import { _resetCollabConfig, setCollabConfig } from "./collab-config.ts";
import { foldMemberDocs, foldMemorySections } from "./collab-memory-docs.ts";

const roots: string[] = [];
after(() => {
  for (const r of roots) try { fs.rmSync(r, { recursive: true, force: true }); } catch { /* windows 句柄 */ }
});
afterEach(() => _resetCollabConfig());
const tmp = (): string => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dimensio-cmd-")));
  roots.push(d);
  return d;
};

const DOC = [
  "# 项目 — Agent 指令",
  "",
  "本目录的持久记忆库在 `memory/`，四方共用。",
  "",
  "## 构建",
  "用 npm run build。",
  "",
  "## 记忆系统（四方共享）",
  "",
  "### 每次会话开始：先读索引",
  "先读 `memory/MEMORY.md`，再读 `memory/MEMORY-<区>.md`。",
  "",
  "### 学到新事实时：写回",
  "在 memory/ 里新建一个文件，写完更新记忆索引。",
  "````markdown",
  "## 这不是标题（代码块里）",
  "````",
  "",
  "#### Codex 专属",
  "Hook 会检查记忆审计，并列出实际记忆文件。",
  "",
  "### 取数通道（四方共用）",
  "直连优先，细节见 `memory/reference_x.md`。",
  "",
  "### 语言",
  "一律中文。",
  "",
  "## Memory leaks",
  "注意 parser 的 memory 泄漏，memory 用量看 profiler。",
].join("\n");

test("折叠：根（标题有「记忆」且子树提到 MEMORY.md）下面标题有关键词、或正文提到两次以上的小节折成一行指针；别的小节与开发小节原样", () => {
  const dir = tmp();
  const abs = path.join(dir, "AGENTS.md");
  fs.writeFileSync(abs, DOC);
  const out = foldMemorySections(DOC, abs);
  assert.notEqual(out, DOC);
  assert.match(out, /\[Folded for this member session — 4 section\(s\)/);
  assert.match(out, /"记忆系统（四方共享）", "每次会话开始：先读索引", "学到新事实时：写回", "Codex 专属"/);
  assert.ok(out.includes(`Read ${abs} lines 8–21`), out);
  assert.doesNotMatch(out, /先读 `memory\/MEMORY\.md`|这不是标题|Hook 会检查/);
  for (const keep of ["# 项目 — Agent 指令", "## 构建", "用 npm run build。", "### 取数通道（四方共用）", "直连优先", "### 语言", "一律中文。", "## Memory leaks", "memory 泄漏"]) {
    assert.ok(out.includes(keep), keep);
  }
  // 盘上内容和正文对不上：不给行号
  fs.writeFileSync(abs, DOC + "\n多一行");
  const noLines = foldMemorySections(DOC, abs);
  assert.ok(noLines.includes(`Read ${abs} before you write`));
  // 没有讲记忆库的节：原样（同一个对象）
  const plain = "# A\n## Memory leaks\nmemory memory\n";
  assert.equal(foldMemorySections(plain, abs), plain);
});

test("foldMemberDocs：协作空间有共用记忆才折（逐个 <file> 块，路径按仓库顶解析）；空间外 / 没有 memory / 空：原样", () => {
  const ws = tmp();
  fs.writeFileSync(path.join(ws, "AGENTS.md"), DOC);
  fs.mkdirSync(path.join(ws, "memory"));
  const docs = `<file path="AGENTS.md">\n${DOC}\n</file>`;
  assert.equal(foldMemberDocs(docs, ws), docs, "没有协作配置");
  setCollabConfig({ agents: [], spaces: [{ path: ws, brief: "" }] });
  assert.equal(foldMemberDocs(docs, ws), docs, "空间没有共用记忆");
  setCollabConfig({ agents: [], spaces: [{ path: ws, brief: "", memory: { dir: path.join(ws, "memory"), rules: "R" } }] });
  const out = foldMemberDocs(docs, ws)!;
  assert.match(out, /^<file path="AGENTS.md">\n# 项目/);
  assert.match(out, /\n<\/file>$/);
  assert.ok(out.includes(`Read ${path.join(ws, "AGENTS.md")} lines 8–21`));
  assert.equal(foldMemberDocs(undefined, ws), undefined);
  assert.equal(foldMemberDocs("", ws), "");
});
