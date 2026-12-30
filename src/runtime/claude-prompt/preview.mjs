// 设置页的全文预览：按一套预设（可带还没保存的改动）算出实际会发给 Claude 的系统提示词。
// 不从入口 claude-prompt.mjs 导出：这里要借 planTurn 取 Bridge 说明各段，而 plan.mjs 又引入口，会绕成一圈。
import { planTurn } from '../../agents/claude/plan.mjs';
import { composePrompt } from './turn.mjs';
import { bareModel } from './official.mjs';
import { roughTokens } from '../prompt-presets/context.mjs';
import { SECTIONS, SECTION_OF_PART, sectionUsable } from './sections.mjs';

// 身份句由 CLI 固定加在最前面：带追加内容的官方预设是一种说法，整段自定义或没有追加内容是另一种
const IDENTITY_APPEND = "You are Claude Code, Anthropic's official CLI for Claude, running within the Claude Agent SDK.";
const IDENTITY_SDK = "You are a Claude agent, built on Anthropic's Claude Agent SDK.";
// 这几段讲的是某个文件夹的协作与共用记忆，换个项目就不是这些字
const OF_FOLDER = ['collab', 'collabMemory'];
const PREVIEW_WAIT_MS = 50_000;   // 第一次看某个模型要现取官方正文，比发消息时多等一会儿

/**
 * preset 里可以是没保存的草稿（字段须先校验过）。不给 cwd = 只算所有项目共有的部分，不拿默认目录冒充。
 * → { model, cwd（共有的为 null）, varies: [随项目而定、这次没算进来的种类], official: { version, model } | null, missing, fixed, git, conflicts, segs, sections, total }
 *   git = 是否由 CLI 自动附上 Git 状态；missing = 官方正文没取到。
 */
export async function previewPrompt(ctx, { preset, cwd, model, retry, capture } = {}) {
  const common = !cwd;
  const where = { ...ctx, cwd: cwd || ctx.cwd };
  // prewarm：不记账、不登记会话、不动任何状态；fromPhone：手机才带的那段也给看，另标出来
  const base = await planTurn(null, null, { message: '', attachments: [], ctx: where, prewarm: true, fromPhone: true, partsOnly: preset.tools === 'all' ? 'all' : 'narrow', ...(model ? { model } : {}) });
  if (!base) throw Object.assign(new Error('暂时无法生成预览'), { status: 503 });
  const effModel = bareModel(base.effModel || model);
  const parts = base.appendParts.filter(([name, t]) => t && !(common && OF_FOLDER.includes(name)));
  const r = await composePrompt(where, { preset, parts, cwd: where.cwd, model: effModel, memoryOff: base.memoryOff, wait: PREVIEW_WAIT_MS, retry, common, ...(capture ? { capture } : {}) });

  const native = preset.tools === 'all' && preset.body === 'official';
  const textOf = (id) => parts.filter(([n]) => SECTION_OF_PART[n] === id).map(([, t]) => t).join('').trim();
  const segs = r.segs.map((s) => ({ ...s, tokens: roughTokens(s.text), ...(s.id === 'phoneFs' ? { phoneOnly: true } : {}) }));
  const fixed = native && segs.some((s) => ['section', 'append', 'file'].includes(s.kind)) ? IDENTITY_APPEND : IDENTITY_SDK;
  return {
    model: effModel, cwd: common ? null : where.cwd,
    varies: common ? [...(preset.md !== 'none' ? ['md'] : []), ...(preset.mem !== 'none' && !base.memoryOff ? ['mem'] : [])] : [],
    official: r.official ? { version: r.official.version, model: r.official.model } : null,
    missing: preset.body !== 'rewrite' && !r.official,
    fixed: { text: fixed, tokens: roughTokens(fixed) },
    git: native,
    conflicts: r.conflicts,
    segs,
    sections: SECTIONS.map((s) => {
      const text = textOf(s.id);
      return { id: s.id, group: s.group, usable: sectionUsable(s, preset), on: !preset.off.includes(s.id), text, tokens: roughTokens(text), ...(s.id === 'phoneFs' ? { phoneOnly: true } : {}), ...(common && s.parts.some((n) => OF_FOLDER.includes(n)) ? { varies: true } : {}) };
    }),
    total: roughTokens(fixed) + segs.reduce((n, s) => n + s.tokens, 0),
  };
}
