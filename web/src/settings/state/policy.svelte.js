// 注册与额度策略在本机的一份：默认额度页改它，成员的个人额度要拿默认值当占位字。
// 旧外壳读的是 lib/agentSettings 那一份，读到、写成都同步过去，免得换回旧版还是旧值。
import { api } from '../../lib/api.js';
import { adoptPolicy } from '../../lib/agentSettings.svelte.js';
import { invalidResponse } from '../../lib/adminUserChange.js';
import { sa } from '../../lib/serverAdmin.svelte.js';
import { createSource } from './source.svelte.js';

function share(v) { adoptPolicy(v); if (typeof v.registrationOpen === 'boolean') sa.registrationOpen = v.registrationOpen; return v; }
/** 现取一份，不经过本机存着的：整份替换的那几项要以服务器上此刻的为底 */
export async function fetchPolicy() {
  const r = await api.get('/api/admin/policy');
  if (!r?.policy) throw invalidResponse();   // 代理页、登录页也是 200
  return share(r);
}
export const policy = createSource(fetchPolicy);
/** 写操作的回答里带着新的一份 @param {any} r */
export function adopt(r) { if (r?.policy) policy.put(share({ ...policy.value, policy: r.policy, ...(typeof r.registrationOpen === 'boolean' ? { registrationOpen: r.registrationOpen } : {}) })); }
export async function postPolicy(body) {
  const r = await api.post('/api/admin/policy', body);
  if (!r?.policy && !r?.error) throw invalidResponse();
  return r;
}
