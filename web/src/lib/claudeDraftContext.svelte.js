// Claude 新对话的预计上下文占用（服务端 routes/draft-context.mjs）：用量环与弹层在发第一条消息之前显示它。
import { api } from './api.js';
import { draftContextParams } from './chat.svelte.js';
import { createDraftContext } from './draftContext.svelte.js';
import { session, ui } from './state.svelte.js';

export const claudeDraft = createDraftContext({
  params: () => (session.id || ui.offline ? null : draftContextParams()),
  load: async (p) => ({ data: (await api.post('/api/claude/draft-context', p))?.usage || null }),
});
