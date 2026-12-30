// Claude 分页的系统提示词预设接口（设置 › Claude Code › 系统提示词，用量环面板的「提示词预设」）。
// 端点清单与处理在 runtime/prompt-presets/routes.mjs，这里只接上 Claude 的那几样。
import { chatPrefsFor, setChatPrefsPreset } from '../runtime/chat-prefs.mjs';
import {
  SECTIONS, canSwitchTo, officialFile, officialFor, presetEligible, presetFixed, presetForNew, presetFromRecord, recordForSwitch, sessionRecord,
} from '../runtime/claude-prompt.mjs';
import * as store from '../runtime/claude-prompt/store.mjs';
import { bareModel } from '../runtime/claude-prompt/official.mjs';
import { previewPrompt } from '../runtime/claude-prompt/preview.mjs';
import { registerPresetRoutes } from '../runtime/prompt-presets/routes.mjs';

export function registerClaudePromptRoutes(router, { identify }) {
  registerPresetRoutes(router, {
    identify, base: '/api/claude/prompt-presets', event: 'claude', product: 'Claude Code', store,
    eligible: presetEligible,
    sections: () => SECTIONS.map(({ id, group, need, skills }) => ({ id, group, need, skills: !!skills })),
    modelKey: bareModel,
    officialFor: (ctx, model, o) => officialFor(officialFile(ctx), model, o),
    preview: previewPrompt,
    presetForNew,
    sessionId: /^[0-9a-fA-F-]{8,80}$/,
    session: {
      // 项目对话、插件自己的运行模式不归预设管
      info: (ctx, id) => { const prefs = chatPrefsFor(ctx, id); return { applies: !presetFixed(ctx, prefs), current: presetFromRecord(ctx, sessionRecord(ctx, prefs)).id }; },
      canSwitch: canSwitchTo,
      refuse: '该预设的工具范围与此对话不同，只能在新对话中选用',
      set: (ctx, id, p) => setChatPrefsPreset(ctx, id, recordForSwitch(p)),
    },
    row: (p) => ({ tools: p.tools, skills: p.skills }),
  });
}
