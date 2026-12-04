// 「刚连上一台服务器」的一次性标记。首屏连接（扫码 / 手填）成功后要整页重载、按新地址走一遍正常启动，
// 重载前记一笔（sessionStorage 跨重载还在、关掉 App 就没了），启动后据此：
//   · 还没登录 → 主页的登录页自己打开，按「第一次见面」说「欢迎」；
//   · 已经登录 → 盖一屏「已连上 / 欢迎，某某」，列出这台服务器上能用的分页，点「开始使用」收起、标记作废。
// 放久了的不认（十分钟）：中途杀掉 App 过了很久再回来，不该又弹一次。
import { BUILTIN_HOME } from '../homeLayout.svelte.js';
import { screenOn } from '../state.svelte.js';
import { screenAgents } from '../../../../src/config/agents.mjs';
import { api } from '../api.js';

const KEY = 'bridge-onboard-arrival';
const TTL = 10 * 60_000;

function read() {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    if (v && typeof v.via === 'string' && Date.now() - (v.at || 0) < TTL) return v;
  } catch {}
  return null;
}

/** via：'scan' 扫码连上 | 'code' 手填配对码或令牌 | 'open' 只填了地址、进去再登录 */
export const arrival = $state({ via: read()?.via || '' });

export function markArrival(via) {
  try { sessionStorage.setItem(KEY, JSON.stringify({ via, at: Date.now() })); } catch {}
}
export function clearArrival() {
  arrival.via = '';
  try { sessionStorage.removeItem(KEY); } catch {}
}

// 主页入口的 key → 品牌标用的 agent id
const MARK_OF = { claude: 'claude', chatgpt: 'codex', agy: 'agy', harness: 'dimensio', studio: 'studio' };

/**
 * 这台服务器上的分页和各自的状态。管理员看全部五个（/api/agents：开关、能不能跑、认证配没配）；
 * 成员只看对自己开着的，开着就是能用。读不到状态（旧服务端 / 网络）时按开着的算「可用」。
 */
export async function loadPages(isAdmin) {
  let st = null;
  if (isAdmin) {
    try { const r = await api.get('/api/agents'); st = Array.isArray(r?.agents) ? r.agents : null; } catch {}
  }
  const list = isAdmin && st ? BUILTIN_HOME : BUILTIN_HOME.filter((p) => screenOn(p.key));
  return list.map((p) => {
    let state = 'ready';
    if (st) {
      const ags = st.filter((a) => screenAgents(p.key).includes(a.id));
      if (!ags.length || !ags.some((a) => a.switch && a.enabled)) state = 'off';
      else if (ags.some((a) => a.enabled && a.runnable && a.authed)) state = 'ready';
      else if (ags.some((a) => a.enabled && a.runnable)) state = 'auth';
      else state = 'missing';
    }
    return { key: p.key, label: p.label, mark: MARK_OF[p.key] || p.key, state };
  });
}
