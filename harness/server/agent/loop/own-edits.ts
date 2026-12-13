// 共用记忆的署名回执（bridge 协作第 5 期）只认这一轮【工具自己】改了内容的文件（evidence.ts toolOwnEdits：工具完成那一刻的即时回执与
// AgentState.ownEdits——轮末补报的底账——都用它，见 collab-memory.ts）。
// Bash 那一路比验证门禁的口径（shell-policy.ts shellTouches 的 edits，进 editedFiles）再收紧一点：
//   · 只改属性、不改内容的命令（chmod / chown / chgrp 这类）的目标不算——它们自己的输出重定向照算；
//   · touch 只在目标原本不存在、这次被它新建时才算（只改时间戳不算）。跑之前看一眼哪些目标还不存在（notePreRun），跑完核对它真的有了。
// editedFiles 原有的口径不变（门禁照旧把它们当「改过」）。
import { existsSync } from "node:fs";
import path from "node:path";
import type { AgentState } from "../state.ts";
import { parseShell, type ShellCommand } from "../../tools/shell-words.ts";
import { shellTouches, writesFile } from "../../tools/shell-policy.ts";
import { shellDialect } from "../../tools/bash/policy.ts";
import { CWD_ARG } from "../../tools/bash/cwd.ts";

const ATTR_ONLY = new Set(["chmod", "chown", "chgrp", "chattr", "setfacl", "attrib", "icacls", "takeown"]);
const isTouch = (c: ShellCommand): boolean => c.name === "touch";

type Call = { id?: string; name: string; args: Record<string, unknown> };

function parts(state: AgentState, args: Record<string, unknown>) {
  const command = typeof args.command === "string" ? args.command : "";
  if (!command.trim()) return null;
  const parsed = parseShell(command, shellDialect());
  const cwd = typeof args[CWD_ARG] === "string" && args[CWD_ARG] ? (args[CWD_ARG] as string) : null;
  const base = cwd ?? state.ctx.sandbox.root;
  const abs = (w: string): string => (path.isAbsolute(w) ? path.resolve(w) : path.resolve(base, w));
  return { parsed, cwd, abs };
}

// 每个会话状态一张「这次调用跑之前还不存在的 touch 目标」（按调用 id；收尾时取走）
const pre = new WeakMap<AgentState, Map<string, string[]>>();

/** 工具开跑前（loop）：Bash 里 touch 的目标哪些此刻还不存在。绝不抛。 */
export function notePreRun(state: AgentState, call: Call): void {
  if (call.name !== "Bash" || !call.id) return;
  try {
    const p = parts(state, call.args);
    if (!p) return;
    const fresh: string[] = [];
    for (const c of p.parsed.commands) {
      if (!isTouch(c)) continue;
      for (const w of c.argv.slice(1)) if (w && !w.startsWith("-") && !/[$`*?]/.test(w) && !existsSync(p.abs(w))) fresh.push(p.abs(w));
    }
    if (!fresh.length) return;
    let m = pre.get(state);
    if (!m) pre.set(state, (m = new Map()));
    m.set(call.id, fresh);
    if (m.size > 200) m.delete(m.keys().next().value!);
  } catch {
    /* 只是记账 */
  }
}

/** 这次 Bash 调用改了内容的文件（绝对路径）：见文件头。绝不抛。 */
export function bashOwnEdits(state: AgentState, call: Call): string[] {
  const out: string[] = [];
  try {
    const fresh = call.id ? pre.get(state)?.get(call.id) : undefined;
    if (call.id) pre.get(state)?.delete(call.id);
    const p = parts(state, call.args);
    if (!p) return out;
    const keep = p.parsed.commands.filter((c) => !ATTR_ONLY.has(c.name) && !isTouch(c));
    out.push(...shellTouches({ ...p.parsed, commands: keep }, p.cwd !== null).edits.map(p.abs));
    // 只改属性 / touch 的命令自己的输出重定向（chmod -v a > log.txt 的 log.txt）照算
    for (const c of p.parsed.commands) {
      if (!ATTR_ONLY.has(c.name) && !isTouch(c)) continue;
      for (const r of c.redirects) if (writesFile(r) && !r.dynamic) out.push(p.abs(r.target));
    }
    // touch 新建的：跑之前不存在、跑完有了
    for (const f of fresh ?? []) if (existsSync(f)) out.push(f);
  } catch {
    /* 解析不了：宁可漏报（bridge 的目录监听兜底） */
  }
  return [...new Set(out)];
}

/** 测试用。 */
export function _resetOwnEdits(state: AgentState): void {
  pre.delete(state);
}
