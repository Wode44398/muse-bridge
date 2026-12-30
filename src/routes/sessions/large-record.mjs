// 会话记录过大的提示门槛。只进 GET /api/session 的完整响应：前端据此在输入框上方建议新建会话。
// 与续聊准备阶段的护栏门槛（agents/claude/prepare-resume.mjs）各管各的：那边决定要不要自动继续，
// 这边只是提醒，定得太低会让普通长会话也常年挂着一条横条。
export const LARGE_RECORD_BYTES = 200 * 1024 * 1024;

export const largeFlag = (size) => (size >= LARGE_RECORD_BYTES ? { largeBytes: size } : {});
