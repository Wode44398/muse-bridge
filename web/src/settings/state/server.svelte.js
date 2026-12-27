// 服务器几页共用的数据：一个接口一份，概况、运行状况、更新与分发、日志都从这里拿。读法见 source.svelte.js，换算见 serverView.js。
import { api } from '../../lib/api.js';
import { fetchServerInfo } from '../../lib/appUpdate.js';
import { serverOnThisMachine } from '../../lib/nativeDesktop.js';
import { loadLines, pl } from '../../lib/publicLines.svelte.js';
import { createSource } from './source.svelte.js';

const get = (path, o) => createSource(() => api.get(path), o);
export const ping = get('/api/admin/ping');
export const service = get('/api/admin/service');
export const overview = get('/api/admin/overview');
export const active = get('/api/admin/active');
export const access = get('/api/admin/access');
export const net = get('/api/net');
export const devices = get('/api/devices?all=1');
export const logs = get('/api/admin/logs?n=400', { fresh: 0 });
let lines = /** @type {Promise<boolean> | null} */ (null);
/** 公网线路。那份状态带写操作、两套外壳共用，在 lib/publicLines.svelte.js；概况、根页、网络页同一刻要它时只问一次 */
export const readLines = () => (lines ||= loadLines().then((ok) => ok || pl.unsupported).finally(() => { lines = null; }));
/** 公网访问：内置隧道或自有域名。令牌从不回显，只说存过没有 */
export const publicAccess = get('/api/admin/public-access');
/** 默认文件夹：在用的、配置里写着的、是不是还没生效 */
export const vault = get('/api/admin/vault');
/** 平台托管的实例才有：配额、用量、备份 */
export const fleet = get('/api/fleet/status');
/** 版本、公网地址；不是管理员也读得到 */
export const info = createSource(() => fetchServerInfo());
/** 近 7 天的崩溃报告，最多 3 份 */
export const crashes = createSource(async () => {
  const r = await api.post('/api/palette/run', { op: 'feedback.diagnose', args: { minutes: 1, limit: 1 } });
  return r?.ok ? { list: r.data?.crashes || [] } : null;
});

/** 桌面客户端能重启的只有装在此电脑上的服务器：连着远端时它的 runtime 桥照样在，动的却是本机那一套 */
export const clientRuntime = () => { try { return serverOnThisMachine() && typeof window.BridgeDesktop?.runtime?.restart === 'function' ? window.BridgeDesktop.runtime : null; } catch { return null; } };
/** 同上，启停窗口与偏好 */
export const clientProcess = () => { try { return (serverOnThisMachine() && window.BridgeDesktop?.serverProcess) || null; } catch { return null; } };
/** 服务器就在眼前这台上：客户端连的是本机，或这个页面是在服务器本机上直接打开的（请求没有经过代理与隧道） */
export const here = () => (window.BridgeDesktop ? serverOnThisMachine() : ping.value?.remote === false);
