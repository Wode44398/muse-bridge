// 一次性搬家：blank-mode 插件的「空白」运行模式 → 内置预设「空白」，它的空白调用 → 内置插件 blank-call。
// 在插件都起来之后、开始监听之前跑一次（server.mjs），做完在预设文件里记一笔。
// 两样都没有的实例什么也不留下；成员那边还有人在用这个模式时，插件留着不停。
import { readJson } from '../../jsonfile.mjs';
import { PLUGINS_STATE_FILE } from '../../plugins/state.mjs';
import { listUsers } from '../../users.mjs';
import { chatPrefsSaved, rewriteChatPrefs, someChatPrefs } from '../chat-prefs.mjs';
import { LEGACY_BLANK } from '../claude-modes.mjs';
import { contextFor } from '../identity.mjs';
import { LIMITS, getPreset, markMigrated, migrated, presetsSaved, updatePreset } from './store.mjs';

const OLD = 'blank-mode', CALL = 'blank-call', WHAT = 'blank-mode';
const DEFAULTS = { systemPrompt: '', claudeMd: 'project', memory: 'index', extraFiles: [], tools: 'none', expandAttachments: true, callTool: true, callPrompt: '', callModel: '', callEffort: '', callParallel: 3, callDailyUsd: 0 };
const pick = (v, list, d) => (list.includes(v) ? v : d);

/** 插件设置 → 空白预设要改的几项 */
export function presetPatchOf(config) {
  const c = { ...DEFAULTS, ...(config || {}) };
  return {
    body: 'rewrite', text: String(c.systemPrompt || ''),
    md: pick(c.claudeMd, ['all', 'project', 'none'], 'project'), mem: pick(c.memory, ['index', 'all', 'none'], 'index'),
    files: (Array.isArray(c.extraFiles) ? c.extraFiles : []).map((f) => String(f || '').trim()).filter((f) => f && f.length <= LIMITS.path).slice(0, LIMITS.files),
    tools: pick(c.tools, ['write', 'read', 'none'], 'none'), attach: c.expandAttachments !== false,
  };
}

/**
 * ctx = 主机账号的身份上下文；stateFile = 插件状态文件；membersUsing() = 成员里有没有对话还在用旧的空白模式。
 * → null（不用搬 / 搬过了）| { sessions, preset, call, retired }
 */
export async function migrateBlankMode(ctx, { kernel, stateFile, membersUsing = () => false, log = () => {} }) {
  if (migrated(ctx, WHAT)) return null;
  const old = readJson(stateFile, {}).plugins?.[OLD];
  const installed = kernel.has(OLD);
  if (!old && !installed) return null;   // 从没装过：不记，免得给没用过的人留一个文件
  const config = { ...DEFAULTS, ...(old?.config || {}) };
  const patch = presetPatchOf(config);
  // 预设已经自己改过就不盖
  const preset = !getPreset(ctx, 'blank').changed;
  if (preset) updatePreset(ctx, 'blank', patch);
  const rec = { id: 'blank', tools: patch.tools, skills: false };
  const sessions = rewriteChatPrefs(ctx, (entry) => {
    if (entry?.shape !== LEGACY_BLANK) return null;
    const { shape: _shape, ...rest } = entry;
    return { ...rest, promptPreset: rec };
  });
  // 两份都确实落了盘才停旧插件、记搬过：否则重启后设置和对话都没了着落
  if (!presetsSaved(ctx) || (sessions && !chatPrefsSaved(ctx))) throw new Error('写入数据目录失败');
  const wasOn = installed && old?.enabled !== false;
  let call = false;
  if (wasOn && config.callTool !== false && kernel.has(CALL)) {
    await kernel.setConfig(CALL, { callPrompt: config.callPrompt, callModel: config.callModel, callEffort: config.callEffort, callParallel: config.callParallel, callDailyUsd: config.callDailyUsd });
    await kernel.setEnabled(CALL, true);
    call = true;
  }
  const retired = wasOn && !membersUsing();
  if (retired) await kernel.setEnabled(OLD, false);
  markMigrated(ctx, WHAT);
  log(`[claude-prompt] 空白模式已并进提示词预设：${sessions} 个对话${call ? '，空白调用改由内置插件提供' : ''}${retired ? '，旧插件已停用' : ''}`);
  return { sessions, preset, call, retired };
}

/** 启动时调（server.mjs）。搬不动只记日志：旧形态在运行时有别名，照样能聊，下次启动再试。 */
export async function migratePromptPresets(kernel) {
  try {
    await migrateBlankMode(contextFor({ kind: 'admin', user: null }), {
      kernel, stateFile: PLUGINS_STATE_FILE, log: console.log,
      membersUsing: () => listUsers().some((u) => someChatPrefs(contextFor({ kind: 'user', user: u.id }), (e) => e?.shape === LEGACY_BLANK)),
    });
  } catch (e) { console.warn('[claude-prompt] 空白模式没搬完，下次启动再试：', e?.message || e); }
}
