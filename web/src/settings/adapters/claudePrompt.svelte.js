// 适配层 · Claude Code 的系统提示词预设
import { t } from '../../lib/i18n.js';
import { claudePresets } from '../../lib/promptPresets.svelte.js';
import { createPromptAdapter } from '../state/prompt-adapter.svelte.js';

export default createPromptAdapter({ id: 'claudePrompt', store: claudePresets, when: () => t('下一条消息起生效') });
