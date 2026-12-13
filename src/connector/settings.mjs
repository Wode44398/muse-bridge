// 连接器的设置（数据根 connector/settings.json）：设置 › Agent 接入 › 连接器、agent 操作 connector.settings_set 读写同一份。
// 只有服务器主机能改；成员只读得到与自己有关的几项（routes.mjs 过滤）。

import path from 'node:path';
import { ROOT } from '../config/index.mjs';
import { readJson, writeJson } from '../jsonfile.mjs';

// 测试与演出实例用 BRIDGE_CONNECTOR_DIR 把台账挪开，别碰正式服的授权记录
export const connectorDir = () => process.env.BRIDGE_CONNECTOR_DIR || path.join(ROOT, 'connector');
const file = () => path.join(connectorDir(), 'settings.json');

export const CONFIRM_MODES = Object.freeze(['bridge', 'client', 'none']);
/** 要不要在 bridge 里弹批准卡：只有 'bridge'（缺省也按它算）要；'client' 与 'none' 都不弹 */
export const bridgeConfirms = (settings) => { const m = settings?.confirm; return m !== 'client' && m !== 'none'; };
export const WINDOW_CHOICES = Object.freeze([0, 10, 30, 120]);

export const DEFAULTS = Object.freeze({
  // 关着时 /mcp 与授权页一律拒；已发出的授权保留，打开后照常能用
  enabled: true,
  // 能不能授予「完全访问」（服务器上的文件与命令、用户的电脑、浏览器、手机）；关掉后已有的完全访问授权按 bridge 操作档算
  allowFull: true,
  // 'bridge'：会改东西的工具先在 bridge 里批准才执行；'client'：只靠对方客户端自己的确认（手机发短信、打电话仍在 bridge 里确认）；
  // 'none'：完全放行——bridge 这边什么都不批，连手机发短信、打电话也直接执行（授权登录那一步照旧要在 bridge 里确认）
  confirm: 'bridge',
  // 批准卡上「一段时间内同类都允许」的时长（分钟）；0 = 不给这个选项
  windowMin: 30,
  // 设备工具默认操作哪台电脑（设备 id）；空 = 设备工具自己的规则（恰好一台在线时用它）
  defaultDevice: '',
});

let cache = null;
function load() {
  if (cache) return cache;
  const raw = readJson(file(), {});
  cache = normalize(raw);
  return cache;
}

export function normalize(raw = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : DEFAULTS.enabled,
    allowFull: typeof r.allowFull === 'boolean' ? r.allowFull : DEFAULTS.allowFull,
    confirm: CONFIRM_MODES.includes(r.confirm) ? r.confirm : DEFAULTS.confirm,
    windowMin: WINDOW_CHOICES.includes(Number(r.windowMin)) ? Number(r.windowMin) : DEFAULTS.windowMin,
    defaultDevice: typeof r.defaultDevice === 'string' ? r.defaultDevice.slice(0, 120) : DEFAULTS.defaultDevice,
  };
}

export function connectorSettings() { return { ...load() }; }

/** 改几项（未知键与非法值抛错，别静默吞掉）。返回改后的整份。 */
export function setConnectorSettings(patch = {}) {
  const cur = load();
  const next = { ...cur };
  for (const [k, v] of Object.entries(patch || {})) {
    if (!(k in DEFAULTS)) throw Object.assign(new Error('没有这一项设置：' + k), { status: 400 });
    if (v === null) { next[k] = DEFAULTS[k]; continue; }
    if (k === 'enabled' || k === 'allowFull') {
      if (typeof v !== 'boolean') throw Object.assign(new Error(k + ' 应为 true / false'), { status: 400 });
      next[k] = v;
    } else if (k === 'confirm') {
      if (!CONFIRM_MODES.includes(v)) throw Object.assign(new Error('confirm 只能是 ' + CONFIRM_MODES.join(' / ')), { status: 400 });
      next[k] = v;
    } else if (k === 'windowMin') {
      if (!WINDOW_CHOICES.includes(Number(v))) throw Object.assign(new Error('windowMin 只能是 ' + WINDOW_CHOICES.join(' / ')), { status: 400 });
      next[k] = Number(v);
    } else if (k === 'defaultDevice') {
      if (typeof v !== 'string') throw Object.assign(new Error('defaultDevice 应为设备 id'), { status: 400 });
      next[k] = v.trim().slice(0, 120);
    }
  }
  cache = next;
  writeJson(file(), next, 2);
  return { ...next };
}

export function _resetSettingsForTest() { cache = null; }
