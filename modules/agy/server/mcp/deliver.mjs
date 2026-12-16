// 把一段话送进某个 Antigravity 会话、让它接着干：子会话的汇报 / 会话间消息（会话协作）、CI 事件（拉取请求自动修复）共用。
//   · 这个会话正在跑：ifBusy 'busy'（缺省）→ 不动，回 busy 让调用方以后再来；
//     'steer'（会话协作内核用，见 ../collab.mjs）→ 插进这一轮（做完手头这一步就读到），插不进回 busy（内核把东西留在收件箱、稍后再送）。
//     不往 agy 自己的队里排（整分支审查：那条队在这一轮出错 / 被停下时会整队退回用户输入框，转来的信封原文会出现在那里）；
//   · family（会话协作内核发起的才有）：无头开的那一轮原样带上（开轮时挂到 gen.family）；插话不碰 gen.family，
//     只把 from 并进 gen.familyTouched、family.calls 并进 gen.familyCalls（用户自己发起的轮有了 gen.family 会被当成「没人在场」）；
//   · 没在跑：无头开一轮（runAgyChat 不带请求 / 响应，同排队消息的开跑方式），工作目录、项目、附加目录按会话元数据。
// 只认这个身份自己记过的会话（会话元数据里有 cwd）；agy 只开给管理员。

import { findGenBySession } from '@bridge/core/runtime/gen.mjs';
import { agyGenKey } from '../presence.mjs';
import { getSessionMeta } from '../sessions.mjs';
import { acpFor } from '../acp/index.mjs';
import { steerAgyTurn } from '../steer.mjs';
import { buildPromptPlan } from '../agents/agy/prompt-blocks.mjs';

// 送进去的话不是用户本人打的：开头一句说清，agy 界面上那条「用户消息」也看得懂；权限声明紧随其后只在转发轮出现。
// 两句都是协议原文：前端 web/src/lib/agy/relay.js 逐字认它们（还认得旧写法），改这里要一起改。原文在 relay-note.mjs（总线 agy.run 也要用）
import { RELAY_NOTE, RELAY_AUTH_NOTE } from './relay-note.mjs';
export { RELAY_NOTE, RELAY_AUTH_NOTE };

// 这个 gen 是后台监视挂的被动轮（本体没在跑）：开新一轮时 runAgyChat 会先干净收掉它，所以按空闲处理
export function passiveGen(ctx, sid, g) {
  if (!g || !g.backgroundWake) return false;
  try { return !acpFor(ctx, sid).hasActiveTurn?.(sid); } catch { return false; }
}

export async function deliverToAgy(ctx, sessionId, text, { ifBusy = 'busy', from = [], family = null, event = null } = {}) {
  const sid = String(sessionId || '').trim();
  if (!ctx || ctx.kind !== 'admin' || !ctx.agyDir || !sid) return { ok: false, reason: 'Antigravity 会话不可用' };
  const meta = getSessionMeta(ctx.agyDir, sid);
  if (!meta || !meta.cwd) return { ok: false, gone: true, reason: '找不到这个 Antigravity 会话（可能已删除）' };
  const message = `${RELAY_NOTE}${RELAY_AUTH_NOTE}\n\n${String(text || '')}`;
  const genKey = agyGenKey(ctx.key);
  const live = findGenBySession(genKey, sid);
  const fam = family && typeof family === 'object' ? family : null;
  if (live && !live.done && !(ifBusy === 'steer' && passiveGen(ctx, sid, live))) {
    if (ifBusy === 'steer') {
      let plan = null;
      try { plan = buildPromptPlan(message, [], { caps: acpFor(ctx, sid).promptCapabilities?.() ?? null }); } catch { plan = null; }
      const done = plan ? steerAgyTurn(live, { ctx, sessionId: sid, message, blocks: plan.blocks, fallback: plan.fallback, event }) : { ok: false };
      if (!done.ok) return { ok: false, busy: true, reason: '那个会话正在跑，这会儿插不进去' };
      try {
        for (const f of (Array.isArray(from) ? from : [])) if (f) (live.familyTouched ||= new Set()).add(f);
        for (const c of (Array.isArray(fam?.calls) ? fam.calls : [])) if (c) (live.familyCalls ||= new Set()).add(c);
      } catch {}
      return { ok: true, how: 'inserted' };
    }
    return { ok: false, busy: true, reason: '那个会话正在跑' };
  }
  // 动态取：agents/agy.mjs 经 config → hub → 各组工具间接引到这里，静态 import 会成环
  const { runAgyChat } = await import('../agents/agy.mjs');
  runAgyChat(null, null, {
    message,
    sessionId: sid,
    cwd: meta.cwd,
    projectId: meta.projectId || null,
    additionalDirectories: Array.isArray(meta.additionalDirectories) ? meta.additionalDirectories : [],
    ...(fam ? { family: fam } : {}),
    ctx,
  }).catch((err) => console.error('[agy] 转来的消息开跑失败：', err?.message || err));
  // runAgyChat 在第一个 await 之前就登记好了这一轮
  const g = findGenBySession(genKey, sid);
  return g && !g.done && g !== live ? { ok: true, how: 'woke' } : { ok: false, reason: '启动失败' };
}
