// 子 agent 转录的增量拼接：服务端 /api/claude/agent-transcript?from=<offset> 只回新追加的条目，前端把它们
// 接在已有条目后面。合并规则与服务端 routes/claude-tasks.mjs pushEntry 同构——相邻正文并段（段间空一行，
// 并起来超过 TEXT_CAP 就另起一段）、相邻工具并成一组——所以「整读」和「多次增量」拼出来的结果一致。
// 不改入参（入参多半是 $state 代理）：边界那条换成新对象，返回新数组。
export const TEXT_CAP = 20000;
export const MAX_ENTRIES = 2000;

export function mergeEntries(prev, delta) {
  const list = Array.isArray(prev) ? prev.slice() : [];
  for (const en of Array.isArray(delta) ? delta : []) {
    if (!en) continue;
    const last = list[list.length - 1];
    if (en.kind === 'text') {
      const text = String(en.text || '');
      if (last && last.kind === 'text' && last.text.length + text.length + 2 <= TEXT_CAP) {
        list[list.length - 1] = { kind: 'text', text: last.text + (last.text ? '\n\n' : '') + text };
        continue;
      }
      if (list.length < MAX_ENTRIES) list.push({ kind: 'text', text });
    } else if (en.kind === 'tools') {
      const tools = Array.isArray(en.tools) ? en.tools : [];
      if (last && last.kind === 'tools') { list[list.length - 1] = { kind: 'tools', tools: [...last.tools, ...tools] }; continue; }
      if (list.length < MAX_ENTRIES) list.push({ kind: 'tools', tools: tools.slice() });
    }
  }
  return list;
}

const API_DETAIL = /\s+\((?:error type|HTTP|model sent to the API)[^()]*\)$/;
// 上游报错会被 CLI 原样记成最后一段正文，转录页末尾又以红字给出同一句：去掉正文里那份。
// 红字是截短过的（和正文对不上）就两份都留，免得丢内容。
export function dropEchoedError(list, error) {
  const last = list[list.length - 1];
  if (!String(error || '').trim() || !last || last.kind !== 'text') return list;
  const text = String(last.text || '').trim();
  for (const err of [String(error).trim(), String(error).trim().replace(API_DETAIL, '')]) {
    if (text === err) return list.slice(0, -1);
    if (text.endsWith('\n\n' + err)) return [...list.slice(0, -1), { kind: 'text', text: text.slice(0, -err.length).trimEnd() }];
  }
  return list;
}

// CLI 交回的收场话会在报错外面包几层：后台的带上它的描述；接口报错另加一句开头和一个括号（类型、状态码、发给接口的模型）；
// 有部分输出的还把那段附在后面。这一页就是它自己的：开头和附的输出不必再说，括号留着，它写着是哪个模型。
const FAIL_HEAD = /^(?:Agent "[\s\S]*?" failed:\s+(?:Agent terminated early due to an API error:\s+)?|Agent terminated early due to an API error:\s+)/;
const PARTIAL = /\n\nEverything below is PARTIAL output recovered from the agent[\s\S]*$/;
const str = (v) => String(v || '').trim();

/** 一个子 agent 的收场：{ error 红字, final 最终回复 }。失败时历史把报错放在 error，直播把同一句放在 result，两种来路收成一样。 */
export function agentEnding(task) {
  if (!task) return { error: '', final: '' };
  const result = str(task.result);
  if (task.status !== 'failed') return { error: '', final: result || (task.status === 'completed' ? str(task.summary) : '') };
  const templated = FAIL_HEAD.test(result);
  const error = str((str(task.error) || (templated ? result : '')).replace(PARTIAL, '').replace(FAIL_HEAD, ''));
  return { error, final: templated || result === error ? '' : result };
}

/** 补上最终回复。官方 Sr：最后一段正文以它开头就不重复；它更长（正文是截断版）就换成它。不改入参 */
export function withFinal(list, final) {
  if (!final) return list;
  const last = list[list.length - 1];
  if (last && last.kind === 'text') {
    const text = String(last.text || '').trim();
    if (text.startsWith(final.replace(/…$/, ''))) return list;
    if (final.startsWith(text)) return [...list.slice(0, -1), { kind: 'text', text: final }];
  }
  return [...list, { kind: 'text', text: final }];
}
