// 成员自己的模型中心：每人一份（registry.mjs createHub），登记与目录在 <数据根>/model-hub/users/<成员 id>/，Key 在他的凭据库里。
//
// 要成员沙箱可用、服主也没停用「自己的 API Key」才放行（own-keys.mjs ownHubGate）。没放行时服务照留、照列，本人能删，
// 但不发布给任何 agent，网关不认，Key 取不出来；放行了自动接着用。
//
// 沙箱里的程序（dimensio）连不到网关的端口，从门上的 hub 进来：是谁由门的令牌认，地址里只剩「哪个服务、哪种协议」。
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { DATA_ROOT } from '../paths.mjs';
import { accountEvents } from '../account-lifecycle.mjs';
import { onBoxState, registerDoor } from '../member-box.mjs';
import { onOwnKeysChange } from '../own-keys.mjs';
import { ownerKey, parseOwnerKey } from '../principal.mjs';
import { getUserById } from '../../users.mjs';
import { dropGatewayKey, serveGateway } from './gateway.mjs';
import { createHub, setMemberHubs } from './registry.mjs';

const ROOT = path.join(DATA_ROOT, 'model-hub', 'users');
const hubs = new Map();        // owner → 他那一份
const listeners = new Set();

/** 某个成员的那一份（没有就建，建了不等于写盘）。owner 必须是成员账号。 */
export function memberHub(owner) {
  let hub = hubs.get(owner);
  if (hub) return hub;
  if (parseOwnerKey(owner)?.kind !== 'user') throw new Error('只有成员才有自己的模型中心');
  hub = createHub(owner);
  hub.onHubChange(() => { for (const fn of listeners) { try { fn(owner); } catch (e) { console.error('[model-hub] listener:', e?.message || e); } } });
  hubs.set(owner, hub);
  return hub;
}
/** 哪个成员的那一份变了，或给不给用变了：fn(owner)。 */
export function onMemberHubChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

const saved = () => { try { return readdirSync(ROOT, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => ownerKey('user', e.name)); } catch { return []; } };

const refresh = () => { for (const hub of hubs.values()) hub.refreshHub(); };   // 顺带通知（onHubChange）
/** 启动时调一次（网关已起、扩展已加载）：把存着的发布出去，和各人的 Media Studio 对一次账。 */
export function initMemberHubs() {
  for (const owner of saved()) {
    if (!getUserById(parseOwnerKey(owner).id)) continue;
    try { const hub = memberHub(owner); hub.refreshHub(); hub.reconcileStudio(); }
    catch (e) { console.error('[model-hub] 成员的模型中心没起来：', e?.message || e); }
  }
}
onOwnKeysChange(refresh);
onBoxState(refresh);

// 网关那头只认已经建起来的，或盘上确实有的：拼一个不存在的成员进来，不该因此建出一份
setMemberHubs((owner) => hubs.get(owner) || (existsSync(path.join(ROOT, parseOwnerKey(owner)?.id || ' ')) ? memberHub(owner) : null));
registerDoor('hub', (req, res, { id, rest }) => serveGateway(req, res, ownerKey('user', id), rest));

accountEvents.on('ended', ({ key, reason } = {}) => {
  if (reason !== 'deleted' || parseOwnerKey(key)?.kind !== 'user') return;
  try { memberHub(key).destroy(); } catch (e) { console.error('[model-hub] 删除成员的模型中心失败：', e?.message || e); }
  hubs.delete(key);
  dropGatewayKey(key);
});

export function _resetMemberHubsForTests() { for (const h of hubs.values()) h._resetHubForTests(); hubs.clear(); }
