// 子智能体的状态、「正在做什么」与先后关系（纯函数，有单测）。名字见 thread/words.js 的 agentName。

import { t } from '../../i18n.js';
import { newTurn, applyTool, toolFromItem } from '../turns.js';
import { activeStep } from '../thread/activity.js';
import { agentName } from '../thread/words.js';

/** 名字后面那段淡字：昵称 · 角色（和名字重复的不写）。 */
export function agentAlias(a) {
  const name = agentName(a);
  return [a?.nick, a?.role].filter((x) => x && x !== name).join(' · ');
}

/** 还在进行（含等批准）。 */
export const agentActive = (a) => a?.status === 'running' || a?.status === 'waiting';

const STATES = { running: 'run', waiting: 'wait', error: 'err', stopped: 'stop', done: 'ok' };
/** 界面上的状态：run | wait | err | stop | ok；名册里没有它（还没读到、记录已不在）→ ''，不猜。 */
export const agentState = (a) => STATES[a?.status] || '';

export function stateText(state) {
  switch (state) {
    case 'run': return t('运行中');
    case 'wait': return t('待批准');
    case 'err': return t('失败');
    case 'stop': return t('已中断');
    case 'ok': return t('已完成');
    default: return '';
  }
}

/** 正在做的那一步（名册给的进行中条目）→ [动词, 对象]；没有具体步骤就是在思考。 */
export function stepText(step) {
  const tool = toolFromItem(step ? { status: 'inProgress', ...step } : null);
  const row = tool ? applyTool(newTurn(), tool) : null;
  if (row) return activeStep(row);
  return [step?.type === 'agentMessage' ? t('正在回答') : t('正在思考'), ''];
}

/** 这几轮里子智能体活动的条数：变了就该重读名册。 */
export const agentPulse = (turns = []) => turns.reduce((n, turn) => (turn.rows || []).reduce((m, r) => m + (r.kind === 'agent' ? r.ids?.length || 1 : 0), n), 0);

/** 这一轮派出或继续用到的子智能体，按先后去重：[{ id, path }]。base = 这份记录是谁的：给同级、上级发消息不算。 */
export function agentsOfTurn(turn, base = '/root') {
  const seen = new Map();
  for (const r of turn?.rows || []) {
    if (r.kind !== 'agent' || !r.act) continue;
    r.threads.forEach((id, i) => {
      const path = r.paths[i] || '';
      if (id && !seen.has(id) && (!path || path.startsWith(base + '/'))) seen.set(id, { id, path });
    });
  }
  return [...seen.values()];
}

/** 名册按「谁派的谁」排成一列：子智能体紧跟在派它的那个后面。 */
export function agentTree(list = []) {
  const ids = new Set(list.map((a) => a.id));
  const kids = new Map();
  for (const a of list) {
    const key = ids.has(a.parentId) ? a.parentId : '';
    if (!kids.has(key)) kids.set(key, []);
    kids.get(key).push(a);
  }
  const out = [];
  const walk = (key, depth) => { for (const a of kids.get(key) || []) { out.push({ ...a, depth }); walk(a.id, depth + 1); } };
  walk('', 0);
  return out;
}
