// Antigravity 会话历史的按需读取：往前翻页、单个工具的全文、活动概要、改动清单。
// 归属校验与会话详情同一条路（loadAgySessionDetail），这里不另开读文件的入口。

import { sendJson as sendBigJson } from '@bridge/core/routes/static-compress.mjs';
import { loadAgySessionDetail } from '../sessions.mjs';
import { clampLimit, messageKey, pageOf, PAGE_DEFAULT } from '../session-page.mjs';
import { changesOf, findTool, outlineOf, toolFull } from '../session-views.mjs';

const refuse = (status, error, code) => { throw Object.assign(new Error(error), { status, code }); };

// 缺省与非法要分得开：Number('') 是 0，会被当成「从头开始」
function indexParam(url, name) {
  const raw = url.searchParams.get(name);
  return raw !== null && /^\d{1,9}$/.test(raw) ? Number(raw) : null;
}

function pageView(detail, url) {
  const list = Array.isArray(detail.messages) ? detail.messages : [];
  const before = indexParam(url, 'before');
  if (before === null) refuse(400, 'before 参数无效');
  // 下标只在内容没变时有意义：接口两次之间会话可能被回滚、压缩或换了来源，核对接口处那条还是不是同一条
  if (before > list.length || (before < list.length && messageKey(list[before]) !== (url.searchParams.get('at') || ''))) {
    refuse(409, '对话内容已更新', 'history_changed');
  }
  const page = pageOf(list, { limit: clampLimit(url.searchParams.get('limit')) || PAGE_DEFAULT, before });
  return { ...page, headKey: messageKey(list[page.start]) };
}

function toolView(detail, url) {
  const tool = findTool(detail.messages, url.searchParams.get('toolCallId'), indexParam(url, 'i') ?? -1);
  // 带 code：旧服务端没有这个接口时也是 404，前端要分得开
  if (!tool) refuse(404, '未找到该工具调用', 'tool_not_found');
  return toolFull(tool);
}

export function registerAgySessionHistoryRoutes(router, { agyCtx, sendJson }) {
  const serve = (name, view) => router.on('GET', `/api/agy/session-${name}`, async (req, res, url) => {
    const ctx = agyCtx(req, res); if (!ctx) return;
    const id = String(url.searchParams.get('id') || '').trim();
    if (!id) { sendJson(res, 400, { error: '缺少会话 id' }); return; }
    try {
      const detail = await loadAgySessionDetail(ctx, id, { cwd: url.searchParams.get('cwd') || '' });
      await sendBigJson(req, res, view(detail, url), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
    } catch (err) {
      sendJson(res, err?.status || 500, { error: err?.message || '加载会话失败', ...(err?.status && err.code ? { code: err.code } : {}) });
    }
  });

  serve('page', pageView);
  serve('tool', toolView);
  serve('outline', (detail, url) => outlineOf(detail.messages, { before: indexParam(url, 'before') ?? undefined }));
  serve('changes', (detail) => changesOf(detail.messages, { cwd: detail.cwd || '' }));
}
