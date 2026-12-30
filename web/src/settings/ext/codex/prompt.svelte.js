// 适配层 · Codex 的系统提示词预设
import { t } from '../../../lib/i18n.js';
import { codexPresets } from '../../../lib/codex/promptPresets.svelte.js';
import { createPromptAdapter } from '../../state/prompt-adapter.svelte.js';

// 正文每条消息都带，追加指令与说明写在线程开头，恢复时改不了
export default createPromptAdapter({ id: 'codexPrompt', ext: 'codex', store: codexPresets, when: () => t('正文下条消息生效，其余限新对话') });
