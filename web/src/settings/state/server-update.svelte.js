// 服务器更新的现状（/api/admin/server-update）：概况的待处理与「更新与分发」共用一份。
// 去 GitHub 重新查、发起更新用 lib/serverUpdate.svelte.js 那一套文案，旧外壳也是它。
import { api } from '../../lib/api.js';
import { createSource } from './source.svelte.js';
export const serverUpdate = createSource(() => api.get('/api/admin/server-update'));
/** 不看服务器的缓存，现在去问一次 */
export const checkUpdate = async () => { const r = await api.get('/api/admin/server-update?refresh=1'); serverUpdate.put(r); return r; };
