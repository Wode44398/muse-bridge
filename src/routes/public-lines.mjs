// 公网线路的接口（业务在 runtime/public-lines.mjs）。
//
// 管理接口与 /api/admin/public-access 同一道门（管理员身份，远程可用），由 routes/admin.mjs 挂上：
//   GET  /api/admin/public-lines          整份状态
//   POST /api/admin/public-lines/add      { origin, label?, checkId? }            检查通过才登记
//   POST /api/admin/public-lines/update   { origin, label?, enabled?, checkId?, confirm? }  改备注名、停用、启用（启用要重新检查）
//   POST /api/admin/public-lines/remove   { origin, confirm? }
//   POST /api/admin/public-lines/share    { origin }                              分享链接用哪条；空 = 跟主地址
//   POST /api/admin/public-lines/check    { origin, checkId? }                    只检查，不改配置
// 成功回 { ok:true, check?, notice?, state }；失败回 { error, code, check? }。
// 停用、删除的正是这次请求在用的线路时回 409 self-cut 与说明；带 confirm:true 再发一次就照做。
//
// 免登录的只有 GET /api/app/line-check?n=<随机数>：检查时从公网绕回来的那一下，认得就回 { ok:true }，不认得 404，
// 此外什么都不说（随机数一次性、2 分钟有效，见 runtime/public-lines/check.mjs）。
import { readBody } from '../runtime/body.mjs';
import { publicLines } from '../runtime/public-lines.mjs';
import { CHECK_PATH } from '../runtime/public-lines/check.mjs';

const json = (res, status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };

export function registerPublicLineRoutes(router) {
  // 排在所有中间件之前：预览子域之类会提前接管请求，流量归类要先看一眼
  router.use((req, res, url) => { publicLines().note(req, res, url.pathname); }, { order: -300 });
  router.on('GET', CHECK_PATH, (req, res, url) => {
    const status = publicLines().arrive(req, url.searchParams.get('n'));
    if (status === 200) { json(res, 200, { ok: true }); return; }
    res.writeHead(status, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
    res.end(status === 429 ? 'too many requests' : 'not found');
  });
}

export function registerPublicLineAdminRoutes(router, { gate, audit }) {
  const PATH = '/api/admin/public-lines';
  const state = (req) => publicLines().state(req);
  router.on('GET', PATH, (req, res) => { if (gate(req, res)) json(res, 200, state(req)); });

  // cuts(body)：这次操作会不会撤掉这条线路。会的话先看请求是不是正经它进来
  const post = (name, run, cuts = () => false) => router.on('POST', `${PATH}/${name}`, async (req, res) => {
    if (!gate(req, res)) return;
    let b = null;
    try { b = JSON.parse((await readBody(req, 16 * 1024)) || '{}'); } catch {}
    if (!b || typeof b !== 'object' || Array.isArray(b)) { json(res, 400, { error: '请求格式无效', code: 'bad-request' }); return; }
    if (cuts(b) && b.confirm !== true) {
      const why = publicLines().selfCutReason(b.origin, req);
      if (why) { json(res, 409, { error: why, code: 'self-cut' }); return; }
    }
    const r = await run(b);
    if (r.error) { const { status, ...body } = r; json(res, status || 400, body); return; }
    if (name !== 'check') audit?.(req, 'public-lines/' + name, { meta: { lineOrigin: publicLines().canon(b.origin), ...(typeof b.enabled === 'boolean' ? { enabled: b.enabled } : {}) } });
    json(res, 200, { ...r, state: state(req) });
  });
  post('add', (b) => publicLines().add(b));
  post('update', (b) => publicLines().update(b), (b) => b.enabled === false);
  post('remove', (b) => publicLines().remove(b), () => true);
  post('share', (b) => publicLines().setShare(b));
  post('check', (b) => publicLines().check(b));
}
