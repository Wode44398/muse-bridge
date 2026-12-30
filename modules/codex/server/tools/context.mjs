// 逐轮上下文（turn/start 的 additionalContext）：随这一轮变的几句话——发起端、电脑连接、手机能不能用、用户此刻在看什么。
// 建会话时冻结的 developerInstructions 里只写长期成立的用法（prompt.mjs）；这些每轮都可能不同，放这里不改冻结的那份。
// 形状：{ <来源 id>: { kind:'application', value } }，来源 id 固定，Codex 按 id 分片（同 id 的新一轮替换旧的）。

import { originLabel } from '@bridge/core/runtime/client-origins.mjs';
import { collabTurnNote } from '@bridge/core/collab/instructions.mjs';
import { codexMemoryTurnNote } from '../collab-memory.mjs';
import { ownDevices } from '@bridge/core/runtime/devices.mjs';
import { isControlOnline } from '@bridge/core/runtime/phone-control.mjs';
import { getUiState } from '@bridge/core/runtime/ui-state.mjs';
import { codexDeviceLink } from './groups/basic.mjs';

const MAX = 600;
const clip = (s) => (s.length > MAX ? s.slice(0, MAX) + '…' : s);

function originText(gen) {
  const o = gen?.turnOrigin;
  if (!o) return '';
  return `这条消息发自：${originLabel(o)}。`;
}

function deviceText(ctx, gen) {
  const mine = ownDevices(ctx);
  if (!mine.length) return '';
  const link = codexDeviceLink(ctx, gen);
  if (link === 'none') return '这个会话设成了不连接电脑（bridge_device.* 要显式传 device 才操作某台）。';
  const d = link ? mine.find((x) => x.id === link) : null;
  if (d) return `这个会话连着电脑「${d.name || d.id}」[${d.id}]，${d.online ? '在线' : '眼下离线'}。`;
  const online = mine.filter((x) => x.online);
  return online.length === 1
    ? `这个会话没指定电脑：眼下只有「${online[0].name || online[0].id}」在线，bridge_device.* 默认操作它。`
    : `这个会话没指定电脑：登记了 ${mine.length} 台、${online.length} 台在线，操作前先 bridge_device.devices 看清楚再传 device。`;
}

function phoneText(ctx, gen, groups) {
  const out = [];
  if (groups.has('phone') && !gen?.promptOff?.has('phoneFs')) {
    out.push(gen?.turnOrigin?.kind === 'phone'
      ? '这一轮从手机 App 发起：bridge_phone.* 能用。'
      : '这一轮不是从手机 App 发起的：bridge_phone.*（手机文件）用不了，用户要时请他在手机 App 里发。');
  }
  if (groups.has('phoneControl') && !gen?.promptOff?.has('phoneControl')) out.push(isControlOnline(ctx.key) ? '手机操控服务在线。' : '手机操控服务眼下不在线（手机 App 设置里开了「手机操控」才连得上）。');
  return out.join('');
}

function workspaceText(ctx) {
  const r = getUiState(ctx.key).find((x) => x.fresh);
  const s = r?.state;
  if (!s) return '';
  const bits = [];
  if (s.page) bits.push(`所在页面 ${s.page}`);
  const p = s.preview;
  if (p && p.open && (p.name || p.rel)) bits.push(`正在预览 ${p.name || p.rel}${p.detail?.dirty ? '（有未保存草稿）' : ''}`);
  if (s.dock && s.dock.open && s.dock.view) bits.push(`工作区开着「${s.dock.view}」`);
  return bits.length ? `用户界面此刻：${bits.join('，')}（详情用 bridge_workspace.workspace view）。` : '';
}

/**
 * @param {object} ctx 身份
 * @param {any} gen 这一轮（promptOff：所用系统提示词预设关掉的分段，对应的那片一起不给）
 * @param {Set<string>} groups 这个身份眼下能用的组（hub 的 key）
 * @returns {object|null}
 */
export function buildTurnContext(ctx, gen, groups) {
  const out = {};
  const put = (id, text) => { if (text) out[id] = { kind: 'application', value: clip(text) }; };
  const on = (section) => !gen?.promptOff?.has(section);
  if (on('identity')) { try { put('bridge.origin', originText(gen)); } catch {} }
  if (groups.has('device') && on('device')) { try { put('bridge.device', deviceText(ctx, gen)); } catch {} }
  try { put('bridge.phone', phoneText(ctx, gen, groups)); } catch {}
  if (groups.has('workspace') && on('workspace')) { try { put('bridge.workspace', workspaceText(ctx)); } catch {} }
  // 协作空间（≤600 字，不在协作空间为空）：能派给谁、结果怎么回来、这一轮是谁派来的。老线程也生效，开关切换下一轮就跟上
  if (groups.has('sessions') && on('collab')) { try { put('bridge.collab', collabTurnNote(ctx, { agent: 'codex', cwd: gen?.cwd || '', gen })); } catch {} }
  // 共用记忆（协作空间里、记忆目录已钉住才有；不要求会话协作组）：目录一句 + 自上一轮以来别家改了哪几篇。老线程的开场说明里没有记忆段，靠它
  if (on('memory')) { try { put('bridge.memory', codexMemoryTurnNote(ctx, gen)); } catch {} }
  return Object.keys(out).length ? out : null;
}
