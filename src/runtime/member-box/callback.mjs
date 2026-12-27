// 沙箱里的程序往回找 bridge 办事（工具、审批、落盘……）走的门：只放行各家登记过的那几类接口。
// 出示的凭据得是他本人的、铸给这一家的（agent-device-token.mjs）；门已经从地址里认出是谁，这里再对一次是不是同一个人。
import http from 'node:http';
import { PORT } from '../../config/index.mjs';
import { agentDeviceTokenCtx } from '../agent-device-token.mjs';
import { doorUrl, registerDoor } from './door.mjs';

const NAME = 'bridge';
const allowed = new Map();   // agent → 放行哪些路径（正则）

/** 登记一家：它的实例能调哪些接口。 */
export function allowCallback(agent, paths) { allowed.set(agent, paths); }
/** 沙箱里填给实例的 bridge 地址。 */
export const callbackUrl = (id) => doorUrl(id, NAME);

const refuse = (res, status, message) => {
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ error: { message, type: 'invalid_request_error' } }));
};

registerDoor(NAME, (req, res, { id, rest }) => {
  const at = rest.split('?')[0], who = agentDeviceTokenCtx(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  // 归一化之后和原样一致才放：.. 与它的百分号写法都会在这里露出来
  if (who?.ctx.user !== id || !allowed.get(who.agent)?.test(at) || new URL(at, 'http://x').pathname !== at) return refuse(res, 404, 'not found');
  const up = http.request({ host: '127.0.0.1', port: PORT, method: req.method, path: rest, headers: { ...req.headers, host: `127.0.0.1:${PORT}` } }, (r) => { res.writeHead(r.statusCode || 502, r.headers); r.pipe(res); });
  up.on('error', (e) => refuse(res, 502, `无法连接 bridge（${e?.code || '网络错误'}）`));
  res.on('close', () => up.destroy());
  req.pipe(up);
});
