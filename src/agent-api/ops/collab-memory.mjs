// 共用记忆的 bridge 操作（协作第 5 期 M1；设计《全agent协作-第5期落地方案》第 6.3 节）：都只读，会话里能调，四家经各自的 bridge 调用工具都能用。
//   collab.memory        { ws? } → { on, dir, source, rules, latest, audit: { errors, warnings } | null, rev } | { on:false, reason }
//   collab.memory_log    { ws?, file?, limit?, before? } → { on, dir, entries, more } | { on:false, reason }
//   collab.memory_audit  { ws? } → 现跑一次体检的明细 | { on:false, reason }
// ws 不给：从会话里调 = 调用会话的工作目录；外部调用 = 这个身份的工作目录。ws 过 authorizeProjectPath（成员只能看自己空间里的）。
// 记忆目录、开关用 collab.space_set 的 memoryDir 改（12-13 起会话里也能改）。

import { defineOp, OpError } from '../registry.mjs';
import { authorizeProjectPath } from '../../project-paths.mjs';
import { memoryFor, memoryView, memoryLog, memoryAudit, memoryRules } from '../../collab/memory/index.mjs';
import { calledFromSession, sessionCaller } from '../caller-origin.mjs';

const CODE_OF = { 400: 'bad_args', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 409: 'conflict', 503: 'unavailable' };
const asOpError = (e) => (e instanceof OpError ? e : new OpError(CODE_OF[e?.status] || 'failed', e?.message || String(e)));
const REASON = {
  none: '这个工作目录不在协作空间里，没有共用记忆',
  pending: '这个协作空间的记忆目录还在判定，稍后再试',
  conflict: '这个协作空间的记忆目录有冲突（几处都有记忆），要用户在协作空间设置里指定一个',
  boundary: '这个协作空间的记忆目录实际落在你这个账号能访问的范围之外（目录可能被换成了指向别处的链接），共用记忆暂时停用；告诉用户检查这个目录',
};
const WS_PARAM = { type: 'string', max: 1000, desc: '任一家会话的工作目录（绝对路径）；不给 = 调用会话的工作目录' };

// 要看哪个工作目录：给了就用；会话里调用它自己的；外部调用用这个身份的工作目录。都过路径授权
function wsOf(ctx, args, env) {
  let raw = args.ws || '';
  let agent = 'claude';
  if (calledFromSession(env)) {
    const me = sessionCaller(ctx, env);
    if (me) { agent = me.agent; if (!raw) raw = me.cwd || ''; }
    if (!raw) throw new OpError('bad_args', '认不出你这个会话的工作目录：给出 ws（工作目录的绝对路径）');
  }
  try { return { ws: authorizeProjectPath(ctx, raw || ctx.cwd), agent }; } catch (e) { throw asOpError(e); }
}
const off = (r) => ({ on: false, reason: r.reason || 'none', note: REASON[r.reason] || REASON.none });

defineOp({
  name: 'collab.memory', title: '这个协作空间的共用记忆',
  desc: '协作空间里四家（Claude / Antigravity / Codex / dimensio）共用一个记忆目录，bridge 自动记下每篇是谁改的。'
    + '返回 { on, dir（记忆目录）, source（怎么定下来的）, rules（写记忆的规矩，按调用方那一家写）, latest（最近一次改动 { file, op, by, at, sure }）, '
    + 'audit（体检条数 { at, errors, warnings }，还没跑过为 null）, rev }；不在协作空间 / 还没定下 / 有冲突：{ on:false, reason, note }。'
    + '看谁改过哪篇：collab.memory_log；体检明细：collab.memory_audit。读写正文用你自己的文件工具。',
  params: { ws: WS_PARAM },
  handler: async (ctx, args, env) => {
    const { ws, agent } = wsOf(ctx, args, env);
    try {
      const v = await memoryView(ctx, ws);
      if (!v.on) return off(v);
      // 规矩按调用方那一家写（「你是谁」那一句）；外部调用按 Claude 的写法
      let rules = '';
      try { const info = await memoryFor(ctx, ws); rules = memoryRules(agent, info ? info.dir : v.dir); } catch { rules = ''; }
      return {
        on: true, dir: v.dir, source: v.source, exists: v.exists, space: v.space, rules, latest: v.latest,
        audit: v.audit ? { at: v.audit.at, errors: v.audit.errors, warnings: v.audit.warnings } : null, rev: v.rev,
      };
    } catch (e) { throw asOpError(e); }
  },
});

defineOp({
  name: 'collab.memory_log', title: '共用记忆的改动记录',
  desc: '谁在什么时候改了哪篇（新的在前）。每条 { seq, at, file, op（create / modify / delete / rename）, from?, by（claude / agy / codex / dimensio / user；null = 分不清）, '
    + 'session?, sure（false = 推断的）, via, candidates?（分不清时的几个可能）, claimed?（文件里写的 last_edited_by） }。'
    + 'file 只看这一篇（相对记忆目录的路径）；更早的用上次最小的 seq 当 before 翻页。返回 { on, dir, entries, more }。',
  params: {
    ws: WS_PARAM,
    file: { type: 'string', max: 300, desc: '只看这一篇（相对记忆目录，如 MEMORY.md）' },
    limit: { type: 'integer', min: 1, max: 500, default: 50, desc: '最多几条' },
    before: { type: 'integer', min: 0, desc: '只看 seq 比它小的（翻页）' },
  },
  handler: async (ctx, args, env) => {
    const { ws } = wsOf(ctx, args, env);
    try {
      const r = await memoryLog(ctx, ws, { file: args.file || '', limit: args.limit, before: args.before || 0 });
      return r.on ? r : off(r);
    } catch (e) { throw asOpError(e); }
  },
});

defineOp({
  name: 'collab.memory_audit', title: '体检共用记忆',
  desc: '现跑一次体检（照记忆库的规矩：索引与正文对不对得上、索引里有没有堆正文、文件大小、frontmatter、last_edited_by 与台账对不对得上、疑似注入或凭据等）。'
    + '返回 { on, at, dir, files, errors, warnings, items: [{ level（error / warn）, code, file?, msg }] }；不在协作空间：{ on:false, reason, note }。发现问题照规矩改，或者告诉用户。',
  params: { ws: WS_PARAM },
  handler: async (ctx, args, env) => {
    const { ws } = wsOf(ctx, args, env);
    try {
      const r = await memoryAudit(ctx, ws, { fresh: true });
      return r.on ? r : off(r);
    } catch (e) { throw asOpError(e); }
  },
});
