// 同机 agent 实例（dimensio：每个成员一个 harness 进程）调 /agent/manual* 与 /agent/v1/<操作> 的凭据。
//
// 实例不拿 agent 密钥，出示的是 bridge 拉起它时经环境变量给的设备通道凭据（BRIDGE_DEVICE_SECRET，见
// modules/dimensio/server/routes/harness.mjs 的 deviceEnv）——同一把凭据，两处认法一致（src/routes/devices.mjs internalCtx）：
//   · 主机密钥（runtime/host-secret.mjs）→ 管理员身份（管理员实例）；
//   · 按人令牌 dvt1.…（runtime/agent-device-token.mjs）→ 那个成员本人。现查账号库：删号 / 停用 / 收回该 agent 的按人授权即失效；
//     令牌里的账号 id 被签名绑死，只能当它所属的那个人。
// 两种都只认本机直连（socket 是回环、不带任何代理 / 隧道转发头）：凭据万一漏出去，经公网也用不了。
//
// 操作范围：12-13 起和用户本人一样，操作表全给（维护者：「不要再有不能操作的 bridge 内容」）。以前设备组不给（实例有自己的
// Device* 工具），现在也给；媒体生成照旧按 设置 › Media Studio 对这一家的放行（那是用户自己配的开关，实例也能用 media.settings_set 改）。

import { timingSafeEqual } from 'node:crypto';
import { ensureHostSecret, isLocalDirect } from '../runtime/host-secret.mjs';
import { looksLikeAgentDeviceToken, agentDeviceTokenCtx } from '../runtime/agent-device-token.mjs';
import { contextFor } from '../runtime/identity.mjs';
import { identityOfCtx } from './internal.mjs';

/** 实例调不到的操作：12-13 起没有（以前是设备组）。留着这个口子给以后真有需要时用；媒体组与 studio 组的生成由 设置 › Media Studio 按实例放行。 */
export const instanceExcluded = () => false;

function isHostSecret(tok) {
  const want = ensureHostSecret();
  if (!want || !tok || tok.length !== want.length) return false;
  try { return timingSafeEqual(Buffer.from(tok), Buffer.from(want)); } catch { return false; }
}

// 挂在 ctx 上，registry.whyNot 据此把排除的操作判成不可用（目录、whoami 的计数、执行三处一致）
const opDeny = (op) => (instanceExcluded(op.name)
  ? `同机 agent 实例不从这里调「${op.group}」组`
  : null);

// 主机密钥调用方允许自报的同机受管实例名；未列出的值（如 'api'、'claude' 或未知串）一律归为 'host'，
// 防止持主机密钥的本地进程借请求头冒充其他身份类型绕过 Media Studio 白名单或设置修改限制。
const KNOWN_HOST_AGENTS = new Set(['dimensio', 'codex', 'agy']);

/**
 * 认请求头里的凭据是不是同机实例的。
 *   undefined = 不是这两种凭据（交回原来的 identify：agent 密钥、主令牌……）；
 *   null      = 是实例凭据但不认（非本机直连、签名不对、账号停用 / 删了、收回了授权）；
 *   对象      = { identity, ctx, key: null, instance }。
 */
export function instanceCaller(req, tok) {
  if (!tok) return undefined;
  const scoped = looksLikeAgentDeviceToken(tok);
  if (!scoped && !isHostSecret(tok)) return undefined;
  if (!isLocalDirect(req)) return null;
  let identity, instance;
  if (scoped) {
    const hit = agentDeviceTokenCtx(tok);
    identity = hit ? identityOfCtx(hit.ctx) : null;
    if (!identity) return null;
    instance = hit.agent;
  } else {
    identity = { kind: 'admin', user: null };
    // 主机密钥由同机受管实例（dimensio / codex / agy 的本地进程或 stdio MCP）共用，按请求头 X-Bridge-Agent
    // 区分具体实例（用于日志来源及 设置 › Media Studio 的按实例白名单）；只认已知同机实例名，其余归为 'host'。
    const said = String(req.headers['x-bridge-agent'] || '').trim();
    instance = KNOWN_HOST_AGENTS.has(said) ? said : 'host';
  }
  const ctx = contextFor(identity);
  ctx.opDeny = opDeny;
  ctx.agentCaller = instance;   // 'dimensio' / 'codex' / 'agy' / 'host'：媒体组按它查 设置 › Media Studio
  return { identity, ctx, key: null, instance };
}
