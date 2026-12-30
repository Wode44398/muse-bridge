// Antigravity 分页的系统提示词预设接口（设置 › Antigravity › 系统提示词，新建页的「提示词预设」）。
// 端点清单与处理在核心 runtime/prompt-presets/routes.mjs，这里只接上 agy 的那几样。
import { registerPresetRoutes } from '@bridge/core/runtime/prompt-presets/routes.mjs';
import { PresetError } from '@bridge/core/runtime/prompt-presets/store.mjs';
import { acpClientsOf } from '../acp/index.mjs';
import { resolveContinueTarget, resolveNewTarget, turnWorkDir } from '../agents/agy/work-dir.mjs';
import { getSessionMeta } from '../sessions.mjs';
import { loadAgySettings } from '../settings.mjs';
import { discardSpares } from '../spare.mjs';
import { standaloneRoot } from '../standalone.mjs';
import { MODEL_KEY, officialFor } from './official.mjs';
import { previewPrompt } from './preview.mjs';
import { catalog } from './sections.mjs';
import * as store from './store.mjs';
import { presetEligible, presetForNew, presetOfRecord } from './turn.mjs';

async function cwdOf(ctx, { session, project }) {
  const settings = loadAgySettings(ctx.agyDir);
  const savedMeta = session ? getSessionMeta(ctx.agyDir, session) : null;
  // 不进文件夹的新对话到发消息时才各建一只目录，文件夹指派管不到它
  if (!session && !project) return standaloneRoot(ctx);
  const r = session ? await resolveContinueTarget(ctx, session, { settings, savedMeta }) : resolveNewTarget(ctx, { parsed: { agyProjectId: project }, settings });
  if (r.error) throw new PresetError(r.error, r.status || 400);
  return turnWorkDir(ctx, { savedMeta, cwd: r.workDir, settings });
}

let watching = false;
export function registerAgyPromptRoutes(router, { identify }) {
  registerPresetRoutes(router, {
    identify, base: '/api/agy/prompt-presets', event: 'agy', product: 'Antigravity', store,
    eligible: (ctx) => ctx.allowAgy !== false && presetEligible(ctx),
    sections: catalog,
    modelKey: () => MODEL_KEY,
    officialFor: (ctx, _model, { retry } = {}) => officialFor(ctx, { retry }),
    preview: previewPrompt,
    presetForNew,
    cwdOf,
    sessionId: /^[\w-]{8,80}$/,
    session: {
      // 正文在建会话时就固定，老对话一律不换预设；它记着的那套改了追加内容，下一轮照样用上新的
      info: (ctx, id) => ({ applies: true, fixed: true, current: presetOfRecord(ctx, getSessionMeta(ctx.agyDir, id)?.promptPreset).id }),
      canSwitch: () => false,
      refuse: '对话开始后不能更换提示词预设，请在新对话中选用',
      set() {},
    },
  });
  if (watching) return;
  watching = true;
  store.onPromptPresets((ctx) => {
    discardSpares(ctx);
    for (const c of acpClientsOf(ctx)) c.notePromptChanged?.();
  });
}
