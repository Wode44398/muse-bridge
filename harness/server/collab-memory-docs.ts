// 组员会话的项目指令瘦身（12-09，协作空间减负）：被别的会话派出来的子会话（组员），工作区在有共用记忆的协作空间里时，
// 项目指令文件（AGENTS.md / CLAUDE.md，project-docs.ts 收集好的那一整段）里「讲共用记忆库怎么读写」的那几节折叠成一行指针——
// 哪几节、多少字、原文在哪个文件第几行，要写共用记忆前去读原文。其余各节一字不动（项目约定、语言、取数通道…照常在）。
//
// 认哪几节（只认确定是在讲记忆库的，宁漏不错）：
//   · 根：标题里有「记忆 / memory」、而且它整棵子树里提到 MEMORY.md 的那一节（写着「memory leak」之类的开发小节不会被认成记忆库）；
//   · 根下面的各小节：标题里有「记忆 / memory」，或者自己那段正文里「记忆 / memory」出现两次以上的，跟着折叠；
//     别的小节（比如误放在记忆一节下面的取数通道、语言约定）照原样留着。
// 代码块（``` / ~~~ 围起来的）里的 # 行不当标题。连着的几节合成一行指针。顶层会话、协作空间外、空间没有共用记忆：原样返回。
import { readFileSync } from "node:fs";
import path from "node:path";
import { collabMemoryOf } from "./collab-memory.ts";
import { docsTopOf } from "./project-docs/top.ts";

const KW = /记忆|memory/gi;
const hasKw = (s: string): boolean => /记忆|memory/i.test(s);
const kwCount = (s: string): number => (s.match(KW) ?? []).length;

interface Sec {
  level: number; // 0 = 第一个标题之前的那段
  title: string;
  start: number; // 标题行（level 0 时是 0）
  bodyStart: number;
  end: number; // 下一个标题行（不含）
}

function sectionsOf(lines: string[]): Sec[] {
  const secs: Sec[] = [{ level: 0, title: "", start: 0, bodyStart: 0, end: lines.length }];
  let fence: { ch: string; n: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, "");
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      const ch = f[1][0];
      const n = f[1].length;
      if (!fence) fence = { ch, n };
      else if (fence.ch === ch && n >= fence.n && /^\s{0,3}(`{3,}|~{3,})\s*$/.test(line)) fence = null;
      continue;
    }
    if (fence) continue;
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (!h) continue;
    secs[secs.length - 1].end = i;
    secs.push({ level: h[1].length, title: h[2], start: i, bodyStart: i + 1, end: lines.length });
  }
  return secs;
}

// 一个文件的正文 → 折叠后的正文（没有要折的原样返回）。abs = 这个文件在盘上的路径（给指针用；行号只在盘上内容与正文一致时给）
export function foldMemorySections(text: string, abs: string): string {
  const lines = text.split("\n");
  const secs = sectionsOf(lines);
  const subtreeEnd = secs.map((s, i) => {
    if (s.level === 0) return s.end;
    let j = i + 1;
    while (j < secs.length && secs[j].level > s.level) j++;
    return j < secs.length ? secs[j].start : lines.length;
  });
  const isRoot = secs.map((s, i) => s.level > 0 && hasKw(s.title) && /MEMORY\.md/i.test(lines.slice(s.start, subtreeEnd[i]).join("\n")));
  const fold = secs.map((s, i) => {
    if (s.level === 0) return false;
    // 自己或某个上级是根
    let inRoot = isRoot[i];
    for (let k = i - 1, lvl = s.level; k >= 0 && !inRoot && lvl > 1; k--) {
      if (secs[k].level > 0 && secs[k].level < lvl) {
        lvl = secs[k].level;
        if (isRoot[k]) inRoot = true;
      }
    }
    if (!inRoot) return false;
    return hasKw(s.title) || kwCount(lines.slice(s.bodyStart, s.end).join("\n")) >= 2;
  });
  if (!fold.some(Boolean)) return text;

  // 行号：盘上内容（统一换行后）与正文一致才给
  let sameAsDisk = false;
  try {
    sameAsDisk = readFileSync(abs, "utf8").replace(/\r\n/g, "\n").replace(/\n+$/, "") === text.replace(/\r\n/g, "\n").replace(/\n+$/, "");
  } catch {
    sameAsDisk = false;
  }
  const out: string[] = [];
  for (let i = 0; i < secs.length; ) {
    if (!fold[i]) {
      out.push(...lines.slice(secs[i].start, secs[i].end));
      i++;
      continue;
    }
    let j = i;
    while (j < secs.length && fold[j]) j++;
    const first = secs[i].start;
    const last = secs[j - 1].end; // 不含
    const chars = lines.slice(first, last).join("\n").length;
    const titles = secs.slice(i, j).map((s) => `"${s.title.length > 40 ? s.title.slice(0, 39) + "…" : s.title}"`).join(", ");
    const where = sameAsDisk ? `${abs} lines ${first + 1}–${last}` : abs;
    out.push(
      `[Folded for this member session — ${j - i} section(s) on reading and writing the shared memory library (${chars} characters): ${titles}. They still apply: Read ${where} before you write to the shared memory.]`,
    );
    // 折叠段后面紧跟的空行保留一行，版面不粘连
    if (last < lines.length) out.push("");
    i = j;
  }
  return out.join("\n");
}

/**
 * 组员会话的项目指令：工作区在有共用记忆的协作空间里时，逐个 <file> 块折叠讲共用记忆的那几节；不在 → 原样。
 * docs = project-docs.ts readProjectDocs 的结果（<file path="相对仓库顶的路径">…</file> 拼起来的）。
 */
export function foldMemberDocs(docs: string | undefined, workspace: string): string | undefined {
  if (!docs || !collabMemoryOf(workspace)) return docs;
  let top = "";
  try {
    top = docsTopOf(path.resolve(workspace));
  } catch {
    top = path.resolve(workspace);
  }
  return docs.replace(/<file path="([^"]+)"([^>]*)>\n([\s\S]*?)\n<\/file>/g, (whole, rel: string, attrs: string, body: string) => {
    const abs = path.isAbsolute(rel) ? rel : path.resolve(top, rel);
    const folded = foldMemorySections(body, abs);
    return folded === body ? whole : `<file path="${rel}"${attrs}>\n${folded}\n</file>`;
  });
}
