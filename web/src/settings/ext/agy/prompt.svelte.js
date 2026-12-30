// 适配层 · Antigravity 的系统提示词预设
import { t } from '../../../lib/i18n.js';
import { agyPresets } from '../../../lib/agy/promptPresets.svelte.js';
import { createPromptAdapter } from '../../state/prompt-adapter.svelte.js';

// 系统提示词在建会话时定下，之后换不了
export default createPromptAdapter({ id: 'agyPrompt', ext: 'agy', store: agyPresets, when: () => t('在新对话中生效') });
