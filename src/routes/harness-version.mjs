// 设置 › 各分页 › 运行组件（runtime/harness-version/）。只给主机管理员：状态里有本机路径，更新会停服或换进程。
//   GET  /api/harness/<agent>          → 状态（不去官方查）
//   POST /api/harness/<agent>/check    → 去官方查最新版，回状态
//   POST /api/harness/<agent>/update   → 开始更新（多半是后台任务：取包、等空闲），回 { ok, status }
//   POST /api/harness/<agent>/cancel   → 撤回还在等空闲的更新
// agent：claude | codex | agy | dimensio；对应扩展没装 → 404。
// /api/harness/* 其余路径是 dimensio 的反代；它靠 HARNESS_VERSION_PATH_RE（runtime/harness-version/common.mjs）放过这几条，加接口要同步改那条正则。
import { harnessAvailable, harnessCancel, harnessCheck, harnessStatus, harnessUpdate, HARNESS_AGENTS } from '../runtime/harness-version/index.mjs';
import { appendAudit } from '../runtime/audit-log.mjs';

const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };

export function registerHarnessVersionRoutes(router, { identify }) {
  const gate = (req, res) => {
    const id = identify(req);
    if (id && id.kind === 'admin') return true;
    json(res, id && id.kind !== 'none' ? 403 : 401, { ok: false, error: '仅管理员可用' });
    return false;
  };
  const agentOf = (req, res, suffix = '') => {
    const m = new RegExp(`^/api/harness/([a-z]+)${suffix}$`).exec(new URL(req.url, 'http://x').pathname);
    const agent = m && m[1];
    if (!agent || !HARNESS_AGENTS.includes(agent) || !harnessAvailable(agent)) { json(res, 404, { ok: false, error: '未找到该运行组件' }); return null; }
    return agent;
  };
  for (const agent of HARNESS_AGENTS) {
    router.on('GET', `/api/harness/${agent}`, async (req, res) => {
      if (!gate(req, res) || !agentOf(req, res)) return;
      json(res, 200, await harnessStatus(agent));
    });
    router.on('POST', `/api/harness/${agent}/check`, async (req, res) => {
      if (!gate(req, res) || !agentOf(req, res, '/check')) return;
      json(res, 200, await harnessCheck(agent));
    });
    router.on('POST', `/api/harness/${agent}/update`, async (req, res) => {
      if (!gate(req, res) || !agentOf(req, res, '/update')) return;
      const r = await harnessUpdate(agent);
      try { appendAudit({ actor: 'admin', action: 'harness_update', target: agent, meta: r.error ? { error: r.error } : undefined }); } catch {}
      if (r.error) { json(res, r.status || 400, { ok: false, error: r.error }); return; }
      json(res, 200, r);
    });
    router.on('POST', `/api/harness/${agent}/cancel`, async (req, res) => {
      if (!gate(req, res) || !agentOf(req, res, '/cancel')) return;
      const r = await harnessCancel(agent);
      if (r.error) { json(res, r.status || 400, { ok: false, error: r.error }); return; }
      json(res, 200, r);
    });
  }
}
