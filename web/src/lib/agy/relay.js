// bridge 自动转进 Antigravity 会话的消息（子会话的汇报、别的会话发来的话、回执、CI 事件）：
// 在 agy 的历史里它是一条「用户消息」，但不是用户本人打的——界面上收成一行，抬头写来自哪一家、哪条会话，点开看正文，不画成用户气泡。
// 开头那两句由服务端加（modules/agy/server/mcp/relay-note.mjs），两边必须逐字一致（服务端有单测对着这里）。
// 解析转调共用的 lib/collab/envelope.js 与 lib/collabRelay.js（四个分页同一份口径），这里只留 agy 页的出口。

import { RELAY_NOTE as NOTE, RELAY_AUTH_NOTES, stripRelay } from '../collab/envelope.js';
import { relayView } from '../collabRelay.js';

export const RELAY_NOTE = NOTE;
// 紧跟其后的权限旁注（服务端 relay-note.mjs 的 RELAY_AUTH_NOTE）；旧写法 envelope.js 也认
export const RELAY_AUTH_NOTE = RELAY_AUTH_NOTES[0];

/**
 * 是不是转来的消息；是的话返回 { body, kind, peek, from, text, notes }，不是返回 null。
 *   body   去掉前缀后的原文；kind = 'message' | 'report' | 'receipt' | 'ci'；peek = 一行预览（不带标签与前缀）
 *   from   来源会话 { agent, sessionId, title, name }（信封里 agent 为 '' 的已换成 agy）；认不出为 null
 *   text   展开后显示的正文；notes = 回报 / 回执逐条
 * source：实时插话事件带来的结构化来源（有就以它为准）。
 */
export function relayedMessage(text, source = null) {
  const s = String(text || '');
  if (!stripRelay(s).relayed) return null;
  const v = relayView(s, { source, host: 'agy' });
  if (!v) return null;
  return { body: v.body, kind: v.kind === 'other' ? 'message' : v.kind, peek: v.peek, from: v.from, text: v.text, notes: v.notes };
}

/**
 * 按会话记下总线 agy.run 带的 relaySource（会话协作转来的消息开的那一轮：服务端解析好的信封来源）。
 * 挂上这一轮的直播时，attach 事件带来的用户那句可能被截断、信封开标签都不全，认不出来源；
 * 用这里记的来源，历史载入之前抬头就是对的。同一会话开了一轮不是转来的，就把旧的清掉。
 *   note(ev)              收到 agy.run 时调
 *   get(sid, turn, text)  turn = 这一轮的开跑时刻（attach 事件的 turn，对不上不给）；text 不是转来的不给
 */
export function makeRelaySourceBook() {
  const book = new Map();
  return {
    note(ev) {
      const sid = ev && ev.sessionId;
      if (!sid) return;
      if (ev.relaySource && typeof ev.relaySource === 'object') book.set(sid, { turn: Number(ev.turn) || 0, source: ev.relaySource });
      else if (ev.live) book.delete(sid);
    },
    get(sid, turn = 0, text = '') {
      const hit = sid ? book.get(sid) : null;
      if (!hit) return null;
      if (turn && hit.turn && Number(turn) !== hit.turn) return null;
      if (text && !stripRelay(text).relayed) return null;
      return hit.source;
    },
  };
}
