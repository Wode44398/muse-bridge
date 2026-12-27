// 成员沙箱：要不要开、用到的程序在哪。
//
//   config.json 的 memberBox：true / false，或 { enabled, agents: ['agy'…], agentsOff: ['codex'…], lan, readOnly: [绝对路径…], bwrap, pasta, nsenter, ip }
//     agents    有开关的几家（config/agents.mjs BOX_DEFAULT_AGENTS）里放开的；不写就不给成员用。在设置里启用沙箱时自动写进来
//     agentsOff 服主手动关掉的：只为了停用再启用沙箱时不把它又放开。两样都由设置里的开关写
//     lan       成员的进程能不能连内网网段（缺省不能；云厂商元数据地址恒不能）
//     readOnly  额外给沙箱看的只读目录（装在 /usr 以外的工具）
//   环境变量 BRIDGE_MEMBER_BOX=1 / 0 压过它；BRIDGE_BWRAP / BRIDGE_PASTA 指定程序位置（验证用）。
// 没开多用户时恒为不开：只有服主一个人用的部署，这个目录里的代码一行都不起作用。
import { accessSync, constants } from 'node:fs';
import { config, FEATURES } from '../../config/index.mjs';
import { BOX_DEFAULT_AGENTS, BOXED_AGENTS } from '../../config/agents.mjs';

const section = (v) => {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  return { enabled: v === true };
};

/** 服主要不要成员进沙箱（平台支不支持、自检过没过另说，见 state.mjs）。 */
export function boxWanted() {
  if (!FEATURES.multiUser) return false;
  const env = String(process.env.BRIDGE_MEMBER_BOX || '').trim();
  if (env === '1') return true;
  if (env === '0') return false;
  return section(config.memberBox).enabled === true;
}

/** 给控制台看的：config.json 里现在存的开没开（改了重启才生效），以及是不是被环境变量定死了。 */
export function boxSetting(saved = config.memberBox) {
  const env = String(process.env.BRIDGE_MEMBER_BOX || '').trim();
  return { saved: saved === true || (!!saved && typeof saved === 'object' && saved.enabled === true), locked: env === '1' || env === '0' };
}

const has = (list, id) => Array.isArray(list) && list.includes(id);

/** 开着沙箱时能给成员用的几家。有开关的（BOX_DEFAULT_AGENTS）写在 agents 里才算：没写过的老配置升级后不会自己多放开一家。 */
export function boxAgents(saved = config.memberBox) {
  const { agents } = section(saved);
  return [...BOXED_AGENTS.filter((id) => !BOX_DEFAULT_AGENTS.includes(id)), ...BOX_DEFAULT_AGENTS.filter((id) => has(agents, id))];
}

/** 放开或关掉一家之后，memberBox 该写成什么；别的键原样。 */
export function withBoxAgent(saved, id, open) {
  const s = section(saved), rest = (list) => (Array.isArray(list) ? list.filter((x) => x !== id) : []);
  return { ...s, agents: [...rest(s.agents), ...(open ? [id] : [])], agentsOff: [...rest(s.agentsOff), ...(open ? [] : [id])] };
}

/** 启用、停用沙箱之后该写成什么。从停用改成启用时，有开关的几家一并写进名单（确认框里说了），服主关掉过的除外。 */
export function withBoxEnabled(saved, enabled) {
  const s = section(saved);
  if (!enabled || s.enabled === true) return { ...s, enabled };
  const add = BOX_DEFAULT_AGENTS.filter((id) => BOXED_AGENTS.includes(id) && !has(s.agents, id) && !has(s.agentsOff, id));
  return { ...s, enabled, agents: [...(Array.isArray(s.agents) ? s.agents : []), ...add] };
}

export const boxAllowsLan = () => section(config.memberBox).lan === true;
export const extraReadOnly = () => (Array.isArray(section(config.memberBox).readOnly) ? section(config.memberBox).readOnly : []).filter((p) => typeof p === 'string' && p.startsWith('/'));

const runnable = (p) => { try { accessSync(p, constants.X_OK); return true; } catch { return false; } };

// 只认固定的几个系统位置，不查 PATH：PATH 里有谁能写的目录不归这里保证，沙箱程序被换掉就等于没有沙箱
const PLACES = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', '/usr/local/bin'];
const ENV = { bwrap: 'BRIDGE_BWRAP', pasta: 'BRIDGE_PASTA' };
const cache = new Map();

/** 沙箱用到的程序（bwrap / pasta / nsenter / ip）的绝对路径；没有返回 ''。 */
export function program(name) {
  if (cache.has(name)) return cache.get(name);
  const given = [process.env[ENV[name]], section(config.memberBox)[name]].filter((p) => typeof p === 'string' && p.startsWith('/'));
  const hit = [...given, ...PLACES.map((d) => `${d}/${name}`)].find(runnable) || '';
  if (hit) cache.set(name, hit);
  return hit;
}
export function _resetProgramsForTest() { cache.clear(); }
