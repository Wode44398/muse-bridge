// ctx.chat.run 的执行器：每家 agent 一个，形状相同——
//   { id, label, grant（要哪种授权）, sandbox（能不能用插件沙箱身份）, check?(opts) 参数不合适就抛,
//     refusal(uctx) → { title, message } | null, run(uctx, opts) → 同 runtime/headless-turn.mjs 的返回,
//     opened(uctx, sessionId, plugin) 这个身份名下、由这个插件开的会话吗, archive(uctx, sessionId, on) → boolean }
// Claude 在核心里；Antigravity 由扩展提供（modules/registry.mjs 的 pluginTurn 钩子），扩展没装时明说。
import { runHeadlessTurn } from '../runtime/headless-turn.mjs';
import { forgetArchived, getArchiveState, localArchiveFlag, setArchived } from '../runtime/session-archive.mjs';
import { busPublish } from '../runtime/bus.mjs';
import { claudeSessionOf } from '../runtime/claude-background.mjs';
import { isBackgroundSession, markBackgroundSession, pluginSessions } from '../runtime/gen.mjs';
import { modulePluginTurn } from '../modules/registry.mjs';

// 单测换掉执行器（不真起 Claude / Antigravity）
let runClaude = runHeadlessTurn;
export function _setTestRunner(fn) { runClaude = fn || runHeadlessTurn; }
const testTurns = new Map();
export function _setTestEngine(agent, turn) { if (turn) testTurns.set(agent, turn); else testTurns.delete(agent); }

function archiveClaude(uctx, sid, on) {
  const { changed, archive } = setArchived(uctx, [sid], on, { reason: 'plugin' });
  if (changed) busPublish(uctx.key, { type: 'archive', archive });
  return !!localArchiveFlag(uctx, sid) === on;
}

// 插件归档过的会话又续上了：放回列表。用户自己收起来的不动（机器人来一条消息就跳回列表，他就没有办法让它不出现）；
// 不活跃自动归档的由 session-archive-auto.mjs 按新活动处理。只清记录、不记「取消过」，之后还能再归档
function releaseOwnArchive(uctx, sid) {
  if (getArchiveState(uctx).archived[sid]?.reason !== 'plugin') return;
  const archive = forgetArchived(uctx, sid);
  if (archive) busPublish(uctx.key, { type: 'archive', archive });
}

const claude = {
  id: 'claude', label: 'Claude', grant: 'chat', sandbox: true,
  refusal: () => null,
  run: (uctx, { background, ...o }) => {
    let marked = '';
    return runClaude(uctx, {
      ...o,
      onInit: (sid) => {
        // 每个新会话只记一次：同一个会话 CLI 可能再报 init，那时用户也许已经取消后台。撞额度换号重跑会换一个新会话，标记跟过去
        if (background && !o.resume && !uctx.snap && sid !== marked && (!marked || isBackgroundSession(marked))) { markBackgroundSession(sid); marked = sid; }
        if (o.resume && !uctx.snap) { try { releaseOwnArchive(uctx, sid); } catch {} }
        o.onInit(sid);
      },
    });
  },
  // 应用页面开的会话归使用者（有 owner），不归插件
  opened: (uctx, sid, plugin) => { const s = pluginSessions.get(sid); return s?.plugin === plugin && !s.owner && claudeSessionOf(uctx, sid); },
  archive: archiveClaude,
};

const agyTurn = () => {
  const t = testTurns.get('agy') || modulePluginTurn('agy');
  if (!t) throw new Error('此服务器未安装 Antigravity（扩展中心里可以装）');
  return t;
};
const agy = {
  id: 'agy', label: 'Antigravity', grant: 'chat.agy', sandbox: false,
  check(o) {
    agyTurn();
    const bad = [o.tools?.length && 'tools', o.clean && 'clean', o.fast && 'fast'].filter(Boolean);
    if (bad.length) throw new Error(`agent:'agy' 不支持 ${bad.join('、')}`);
  },
  refusal: (uctx) => agyTurn().refusal?.(uctx) || null,
  run: (uctx, o) => agyTurn().run(uctx, { ...o, plugin: o.turn.plugin }),
  opened: (uctx, sid, plugin) => agyTurn().opened(uctx, sid, plugin),
  archive: (uctx, sid, on) => agyTurn().archive(uctx, sid, on),
};

const engines = { claude, agy };
export function engineOf(agent) {
  const id = agent ?? 'claude';
  if (typeof id !== 'string' || !Object.hasOwn(engines, id)) throw new Error(`agent「${typeof id === 'string' ? id : typeof id}」不支持，可以写 claude 或 agy（Antigravity）`);
  return engines[id];
}
