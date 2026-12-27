// 托管实例专用的接口，非托管的服务器一条都不注册。
//   GET  /api/fleet/activity  平台判断能不能休眠（见 fleet/activity.mjs）
//   POST /api/fleet/status    平台推来配额、用量、备份时间（只认平台持有的主令牌）
//   GET  /api/fleet/status    设置页读：由平台接管的项 + 上面那份信息
import { fleetManaged } from '../config/fleet.mjs';
import { portalOrigin } from '../config/fleet-portal.mjs';
import { FLEET_CONTROLLED, fleetStatus, setFleetStatus } from '../runtime/fleet-status.mjs';
import { readBody } from '../runtime/body.mjs';

const reply = (res, status, data) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
};

/** /api/auth 的 features.fleet：界面一启动就知道自己在托管实例里，不必另发请求。非托管时整个键不出现。 */
export function fleetFeature(env = process.env) {
  return fleetManaged(env) ? { portal: portalOrigin(env.BRIDGE_FLEET_PORTAL), controlled: FLEET_CONTROLLED } : null;
}

// 与本机管理员共用身份判定，但不在免登录调试实例上提供给平台的探针。
export async function registerFleetRoutes(router, { identify, noAuth, adminCredential }) {
  if (!fleetManaged() || noAuth) return;
  const { createActivityProbe } = await import('./fleet/activity.mjs');
  const probe = createActivityProbe();
  const owner = (req, res) => {
    const id = identify(req);
    if (id?.kind === 'admin') return true;
    reply(res, !id || id.kind === 'none' ? 401 : 403, { error: '需要实例管理员身份' });
    return false;
  };
  const offs = [
    router.on('GET', '/api/fleet/activity', async (req, res) => {
      if (owner(req, res)) reply(res, 200, await probe.read());
    }),
    router.on('GET', '/api/fleet/status', (req, res) => {
      if (owner(req, res)) reply(res, 200, { managed: true, ...fleetFeature(), ...fleetStatus() });
    }),
    router.on('POST', '/api/fleet/status', async (req, res) => {
      if (!owner(req, res)) return;
      // 主人自己的登录是会话凭据。只有平台手里有主令牌，借此分清是平台在说话。
      if (adminCredential?.(req)?.via !== 'master') return reply(res, 403, { error: '仅限托管平台' });
      let body = null;
      try { body = JSON.parse(String(await readBody(req, 16384))); } catch {}
      if (setFleetStatus(body)) reply(res, 200, { ok: true });
      else reply(res, 400, { error: '内容格式有误' });
    }),
  ];
  return () => { probe.dispose(); for (const off of offs) off(); };
}
