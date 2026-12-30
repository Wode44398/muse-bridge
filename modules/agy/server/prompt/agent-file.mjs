// 替换 agy 的官方正文：唯一的办法是自定义代理文件（<gemini 目录>/config/agents/<名>/agent.md）加启动参数 --agent <名>。
// --agent 管整个进程，但代理文件不在时进程回落官方正文，而正文在建会话那一刻就固定：所以每个常驻进程用一个
// 自己独有的名字启动，只有建「自定义正文」的会话时才让文件短暂存在。文件在的那一小段时间不许同一进程
// 建别的会话（会串正文），续接与载入不受影响。
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, promises as fsp, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { readJson } from '@bridge/core/jsonfile.mjs';

const PREFIX = 'bridge-';
const MARK = 'bridge.json';          // 记着是哪个 bridge 实例写的：清理遗留时只动自己的
const STALE_MS = 10 * 60_000;

// 还没截到官方工具清单时用的一份（都是 agy 认得的名字：写进不认识的名字，会话一发话就报错）
export const FALLBACK_TOOLS = Object.freeze(['read_file', 'run_command', 'manage_task', 'update_steps', 'send_message', 'schedule', 'invoke_subagent', 'define_subagent', 'manage_subagents', 'write_file', 'edit_file', 'search_web', 'run_workflow', 'ask_question']);

/** 正文里的一级标题会被 agy 当成新的一段切走：段内的换成看着一样、但不算标题的写法 */
function keepHeadings(text) {
  let fence = '';
  return text.split('\n').map((line) => {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (f && (!fence || (f[0] === fence[0] && f.length >= fence.length))) { fence = fence ? '' : f; return line; }
    return fence ? line : line.replace(/^( {0,3}#) /, '$1\u00a0');
  }).join('\n');
}

/** 正文整个由 <名>…</名> 段组成时拆成 [[名, 内容]…]，夹着别的文字给 null */
function tagSections(text) {
  const out = [];
  let rest = text.trim();
  while (rest) {
    const tag = /^<([A-Za-z_][\w-]*)>\n/.exec(rest);
    const end = tag ? rest.indexOf(`\n</${tag[1]}>`, tag[0].length - 1) : -1;
    if (end < 0) return null;
    const after = rest.slice(end + tag[1].length + 4);
    if (after && !/^\s/.test(after)) return null;
    out.push([tag[1], rest.slice(tag[0].length, Math.max(end, tag[0].length))]);
    rest = after.trimStart();
  }
  return out;
}

/** 正文 → 代理文件的内容。带标签的各段写成一级标题，agy 发出去时会还原成原来的标签。 */
export function agentFileText(name, { text = '', tools = FALLBACK_TOOLS } = {}) {
  const body = String(text).replaceAll('\r\n', '\n');
  const secs = tagSections(body);
  return `---\nname: ${name}\ndescription: Claude Bridge\nexcludeDefaultComponents: true\ntools: [${tools.join(', ')}]\n---\n\n`
    + (secs ? secs.map(([tag, t]) => `# ${tag}\n${keepHeadings(t)}`).join('\n\n') : keepHeadings(body)) + '\n';
}

const quiet = (p) => p.then(() => {}, () => {});

/** 一个常驻进程的代理名与它那份文件。 */
export function createAgentSlot(agentsDir, { root = '' } = {}) {
  const name = PREFIX + randomBytes(5).toString('hex');
  const dir = path.join(agentsDir, name);
  let last = Promise.resolve();      // 最近一次独占
  const shared = new Set();          // 正在用官方正文建的会话
  const remove = async () => {
    try { await fsp.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }); } catch {}
    if (!existsSync(path.join(dir, 'agent.md'))) return;
    throw new Error('未能移除临时正文文件，请稍后重试：' + dir);
  };
  return {
    name, dir,
    /** 用官方正文建会话：可以同时有好几个，但要等自定义正文的那个建完 */
    official(fn) {
      const p = last.then(async () => { if (existsSync(dir)) await remove(); return fn(); });
      const q = quiet(p);
      shared.add(q);
      q.then(() => shared.delete(q));
      return p;
    },
    /** 用这份正文建会话：独占；文件无论成败都删掉 */
    custom(body, fn) {
      const p = Promise.all([last, ...shared]).then(async () => {
        try {
          mkdirSync(dir, { recursive: true });
          writeFileSync(path.join(dir, MARK), JSON.stringify({ root, pid: process.pid, at: Date.now() }));
          writeFileSync(path.join(dir, 'agent.md'), agentFileText(name, body));
          return await fn();
        } finally { await quiet(remove()); }
      });
      last = quiet(p);
      return p;
    },
  };
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; } };

/** 清掉这个 bridge 实例以前没删成的代理目录（服务在建会话途中被停掉时会留下）。没有自己的标记的一概不动。 */
export function sweepAgentDirs(agentsDir, { root = '', now = Date.now() } = {}) {
  let names = [];
  try { names = readdirSync(agentsDir); } catch { return []; }
  return names.filter((n) => {
    if (!/^bridge-[0-9a-f]{10}$/.test(n)) return false;
    const dir = path.join(agentsDir, n);
    const mark = readJson(path.join(dir, MARK), null);
    if (!mark || mark.root !== root) return false;
    if (mark.pid === process.pid || (alive(mark.pid) && now - (mark.at || 0) < STALE_MS)) return false;
    try { rmSync(dir, { recursive: true, force: true }); return true; } catch { return false; }
  });
}
