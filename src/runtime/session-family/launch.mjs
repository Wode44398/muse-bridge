// 会话协作内核·在服务端开一轮（从 runtime/session-family.mjs 拆出，纯搬动）：
// 拼重放请求体（bodyFor / applySpawnEffort）、重放 /api/chat 并等它真开跑（startTurn / launchTurn）。
import { findGenBySession } from '../gen.mjs';
import { replayChat } from '../claude-queue.mjs';
import { chatPrefsFor } from '../chat-prefs.mjs';
import { START_WAIT_MS, MAX_MSG, replayFor, started, launching } from './state.mjs';
import { globalCaps } from '../../collab/spaces.mjs';
import { bump, liveFamilyTurns } from './wake.mjs';

// 请求体：用目标会话自己记住的模型 / effort / fast（别把发消息那方的选择带过去）。
// 开子会话（含项目讨论串）时这是底子：开的那一刻单独定的模型 / 档位再压上去（spawnChildNow）。讨论串的模型、档位 12-04 起
// 不再有定死的设置——协调者按活的难易逐条给（调用策略开着写 auto:<档>，见 session-tools.spawnInner），不给就跟项目对话
export function bodyFor(ctx, sid, base) {
  const p = chatPrefsFor(ctx, sid) || {};
  const b = (base && base.body) || {};
  const model = p.model;
  const effort = p.effort;
  return {
    agent: 'claude',
    client: b.client === 'apk' ? 'apk' : 'web',
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(p.ultracode ? { ultracode: true } : {}),
    ...(p.fast ? { fast: true } : {}),
    ...(p.speed === 'fast' || p.speed === 'ultrafast' ? { speed: p.speed } : {}),   // 速度档（12-12）：Ultrafast 光靠 fast 带不过去
    ...(b.suggest === true ? { suggest: true } : {}),
    ...(typeof b.compactFrac === 'number' ? { compactFrac: b.compactFrac } : {}),
    autoRetry: true,
  };
}

export const _bodyFor = bodyFor;   // 测试用

// 开子会话（含分叉、开到别的项目、别家开 Claude）用的底子：父会话的模型 / 档位 / 快速模式照抄，Ultracode 不带——
// 它只对当前会话生效、新会话从关着起步（手册「思考强度与 Ultracode」、chat-prefs 的 lastOf 同一口径）。
// 带过去的话子会话第一轮就记进它自己的偏好，之后每次被唤醒都还开着（12-09：父会话开着 Ultracode，
// start_session 开出的 4 个 Claude 组员全带上，其中一个一口气开了 11 个 Fable 的审查工作流）。
export function spawnBodyFor(ctx, parentSid, base) {
  const { ultracode: _drop, ...rest } = bodyFor(ctx, parentSid, base);
  return rest;
}

// 开子会话时单独定的推理强度落进请求体：有值就用；null = 明确清档（auto:<档> 落到的模型没定档位 → 按那个模型自己的默认，
// 不沿用从父会话抄来的）。项目讨论串同样处理（12-04 起没有定死的讨论串档位了）
export function applySpawnEffort(body, effort) {
  if (!body) return;
  if (effort) body.effort = effort;
  else if (effort === null) delete body.effort;
}

// 在服务端发起一轮（重放 /api/chat），等它真的开跑。返回 { ok, reason }。
// maxLive：同时在跑的上限（不给 = 账号的全局上限；协作空间里按空间配的；不限 = Infinity）；identity：调用方认好的身份（没记到真人请求时用它现拼重放头）
// whole：message 是内核自己拼出来的整段（信封 / 收件箱整包）——按实际长度放行，不能被 maxLen 拦腰截掉闭合标签与提示（审查 K3）。
// 会话间消息的正文已按 MAX_MSG 封顶，但派子会话的任务说明 / 背景没有上限（Claude 的 start_session 那边也不限），首条多长就送多长。
export async function startTurn(ctx, sid, { message, body, family, isNew = false, maxLen = MAX_MSG, maxLive = globalCaps(ctx).maxLive, identity = null, whole = false }) {
  const rp = replayFor(ctx, identity);
  if (!rp) return { ok: false, code: 'identity', reason: '找不到可用的登录身份（服务刚重启、还没有人发过消息）' };
  if (liveFamilyTurns(ctx.key, ctx) >= maxLive) return { ok: false, code: 'live', reason: `同时在跑的会话间任务已到上限（${maxLive} 个），等其中一个停下再试` };
  bump(launching, ctx.key, 1);   // 占位：检查与真正开跑之间隔着几个 await
  try { return await launchTurn(ctx, sid, rp, { message, body, family, isNew, maxLen: whole ? Infinity : maxLen }); }
  finally { bump(launching, ctx.key, -1); }
}
async function launchTurn(ctx, sid, rp, { message, body, family, isNew, maxLen = MAX_MSG }) {
  const b = { ...(body || bodyFor(ctx, sid, rp)), message: maxLen === Infinity ? String(message) : String(message).slice(0, maxLen), attachments: [] };
  if (!isNew) b.sessionId = sid;
  let r;
  try { r = await replayChat({ headers: rp.headers, url: rp.url, body: b, family }); } catch (e) { return { ok: false, reason: String(e && e.message || e) }; }
  if (!r || !r.status || r.status >= 400) {
    let reason = `状态 ${r && r.status || '未知'}`;
    try { const j = JSON.parse(r.detail || '{}'); if (j.error) reason = j.error; } catch {}
    return { ok: false, reason, status: r && r.status };
  }
  const t0 = Date.now();
  while (Date.now() - t0 < START_WAIT_MS) {
    const g = findGenBySession(ctx.key, sid);
    if (g && !g.done) {
      if (!started.has(ctx.key)) started.set(ctx.key, new Set());
      started.get(ctx.key).add(sid);
      return { ok: true };
    }
    if (r.res && r.res.writableEnded) {
      const txt = (r.res.chunks || []).join('');
      const m = txt.match(/"message":"([^"]{1,300})"/) || txt.match(/"title":"([^"]{1,120})"/);
      if (/"type":"error"/.test(txt)) return { ok: false, reason: m ? m[1] : '没能开跑' };
      if (findGenBySession(ctx.key, sid)) return { ok: true };   // 秒完（极短的一轮）
      return { ok: false, reason: '没能开跑' };
    }
    await new Promise((res) => setTimeout(res, 120));
  }
  return { ok: false, reason: '等了 20 秒还没开跑' };
}
