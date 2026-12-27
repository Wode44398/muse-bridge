// 谁有自己的东西可花：服主停用「成员自己的 API Key」之前，告诉他会影响几个人；管理员代发的那一轮能用成员的哪几家 agent 也看它。
import { listUsers } from '../users.mjs';
import { getModule } from '../modules/registry.mjs';
import { holdsProviders } from './claude-providers.mjs';
import { setSpendsOwn } from './identity.mjs';
import { LOGIN_GRANTS, holdsUnder } from './member-accounts/registry.mjs';
import './model-hub/members.mjs';   // 由它告诉 savedHubOf 去哪找
import { savedHubOf } from './model-hub/registry.mjs';
import { ownKeysOpen } from './own-keys.mjs';
import { getPolicy } from './policy.mjs';
import { ownerKey, parseOwnerKey } from './principal.mjs';

const inModule = (id, owner) => { try { return getModule(id)?.holdsKeys?.(owner) === true; } catch { return false; } };
/** 这个成员存着自己的 Key 没有：Claude、Codex、Antigravity、模型中心、Media Studio、dimensio，哪一处都算。 */
const holdsOwnKeys = (owner) => savedHubOf(owner)?.listHubServices().length > 0 || holdsProviders(owner) || holdsUnder(parseOwnerKey(owner)?.id, 'ownKeys') || inModule('studio', owner) || inModule('dimensio', owner);

/** 有几个成员存着。只数人，不说是谁、填了什么。 */
export const ownKeyHolders = () => listUsers().filter((u) => holdsOwnKeys(ownerKey('user', u.id))).length;

// 停用着的不算：那时本人也花不了
setSpendsOwn((id) => {
  const owner = ownerKey('user', id);
  const on = getPolicy().member;
  return (ownKeysOpen(owner) && holdsOwnKeys(owner)) || Object.values(LOGIN_GRANTS).some((g) => on[g] && holdsUnder(id, g));
});
