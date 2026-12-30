// 「空白调用」：普通对话与工作流里的 Claude 把一组文本文件放进干净的上下文单独问一次。
// 没有 Claude Code 的系统提示词、没有工具；要带背景时点名一套系统提示词预设，按那套的正文、附加文件、CLAUDE.md 与记忆拼。
import { randomBytes } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { composePrompt, getPreset, inlineFiles, joinText, listPresets, presetEligible } from '../runtime/claude-prompt.mjs';

const FILES_CAP = 1_500_000;   // 一次放进去的总字数：1M 上下文大约能装下，再多就该拆
const fail = (text) => ({ content: [{ type: 'text', text }], isError: true });

export const config = {
  callPrompt: { type: 'string', widget: 'textarea', label: '默认系统提示词', default: '', max: 20000, desc: '调用时未指定系统提示词或预设时使用。留空则不附加任何内容。' },
  callModel: { type: 'string', label: '默认模型', default: '', options: 'claude.models', desc: '留空时使用 bridge 的默认模型。' },
  callEffort: { type: 'string', label: '默认推理强度', default: '', options: 'claude.efforts', desc: '留空时使用模型的默认强度。' },
  callParallel: { type: 'integer', label: '并行数量', default: 3, min: 1, max: 4, widget: 'slider' },
  callDailyUsd: { type: 'number', label: '每日花费上限（美元）', default: 0, min: 0, max: 10000, desc: '按 API 价格折算，0 表示不限。' },
};

/** 预设名或 id → 预设 | null */
export function findPreset(ctx, v) {
  const s = String(v || '').trim();
  return getPreset(ctx, s) || listPresets(ctx).presets.find((p) => p.name === s) || null;
}

/** 一套预设在没有工具的一次调用里拼出来的整段文字 */
export async function presetText(ctx, preset, { cwd, model }) {
  const p = { ...preset, tools: 'none', skills: false };
  const r = await composePrompt(ctx, { preset: p, cwd, model });
  if (p.body === 'official' && !r.official) throw new Error('未能读取 Claude Code 的官方正文，请改用其他预设');
  return joinText(r.segs);
}

export function apply(ctx, cfg = {}) {
  ctx.chat.configure({ maxParallel: Number(cfg.callParallel) || 3, daily: { costUsd: Number(cfg.callDailyUsd) || 0 } });
  const box = ctx.sandbox('blank-calls', { web: false });
  ctx.claude.tool({
    name: 'run',
    description: '空白调用：把一组文本文件按顺序全文放进一个干净的上下文（没有 Claude Code 的系统提示词、没有任何工具），连同 message 交给一个新的 Claude 问一次，返回它的回答。'
      + '适合长文分段精读、提取设定、按原文风格续写这类对上下文敏感的活；可以在工作流里并行调用。给了 out 就把回答写进那个文件、只回路径和字数（省你的上下文）。txt 自动识别 UTF-8 / GBK。',
    params: {
      message: { type: 'string', required: true, desc: '这次的任务说明，放在所有文件之后' },
      files: { type: 'array', desc: '文件路径（绝对路径，或相对你当前的工作目录），按顺序全文放进上下文' },
      system: { type: 'string', desc: '这次调用的系统提示词；system 和 preset 都不给就用插件设置里的默认那段' },
      preset: { type: 'string', desc: '用哪套系统提示词预设（名称或 id，如 blank）当背景：它的正文、追加内容、附加文件、当前工作目录的 CLAUDE.md 与记忆。和 system 都给时接在 system 后面' },
      model: { type: 'string', desc: '模型 id（如 claude-opus-5-6）；不给用插件设置 / bridge 默认' },
      effort: { type: 'string', desc: '推理强度（low / medium / high / xhigh / max）' },
      out: { type: 'string', desc: '把回答写进这个文件（绝对路径或相对当前工作目录；已有的会被覆盖）' },
    },
    when: (turn) => !turn.mode,
    handler: async (args, turn) => {
      const cwd = turn.cwd || turn.ctx?.cwd || '';
      const model = args.model || cfg.callModel || undefined;
      const inl = await inlineFiles(Array.isArray(args.files) ? args.files : [], { cwd, cap: FILES_CAP });
      if (inl.skipped.length) return fail('这些文件放不进去，没有调用：\n' + inl.skipped.map((s) => '- ' + s.path + '：' + s.why).join('\n'));
      let system = typeof args.system === 'string' ? args.system.trim() : args.preset ? '' : String(cfg.callPrompt || '').trim();
      if (args.preset) {
        const preset = presetEligible(turn.ctx) ? findPreset(turn.ctx, args.preset) : null;
        if (!preset) return fail(`没有叫「${args.preset}」的提示词预设，没有调用。`);
        try { system = [system, await presetText(turn.ctx, preset, { cwd, model })].filter(Boolean).join('\n\n'); }
        catch (e) { return fail('没有调用：' + (e?.message || e)); }
      }
      const run = ctx.chat.run({
        as: box, session: 'call-' + randomBytes(6).toString('hex'), clean: true, fresh: true, label: '空白调用',
        message: [inl.text, String(args.message || '').trim()].filter(Boolean).join('\n\n'),
        prompt: system, model, effort: args.effort || cfg.callEffort || undefined,
      });
      const r = await run.result;
      if (!r.ok) return fail(`空白调用没成功（${r.code}）：${r.text}`);
      const secs = Math.round((r.usage?.durationMs || 0) / 1000);
      const cost = r.usage?.costUsd ? `，花费 $${r.usage.costUsd}` : '';
      if (args.out) {
        const dest = path.resolve(cwd || '.', String(args.out));
        await fsp.mkdir(path.dirname(dest), { recursive: true });
        await fsp.writeFile(dest, r.text, 'utf8');
        return `已写入 ${dest}（${r.text.length} 字，用时 ${secs} 秒${cost}）`;
      }
      return r.text + `\n\n（空白调用：放进去 ${inl.used.length} 个文件 ${inl.chars} 字，用时 ${secs} 秒${cost}）`;
    },
  });
  ctx.status(() => ({ tone: 'ok', text: `并行 ${Number(cfg.callParallel) || 3} 路` + (Number(cfg.callDailyUsd) ? ` · 每日上限 $${Number(cfg.callDailyUsd)}` : '') }));
}
