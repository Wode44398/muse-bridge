// Antigravity / Codex 两页的「会话父子关系」：GET /api/collab/family?agent=<这一家> 的 links，
// 给侧栏行首「谁开的」标记、工具行认出联系的是哪个会话用。分页起来时 watchFamily(agent) 一次；之后跟着总线：
// family（派生、接任改挂、收件箱）到了去抖重拉，hello（重连）重拉。接口回 401 / 403 / 404 = 这个身份没有这套功能，
// 不再拉，等下一次 hello 再试。数据只在内存里。
import { busOn } from './bus.js';
import { getFamily, isGone } from './collab/api.js';
import { originIndex } from './collabRelay.js';

const RELOAD_MS = 500;

// links 与按子会话 id 的索引：整份替换（$state.raw），组件读 originOf 时跟着它更新
let state = $state.raw({});
const watched = new Set();
const gone = new Set();
const inflight = new Map();
let timer = 0;
let offBus = null;

function put(agent, links) {
  state = { ...state, [agent]: { links, origins: originIndex(links, agent) } };
}

// 请求还没回来时又要拉（期间到了 family 事件）：记一笔，回来后补拉一次——不然这次请求可能是事件之前的快照，那次变化就漏了
const again = new Set();

async function load(agent) {
  if (gone.has(agent)) return;
  if (inflight.has(agent)) { again.add(agent); return inflight.get(agent); }
  const p = (async () => {
    try {
      const r = await getFamily(agent);
      put(agent, Array.isArray(r?.links) ? r.links : []);
    } catch (e) {
      if (isGone(e)) { gone.add(agent); again.delete(agent); put(agent, []); }
    } finally {
      inflight.delete(agent);
      if (again.delete(agent)) load(agent);
    }
  })();
  inflight.set(agent, p);
  return p;
}

function reloadAll(delay = RELOAD_MS) {
  clearTimeout(timer);
  timer = setTimeout(() => { for (const a of watched) load(a); }, delay);
}

function onBus(ev) {
  if (ev?.type === 'hello') { gone.clear(); reloadAll(200); return; }
  if (ev?.type === 'family') reloadAll();
}

/** 本机刚改过父子关系（入组 / 退组）：服务端不为它发 family 事件，马上重拉在盯的几家。 */
export function refreshFamily() { reloadAll(0); }

/** 分页起来时调（可重复调）：拉一次这一家的父子关系，之后跟着总线更新。 */
export function watchFamily(agent) {
  if (typeof window === 'undefined' || !agent) return;
  watched.add(agent);
  if (!offBus) offBus = busOn(onBus);
  if (!state[agent] && !inflight.has(agent)) load(agent);
}

/** 这一家相关的全部 links（没拉到回 []）。 */
export function familyLinks(agent) {
  return state[agent]?.links || [];
}

/** 这一家的某条会话是谁开的：{ agent, sessionId } | null。 */
export function originOf(agent, sessionId) {
  if (!sessionId) return null;
  return state[agent]?.origins.get(String(sessionId)) || null;
}
