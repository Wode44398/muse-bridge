// 运行时限制跟随本次部署，不写回个人数据卷。脱离托管后原有设置仍然有效。
import { normAgentList } from './agents.mjs';

export const fleetManaged = (env = process.env) => env.BRIDGE_FLEET_MANAGED === '1';

// 启动时说明一句。误设会让网络、更新、成员这些项变成只读，写成 true 之类又完全不起作用，两种都要看得出来。没设就不出声。
export function fleetNotice(env = process.env) {
  const v = String(env.BRIDGE_FLEET_MANAGED ?? '').trim();
  if (fleetManaged(env)) return '由独立实例平台托管（BRIDGE_FLEET_MANAGED=1）：网络、更新、成员、监听与反馈由平台决定。个人主机请去掉这个变量。';
  return !v || /^(0|false|no|off)$/i.test(v) ? '' : 'BRIDGE_FLEET_MANAGED 的值无效，已忽略，按个人主机运行。只有写成 1 才表示由平台托管。';
}

// 恢复旧卷时继续使用平台当前的认证配置。格式错误必须停止启动，避免悄悄采用卷内旧值。
export function fleetTokenHash(env = process.env) {
  if (!fleetManaged(env) || env.BRIDGE_FLEET_TOKEN_HASH == null) return '';
  const value = env.BRIDGE_FLEET_TOKEN_HASH;
  if (!/^[0-9a-f]{64}$/.test(value)) throw new Error('托管实例的管理员令牌摘要格式无效。');
  if (env.BRIDGE_NO_AUTH === '1') throw new Error('托管管理员认证与免登录模式不能同时使用。');
  return value;
}

export const FLEET_TOKEN_HINT = '管理员登录由托管平台管理，请从平台进入实例。';

export function fleetAgents(env = process.env) {
  if (!fleetManaged(env) || env.BRIDGE_FLEET_ALLOWED_AGENTS == null) return null;
  return normAgentList(String(env.BRIDGE_FLEET_ALLOWED_AGENTS).split(','));
}

const allowed = fleetAgents();
export const fleetAllows = (id) => !allowed || allowed.includes(id);

export function updateHint(env = process.env) {
  return String(env.BRIDGE_UPDATE_HINT || '').trim() || (fleetManaged(env) ? '实例镜像由托管平台统一更新。' : '');
}
