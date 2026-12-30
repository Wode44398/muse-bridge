// Codex 分页的系统提示词预设接口（设置 › Codex › 系统提示词，发消息处的「提示词预设」）。
// 端点清单与处理在核心 runtime/prompt-presets/routes.mjs，这里只接上 Codex 的那几样。
import os from 'node:os';
import { CODEX_MODEL_DEFAULT } from '@bridge/core/config/capabilities.mjs';
import { registerPresetRoutes } from '@bridge/core/runtime/prompt-presets/routes.mjs';
import { readThreadMeta, updateThreadMeta } from '../codex-history.mjs';
import { ownsThread } from '../ownership.mjs';
import { PROJECTLESS } from '../projectless.mjs';
import { THREAD_RE } from '../pool/homes.mjs';
import { projectOf } from '../agents/codex/chat-entry.mjs';
import { PresetError } from '@bridge/core/runtime/prompt-presets/store.mjs';
import { modelKey, officialFor } from './official.mjs';
import { previewPrompt } from './preview.mjs';
import { catalog } from './sections.mjs';
import * as store from './store.mjs';
import { presetEligible, presetForNew, presetOfMeta, recordOf } from './turn.mjs';

function cwdOf(ctx, { session, project }) {
  // 不选项目的新对话到发消息时才建目录：按主目录算，文件夹指派管不到它
  if (!session && (!project || project === PROJECTLESS)) return os.homedir();
  const p = projectOf(ctx, session || null, project || null);
  if (p.error) throw new PresetError(p.error, p.status || 400);
  return p.project.path;
}

const metaOf = (ctx, id) => {
  if (!ownsThread(ctx, id)) throw new PresetError('会话不存在', 404);
  return readThreadMeta(id, ctx.codexHist);
};

export function registerCodexPromptRoutes(router, { identify }) {
  registerPresetRoutes(router, {
    identify, base: '/api/codex/prompt-presets', event: 'codex', product: 'Codex', store,
    eligible: (ctx) => ctx.allowCodex !== false && presetEligible(ctx),
    sections: catalog,
    modelKey,
    defaultModel: CODEX_MODEL_DEFAULT,
    officialFor: (_ctx, model) => officialFor(model),
    preview: previewPrompt,
    presetForNew,
    cwdOf,
    sessionId: THREAD_RE,
    session: {
      // 正文下一条消息起换；说明与追加内容写在对话开头，只对新对话起作用——界面上注明，这里不拦
      info: (ctx, id) => ({ applies: true, current: presetOfMeta(ctx, metaOf(ctx, id)).id }),
      canSwitch: () => true,
      refuse: '此对话无法更换提示词预设',
      set(ctx, id, p) {
        metaOf(ctx, id);
        if (!updateThreadMeta(id, ctx.codexHist, { promptPreset: recordOf(p) })) throw new PresetError('会话不存在', 404);
      },
    },
  });
}
