// Claude 此刻在做什么 → 桌宠该演哪个状态（scenes.js 的 SCENES）。纯函数，不碰 DOM 和响应式状态。
// 单测：node --test web/src/lib/clawdPet/detect.test.js
import { toolActivity, toolCategory } from '../workingMark.js';

const ended = (tl) => tl.status === 'done' || tl.status === 'error' || tl.status === 'stopped';

// 这一轮此刻还在跑的那个工具（取最后一个没收尾的，和运行标记同一个规矩）
export function runningTool(m) {
  const segs = (m && m.segments) || [];
  for (let i = segs.length - 1; i >= 0; i--) {
    const s = segs[i];
    if (s.kind !== 'tools') continue;
    for (let j = s.tools.length - 1; j >= 0; j--) if (!ended(s.tools[j])) return s.tools[j];
  }
  return null;
}

const CAT_SCENE = {
  task: 'agents',
  web: 'web', web_fetch: 'web',
  glob: 'search', grep: 'search', tool_search: 'search', past_chats: 'search', project_knowledge: 'search', drive_search: 'search',
  read: 'read', view: 'read', skill: 'read', share: 'read',
  bash: 'code', code: 'code', kill_bash: 'code', tmux: 'code',
  plan: 'plan', exit_plan_mode: 'plan',
};
const ACT_SCENE = { search: 'web', read: 'read', code: 'code', write: 'write', compose: 'compose' };

// 一个正在跑的工具 → 状态名
export function toolScene(tl) {
  const name = String((tl && tl.name) || ''), low = name.toLowerCase();
  if (tl && tl.compact) return 'compact';
  // 生成媒体：出图、出视频、画图表是「画」，语音和音乐是「听」
  if (/generate_(image|video)|show_widget/.test(low)) return 'draw';
  if (/generate_(speech|music)/.test(low)) return 'listen';
  // 派活：子 agent、工作流、交给别的会话
  if (/^(workflow|sendmessage)$/.test(low) || /^mcp__sessions__(start_session|send_message)$/.test(low)) return 'agents';
  if (/browser/.test(low)) return 'web';
  if (/^mcp__terminal__/.test(low)) return 'code';
  if (/^enterplanmode$/.test(low)) return 'plan';
  if (low.startsWith('mcp__')) return 'mcp';                      // 其余连接器不管它读还是写：掏出手机联系
  const cat = toolCategory(name);
  // 写文件：写的是文档（.md / .txt …）时在本子上写，否则搬出台式机改代码
  if (cat === 'write' || cat === 'edit' || cat === 'notebook_edit' || cat === 'delete_file') return toolActivity(name, tl.input, true) === 'compose' ? 'compose' : 'write';
  if (CAT_SCENE[cat]) return CAT_SCENE[cat];
  return ACT_SCENE[toolActivity(name, tl.input, true)] || 'think';
}

// 这一轮是不是停下来等人：'paused' 安全栅门暂停 / 'ask' 提了问题 / 'plan' 计划等批准 / 'perm' 工具等批准 / 'offer' 等你选在哪做；不是就回空串
export function waitingOn(m, approvals = 0) {
  if (m.paused) return 'paused';
  const segs = m.segments || [];
  if (segs.some((s) => s.kind === 'ask' && !s.answered)) return 'ask';
  if (segs.some((s) => s.kind === 'plan' && !s.answered)) return 'plan';
  if (approvals > 0) return 'perm';
  if (m.offerQid) return 'offer';
  if (m.phase === 'waiting' && !m.bgHold) return 'ask';
  return '';
}

/**
 * m = 对话里最后一条消息（可能不是助手消息、可能没有）；ctx = { now, approvals, uploading }：
 *   approvals 这个会话停靠着几张工具审批卡，uploading 输入框里有附件正在传。
 * 回 { scene, why?, until? }：scene 是状态名（'idle' = 没在干活）；blocked 带 why（见 waitingOn）；limit 带 until（额度恢复的时刻）。
 */
export function sceneOf(m, ctx = {}) {
  const now = ctx.now ?? Date.now();
  const mine = !!m && m.role === 'assistant';
  if (mine && m.status === 'streaming') {
    const why = waitingOn(m, ctx.approvals || 0);
    if (why) return { scene: 'blocked', why };
    if (m.compacting) return { scene: 'compact' };
    if (m.bgHold) return { scene: 'bg' };
    if (m.phase === 'tool') { const tl = runningTool(m); return { scene: tl ? toolScene(tl) : 'think' }; }
    if (m.phase === 'writing') return { scene: 'compose' };
    return { scene: m.idle ? 'bg' : 'think' };                    // 很久没动静：端杯咖啡等
  }
  if (mine && m.status === 'error' && m.limit && Number(m.limit.resetsAt) > now) return { scene: 'limit', until: Number(m.limit.resetsAt) };
  return { scene: ctx.uploading ? 'upload' : 'idle' };
}

// 这一轮里出错的工具有几个（被叫停带下来的不算）
export function toolErrors(m) {
  let n = 0;
  for (const s of (m && m.segments) || []) if (s.kind === 'tools') for (const tl of s.tools) if (tl.status === 'error' && !tl.interrupted) n++;
  return n;
}

const toolCount = (m) => { let n = 0; for (const s of (m && m.segments) || []) if (s.kind === 'tools') n += s.tools.length; return n; };

/**
 * 一轮刚结束，他怎么反应：'doneBig' 干了件大活（工具多或者跑得久）/ 'doneSmall' 顺手的小事 / 'failed' 出错 /
 * 'interrupted' 被你叫停 / ''（撞限额不演，交给打盹）。stopped = 是用户亲手按的停。
 */
export function endReaction(m, stopped = false) {
  if (!m || m.role !== 'assistant') return '';
  if (m.status === 'error') return m.limit ? '' : 'failed';
  if (stopped) return 'interrupted';
  if (m.status !== 'done') return '';
  return toolCount(m) >= 6 || (m.elapsed || 0) >= 90000 ? 'doneBig' : 'doneSmall';
}
