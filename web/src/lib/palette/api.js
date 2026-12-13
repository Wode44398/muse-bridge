// 面板 ⇄ 服务端操作表（src/routes/palette.mjs）。操作表就是给 agent 用的那一张：这里只是换一条走登录态的路。
import { api } from '../api.js';

/** 这个身份此刻能用的操作：[{ name, group, groupTitle, title, access, slow, params }]；拿不到（老服务端）回 []。 */
export async function listOps() {
  try { const r = await api.get('/api/palette/ops'); return Array.isArray(r?.ops) ? r.ops : []; } catch { return []; }
}

/** 执行一条操作，回它的 data；失败抛 Error（message 是服务端给人看的那句，code 在 .code 上）。危险操作要 confirmed。 */
export async function runOp(op, args = {}, { confirmed = false } = {}) {
  let r;
  try { r = await api.post('/api/palette/run', { op, args, ...(confirmed ? { confirmed: true } : {}) }); }
  catch (e) {
    const body = e && e.body && typeof e.body === 'object' ? e.body : null;
    const err = body && body.error && typeof body.error === 'object' ? body.error : null;
    throw Object.assign(new Error((err && err.message) || (e && e.message) || 'failed'), { code: (err && err.code) || '', status: (e && e.status) || 0 });
  }
  if (r && r.ok === false) throw Object.assign(new Error(r.error?.message || 'failed'), { code: r.error?.code || '' });
  return r ? r.data : null;
}
