// 更换服务器。先确认那个地址上确实是 Bridge 服务器才写下来：地址填错时原来的连接不受影响。
// 安卓 App 改的是本机存着的地址，随后整页重载；桌面客户端由它自己探测、保存、重新载入（保存的是客户端的配置，只改网页这边不算数）。
import { normalizeServerAddress } from '../../lib/connectPayload.js';
import { isNativeDesktop } from '../../lib/nativeDesktop.js';
import { getServerBase, serverBook, setServerBase } from '../../lib/server.js';
import { askBridge } from '../../lib/serverHello.js';
import { t, tr } from '../../lib/i18n.js';
import { leave } from '../guard.js';

const client = () => { try { return window.BridgeDesktop?.connection || null; } catch { return null; } };
/** 桌面客户端此刻连着哪种服务器：{ kind: 'managed' | 'remote' | 'attach', origin, serverComponent }；没有这个接口回 null */
export const clientLink = () => Promise.resolve(client()?.state?.()).then((s) => s || null, () => null);

/** 本机地址有几种写法，算同一个 @param {string} o */
const plain = (o) => String(o || '').replace(/^(https?:\/\/)(localhost|\[::1\])(?=:|$)/i, '$1127.0.0.1');
/** 填的还是现在这台。客户端守着本机服务器时，换成它自己的地址会被当成「连别处」：客户端随即停掉本机服务器，也就停掉了要连的那台 */
function already(link, origin) {
  if (!link) return false;
  const book = serverBook(), own = link.kind === 'remote' ? [] : [book.publicOrigin, ...(book.alt || []), ...(book.lan || [])];
  return [link.origin, ...own].some((o) => o && plain(o) === plain(origin));
}

const LOST = () => t('无法连接该地址，请检查地址和网络');
/** @param {string} origin */
async function answers(origin) {
  const got = await askBridge(origin);
  if (got !== 'ok') throw new Error(got === 'lost' ? LOST() : t('该地址不是 Bridge 服务器'));
}

/**
 * 换过去。成功回真，页面随即重载；没答应离开、弹层已经关了回假；失败抛出给人看的原因。
 * @param {string} input 用户填的地址
 * @param {{ local?: boolean, alive?: () => boolean }} [o] local：换回此电脑上的服务器，不看地址；alive：弹层还开着没有，关了就不再往下走
 */
export async function changeServer(input, { local = false, alive = () => true } = {}) {
  const origin = local ? '' : normalizeServerAddress(input);
  if (!local && !origin) throw new Error(String(input || '').trim() ? t('地址格式有误，请输入完整的服务器地址') : t('请输入地址'));
  const c = isNativeDesktop() ? client() : null;
  if (!c) await answers(origin);
  else if (!local && already(await clientLink(), origin)) {
    // 旧版设置在客户端里改的是网页自己的请求地址，客户端并不知道：填回原来的地址就是把它去掉
    if (!getServerBase()) throw new Error(t('该地址即为当前连接的服务器'));
    if (!alive() || !(await leave('close')) || !alive()) return false;
    setServerBase(''); location.reload();
    return true;
  } else if (!local) {
    const p = await c.probe(origin);
    if (!p?.ok) throw new Error(tr(p?.error || '') || LOST());
  }
  if (!alive() || !(await leave('close')) || !alive()) return false;
  if (c) {
    const r = await c.set(local ? { kind: 'managed' } : { kind: 'remote', origin });
    if (!r?.ok) throw new Error(tr(r?.error || '') || t('更换失败，请重试'));
    return true;
  }
  setServerBase(origin);
  location.reload();
  return true;
}
