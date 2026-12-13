// 转来消息那一行的文字（Antigravity / Codex 两页共用；数据形状见 lib/collabRelay.js 的 relayView）。
// 措辞照《全agent协作-前端落地方案》第 6 节的术语表：抬头「来自 {agent} ·「{title}」」，回执「对方已处理」，回报「已回报」。
import { t } from './i18n.js';
import { agentName } from './collab/agents.js';
import { stripRelay, plainOfRelay, dropBootNote } from './collab/envelope.js';

/** 抬头：来自哪一家、哪条会话。认不出是哪一家时回 fallback（各页原有的那句）。 */
export function relayHeadText(view, fallback = '') {
  if (!view) return fallback;
  if (view.kind === 'ci') return t('bridge 转来：拉取请求的检查结果');
  const f = view.from;
  if (!f || !f.agent) return fallback;
  const agent = agentName(f.agent);
  return f.title ? t('来自 {agent} ·「{title}」', { agent, title: f.title }) : t('来自 {agent}', { agent });
}

/**
 * 抬头拆成两段，窄屏上分开收缩：lead =「来自 {agent}」（不收缩），title =「·「{title}」」（可截断）。
 * 认不出是哪一家：lead 是 fallback（或 CI 那句）、title 为 ''。full = 整句（读屏、悬停用）。
 */
export function relayHeadParts(view, fallback = '') {
  const full = relayHeadText(view, fallback);
  const f = view && view.kind !== 'ci' ? view.from : null;
  if (!f || !f.agent) return { lead: full, title: '', full };
  const agent = agentName(f.agent);
  return { lead: t('来自 {agent}', { agent }), title: f.title ? t('·「{title}」', { title: f.title }) : '', full };
}

/** 抬头后面那个淡字：回报 / 回执；消息没有。 */
export function relayTagText(view) {
  if (!view) return '';
  if (view.kind === 'receipt') return t('对方已处理');
  if (view.kind === 'report') return t('已回报');
  return '';
}

/** 一条回报（回报块里不止一条时逐条列出）的小标题。 */
export function relayNoteHead(note) {
  if (!note) return '';
  const agent = note.agent ? agentName(note.agent) : '';
  if (agent && note.title) return t('来自 {agent} ·「{title}」', { agent, title: note.title });
  if (agent) return t('来自 {agent}', { agent });
  return note.title || '';
}

/** 会话行首「谁开的」标记的读屏 / 悬停文字。title = 开它的那个会话的标题（拿得到才给）。 */
export function originText(origin, title = '') {
  if (!origin || !origin.agent) return '';
  const agent = agentName(origin.agent);
  return title ? t('来自 {agent} ·「{title}」', { agent, title }) : t('来自 {agent}', { agent });
}

/**
 * 列表里的标题：会话是转来的消息开的、标题取的又是那条消息的开头（转发前缀 + 信封）时，换成信封里的正文；
 * 取不到正文用中性的占位。别的标题原样返回。
 */
export function relayTitle(title, max = 60) {
  const s = dropBootNote(String(title || ''));   // 「＋新目标」开的规划者会话：标题只留目标
  if (!stripRelay(s).relayed) return s;
  // 截在标签半中间的（「<session-mess」）不算正文
  return plainOfRelay(s, max).replace(/<[^>]*$/, '').trim() || t('来自其他会话的消息');
}
