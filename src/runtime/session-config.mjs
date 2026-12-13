// 不发消息、改一个 Claude 会话的运行设置：模型 / 推理档 / Ultracode / 速度档（12-13）。
//
// 以前只有「下一条消息带上」一条路：界面上换芯片只记在本机、随下一条消息过去；父会话想给子会话换模型只能停掉重开
//（12-13 维护者截图：主会话「已有会话的模型和强度我改不了，只能在开会话时指定」）。现在：
//   · 记进这个会话的选择器记忆（chat-prefs.patchChatPrefs）——它下一轮（被唤醒、收到消息、用户在那里发话）按新的跑，
//     开着那个会话的设备芯片经总线 chat.prefs 当场跟上；
//   · 它正在跑一轮时，同一个 CLI 进程里当场换（agents/claude/retune.mjs：setModel + applyFlagSettings），这一轮剩下的请求就用新的；
//     换到 / 换出自定义 API 模型、自定义模型的档位、速度档是启动参数，当场换不了，下一轮生效（结果里说清）。
// 谁能调：POST /api/claude/session-config（界面 / api.call / bridge 操作 chat.configure），以及会话协作内核的 configureFor
//（父会话的 mcp__sessions__configure_session，经 Claude 协作驱动的 configure）。鉴权在调用方：路由按身份、内核只认自己开的子会话。
import { CLAUDE_MODELS, CLAUDE_EFFORTS, splitUltracode, claudeEffortOptions } from '../config/capabilities.mjs';
import { isCustomModelId, customEffortOk, customOwner } from './claude-providers.mjs';
import { chatPrefsFor, patchChatPrefs, wirePrefs } from './chat-prefs.mjs';
import { SPEED_TIERS, normSpeed } from './speed-tier.mjs';

// ---- 活着的 CLI 的换模型口：agents/claude/frames.mjs 拿到会话 id 时登记，进程退出注销（同权限模式的 bindModeControl）----
// ctl = { busy(): bool（这一轮在跑、没在挂起）, canRetune(model): bool, retune(model, effortOpts): Promise<{ ok }>, prefs(patch) }
const controls = new Map();
export function bindModelControl(key, sid, ctl) {
  if (!key || !sid || !ctl) return () => {};
  const k = key + '|' + sid;
  controls.set(k, ctl);
  return () => { if (controls.get(k) === ctl) controls.delete(k); };
}
const controlFor = (key, sid) => controls.get(key + '|' + sid) || null;
export function _resetSessionConfig() { controls.clear(); }

const RETUNE_WAIT_MS = 10_000;   // 当场换最多等多久（见 configureClaudeSession）
const modelOk = (m) => CLAUDE_MODELS.has(m) || isCustomModelId(m);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined;

/**
 * 校验并规整要改的项。opts 里没给（undefined）的不改；model / effort 给 null 或 '' = 回到默认。
 * 返回 { patch, notes } 或 { error }。档位按落到的模型认（自定义模型认它自己档位表里的）；
 * 换了模型、没给档位、原来的档位新模型又不认 → 清成默认（notes 里说一句）。
 */
export function planSessionConfig(ctx, sid, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const cur = chatPrefsFor(ctx, sid) || {};
  const patch = {};
  const notes = [];
  if (has(o, 'model')) {
    const m = o.model === null ? '' : String(o.model).trim();
    if (m && !modelOk(m)) return { error: `不认得模型「${m.slice(0, 80)}」：写完整的 claude-… id（chat.models 列出可选的），或 custom:<服务>:<型号>。` };
    patch.model = m || null;
  }
  const model = has(patch, 'model') ? patch.model : cur.model || null;
  const owner = (() => { try { return customOwner(ctx); } catch { return ''; } })();
  const effortOk = (e) => CLAUDE_EFFORTS.has(e) || (isCustomModelId(model) && customEffortOk(model, e, owner));
  if (has(o, 'effort')) {
    const e = o.effort === null ? '' : String(o.effort).trim();
    if (e && !effortOk(e)) return { error: `「${e.slice(0, 40)}」不是${isCustomModelId(model) ? '这个自定义模型档位表里' : ''}的推理强度：官方模型用 low / medium / high / xhigh / max。` };
    // 旧写法 effort:'ultracode' = xhigh + Ultracode
    const sp = splitUltracode(e || undefined, o.ultracode);
    patch.effort = sp.effort || null;
    if (e === 'ultracode') patch.ultracode = true;
  } else if (has(patch, 'model') && cur.effort && !effortOk(cur.effort)) {
    patch.effort = null;
    notes.push(`原来的推理强度「${cur.effort}」新模型不认，改回它的默认档。`);
  }
  if (has(o, 'ultracode') && !has(patch, 'ultracode')) patch.ultracode = o.ultracode === true;
  if (has(o, 'speed')) {
    const s = String(o.speed || '').trim().toLowerCase();
    if (!SPEED_TIERS.includes(s)) return { error: `speed 只能是 ${SPEED_TIERS.join(' / ')}。` };
    patch.speed = normSpeed(s);
  }
  if (!Object.keys(patch).length) return { error: '没有要改的：给 model、effort、ultracode 或 speed 至少一项。' };
  return { patch, notes };
}

/**
 * 改一个 Claude 会话的设置。返回 { ok:true, applied: 'live' | 'next', prefs, notes } / { ok:false, code, reason }。
 * applied = 'live'：它正在跑，这一轮剩下的请求已经换了；'next'：它下一轮开跑时生效（没在跑、在挂起等后台任务、或换不了当场的那几样）。
 */
export async function configureClaudeSession(ctx, sid, opts = {}) {
  if (!ctx || ctx.snap || !ctx.dataDir) return { ok: false, code: 'forbidden', reason: '这个身份不能改会话设置' };
  if (!sid) return { ok: false, code: 'bad_args', reason: '要给会话 id' };
  const p = planSessionConfig(ctx, sid, opts);
  if (p.error) return { ok: false, code: 'bad_args', reason: p.error };
  const { patch } = p;
  const notes = [...p.notes];
  const entry = patchChatPrefs(ctx, sid, patch);
  if (!entry) return { ok: false, code: 'failed', reason: '没能记下这个会话的设置' };
  let applied = 'next';
  const ctl = controlFor(ctx.key, sid);
  if (ctl) {
    try { ctl.prefs(patch); } catch {}
    if (ctl.busy()) {
      const model = has(patch, 'model') ? patch.model : undefined;
      const touchesEffort = has(patch, 'effort') || has(patch, 'ultracode') || has(patch, 'model');
      if (has(patch, 'model') && !model) notes.push('改回默认模型在下一轮生效。');
      if (model && !ctl.canRetune(model)) {
        notes.push('换到 / 换出自定义 API 模型要重开进程：这一轮照原来的跑完，下一轮按新模型。');
      } else if (model || touchesEffort) {
        const effortOpts = touchesEffort ? claudeEffortOptions(entry.effort || undefined, entry.ultracode === true) : null;
        // 控制请求走 CLI 的 stdin：会话改它自己（chat.configure 带自己的 id）时，这一刻 CLI 正等着这次工具调用的结果——
        // 照理它的输入循环照样收控制请求，万一没回也不能把这次调用挂死：10 秒没回就当没换成，下一轮按新的开
        let timer = null;
        const r = await Promise.race([
          Promise.resolve().then(() => ctl.retune(model || '', effortOpts)).catch(() => null),
          new Promise((res) => { timer = setTimeout(() => res({ ok: false, timeout: true }), RETUNE_WAIT_MS); }),
        ]).finally(() => clearTimeout(timer));
        if (r && r.ok) applied = 'live';
        else notes.push(r && r.timeout ? '当场换的控制请求 10 秒没回音，这一轮照原来的跑完，下一轮按新设置开跑。' : '没能在这一轮里当场换（控制请求没成），下一轮按新设置开跑。');
        if (isCustomModelId(entry.model) && (has(patch, 'effort') || has(patch, 'ultracode'))) notes.push('自定义模型的推理强度由代理按档位表写，下一轮才生效。');
      }
      if (has(patch, 'speed')) notes.push('速度档是启动参数，下一轮生效。');
    }
  }
  return { ok: true, applied, prefs: wirePrefs(entry), notes };
}

/** 协作驱动口径的结果（collab/drivers.mjs 的 configure 约定）：Claude 驱动与会话协作内核共用。 */
export async function claudeConfigure(ctx, sid, opts = {}) {
  const r = await configureClaudeSession(ctx, sid, opts);
  if (!r.ok) return { ok: false, code: r.code, reason: r.reason };
  const p = r.prefs || {};
  return {
    ok: true, applied: r.applied, model: p.model || null, effort: p.effort || null, ultracode: !!p.ultracode, speed: p.speed || (p.fast ? 'fast' : 'standard'),
    ...(r.notes && r.notes.length ? { note: r.notes.join('') } : {}),
  };
}
