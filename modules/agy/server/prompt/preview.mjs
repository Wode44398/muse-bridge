// 设置页的全文预览：按一套预设（可带还没保存的改动）算出一条新对话实际会用的系统提示词。
import { roughTokens } from '@bridge/core/runtime/prompt-presets/context.mjs';
import { within, withTokens } from '@bridge/core/runtime/prompt-presets/compose.mjs';
import { buildAgySessionTooling } from '../mcp/config.mjs';
import { loadAgySettings } from '../settings.mjs';
import { MODEL_KEY, anyOfficial, officialFor } from './official.mjs';
import { SECTIONS, sectionOf } from './sections.mjs';
import { previewSegs } from './turn.mjs';

const PREVIEW_WAIT_MS = 50_000;   // 第一次要现取官方正文，比发消息时多等一会儿
// 这几段讲的是某个文件夹，换个项目就不是这些字
const OF_FOLDER = ['collab', 'memory', 'cwd', 'dirs'];

/** 不给 cwd = 只算所有项目共有的部分，不拿默认目录冒充。字段含义同 Claude 的预览（核心 runtime/claude-prompt/preview.mjs）。 */
export async function previewPrompt(ctx, { preset, cwd, model, retry, capture } = {}) {
  const common = !cwd;
  const settings = loadAgySettings(ctx.agyDir);
  const { promptParts, additionalDirectories } = buildAgySessionTooling({ ctx, settings, cwd: cwd || '', additionalDirectories: settings.additionalDirectories || [] });
  const parts = promptParts.filter(([name]) => !(common && OF_FOLDER.includes(name)));
  const exact = preset.body === 'rewrite' && !preset.text.trim() ? null
    : await within(PREVIEW_WAIT_MS, officialFor(ctx, { retry, ...(capture ? { capture } : {}) }).catch(() => null));
  const official = exact || await anyOfficial(ctx);
  const r = await previewSegs(preset, { parts, cwd: cwd || '', additionalDirectories, exact, official });
  const segs = withTokens(r.segs);
  const fixed = roughTokens(r.fixed);
  const textOf = (id) => parts.filter(([name]) => sectionOf(name) === id).map(([, t]) => t).join('\n').trim();
  return {
    model: model || MODEL_KEY, cwd: common ? null : cwd,
    varies: common && r.kind !== 'bare' ? ['md'] : [],
    official: official ? { version: official.version, model: official.model } : null,
    missing: preset.body !== 'rewrite' && !official,
    fixed: { text: r.fixed, tokens: fixed },
    git: null,
    conflicts: r.conflicts,
    segs,
    sections: SECTIONS.map(({ id, group }) => {
      const text = textOf(id);
      return { id, group, usable: true, on: !preset.off.includes(id), text, tokens: roughTokens(text), ...(common && OF_FOLDER.includes(id) ? { varies: true } : {}) };
    }),
    total: fixed + segs.reduce((n, s) => n + s.tokens, 0),
  };
}
