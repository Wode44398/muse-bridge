// 把模型的话推到它这一轮动过的手机上（手机外壳的话卡）。三家 agent 共用：各自在「往前端发事件」的出口调一次 phoneSayTap，
// 事件形状 bridge 内统一（text 增量 / commentary / agent_msg / tool / done / error / interrupted），这里认事件、攒正文、决定推什么。
//
// 规则：
//   · 只推给这一轮这个会话拿过租约的设备（phone-control.mjs 的 touchedDevices）；还没动过手机时说的话不推。
//   · 正文增量先攒着，等下一个工具调用（或下一段话）开始时作为一段中间的话推出（final:false）——攒到轮末还在的就是最后的答复（final:true, state:'done'）。
//   · 子 agent（Claude 的 phone-operator）的整段文字直接推中间的话。
//   · 出错结束推一句原因（state:'err'）；被停或结束时没有可说的推 shell release，让外壳收起。
//   · 单向：走 pushPhoneEvent（不占租约、不进护栏、不记审计、失败吞掉），轮末 releaseLease 放租约、清「动过哪台」。

import { touchedDevices, pushPhoneEvent, releaseLease } from './phone-control.mjs';

const SAY_MAX = 400;
// 攒的原文上限：只用来出 400 字的一段，留足 Markdown 标记被去掉后的余量就够
const RAW_MAX = 4000;

/** 去掉 Markdown 标记、压成一段、超过 400 字截断加「…」。 */
export function cleanSayText(s) {
  let t = String(s == null ? '' : s);
  t = t.replace(/```[^\n]*\n?/g, ' ')                        // 代码块围栏（正文保留）
    .replace(/<\/?[a-zA-Z][^>]*>/g, ' ')                     // HTML 标签
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')                // 图片 → 替代文字
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')                 // 链接 → 文字
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')                      // 标题
    .replace(/^\s{0,3}>\s?/gm, '')                           // 引用
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm, '') // 列表符号与勾选框
    .replace(/^\s*(?:[-*_]\s*){3,}$/gm, ' ')                 // 分隔线
    .replace(/^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-*:?\s*$/gm, ' ') // 表格分隔行
    .replace(/\|/g, ' ')
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')         // 粗体
    .replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?!\w)/g, '$1$2') // 斜体（* 包着的）
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '$1')                // 删除线
    .replace(/`([^`\n]*)`/g, '$1')                           // 行内代码
    .replace(/\s+/g, ' ')
    .trim();
  const chars = [...t];
  return chars.length > SAY_MAX ? chars.slice(0, SAY_MAX).join('') + '…' : t;
}

// genKey \0 owner -> { kind: 'text'|'commentary', item, text }：这一轮还没推出去的那段话
const pending = new Map();
const keyOf = (genKey, owner) => genKey + '\u0000' + owner;

function pushAll(devs, owner, op, args) {
  for (const t of devs) {
    pushPhoneEvent({ deviceId: t.deviceId, genKey: t.genKey, op, args, owner, agent: t.agent, label: t.label }).catch(() => {});
  }
}
function devicesOf(genKey, owner) {
  return touchedDevices(genKey, owner).map((t) => ({ ...t, genKey }));
}
function say(genKey, owner, text, final, state) {
  const devs = devicesOf(genKey, owner);
  if (!devs.length) return false;
  const t = cleanSayText(text);
  if (!t) return false;
  pushAll(devs, owner, 'say', { text: t, final: !!final, ...(state ? { state } : {}) });
  return true;
}
// 攒着的那段作为中间的话推出去（还没动过手机就丢掉）
function flush(genKey, owner) {
  const k = keyOf(genKey, owner);
  const p = pending.get(k);
  if (!p) return;
  pending.delete(k);
  say(genKey, owner, p.text, false);
}
function append(genKey, owner, kind, item, chunk) {
  if (typeof chunk !== 'string' || !chunk) return;
  const k = keyOf(genKey, owner);
  let p = pending.get(k);
  if (p && (p.kind !== kind || p.item !== item)) { flush(genKey, owner); p = null; }
  // 还没动过手机：这段话不会推（它之后要先有工具调用才可能动手机，届时就被丢了），不必攒
  if (!p && !touchedDevices(genKey, owner).length) return;
  if (!p) { p = { kind, item, text: '' }; pending.set(k, p); }
  if (p.text.length < RAW_MAX) p.text += chunk;
}
function finish(genKey, owner, how, reason) {
  const k = keyOf(genKey, owner);
  const p = pending.get(k);
  pending.delete(k);
  const devs = devicesOf(genKey, owner);
  if (devs.length) {
    if (how === 'done' && p && cleanSayText(p.text)) {
      say(genKey, owner, p.text, true, 'done');
    } else {
      if (p) say(genKey, owner, p.text, false);
      if (how === 'err') say(genKey, owner, reason || '这一轮出错结束', true, 'err');
      else pushAll(devs, owner, 'shell', { event: 'release' });
    }
  }
  releaseLease(owner, genKey);
}

/**
 * 每个发给前端的事件过一遍（三家各在自己的 send 出口调）。owner = 手机操控工具用的那个会话 id；没有就什么都不做。
 * 不抛错、不阻塞（推送是后台的）。
 */
export function phoneSayTap(genKey, owner, ev) {
  try {
    if (!owner || !ev || typeof ev !== 'object') return;
    owner = String(owner);
    switch (ev.type) {
      case 'text': append(genKey, owner, 'text', '', ev.text); break;
      case 'commentary': append(genKey, owner, 'commentary', String(ev.itemId || ''), ev.text); break;
      case 'agent_msg':
        if (ev.kind === 'text' && typeof ev.text === 'string') { flush(genKey, owner); say(genKey, owner, ev.text, false); }
        break;
      case 'tool': case 'tool-update': case 'tool_use': flush(genKey, owner); break;
      case 'done': finish(genKey, owner, ev.isError ? 'err' : 'done', ev.isError ? String(ev.message || ev.result || '') : ''); break;
      case 'error': finish(genKey, owner, 'err', String(ev.message || ev.title || '')); break;
      case 'interrupted': finish(genKey, owner, 'stop'); break;
      default: break;
    }
  } catch {}
}

/** 轮次收尾的兜底（没经过 done / error / interrupted 事件就结束的轮，如用户停止时事件被压下）：外壳收起、放租约。 */
export function phoneTurnEnd(genKey, owner) {
  try {
    if (!owner) return;
    finish(genKey, String(owner), 'stop');
  } catch {}
}

export function __resetSayForTest() { pending.clear(); }
