// Claude 会话的「管会话」钩子：协作驱动的 settings / configure / actions / pending（约定见 collab/drivers.mjs，内核 runtime/session-family/manage.mjs）。
// 能走界面同一条路由的都走路由（internalRequest，以这个身份）：鉴权、快照拦截、总线通知、边角规则只在路由里写一份。
import { openSync, readSync, closeSync, statSync } from 'node:fs';
import { CAPABILITIES } from '../config/capabilities.mjs';
import { chatPrefsFor, setChatPrefsOutputStyle } from '../runtime/chat-prefs.mjs';
import { validSessionOutputStyle } from '../runtime/claude-turn-settings.mjs';
import { outputStylesFor } from '../runtime/claude-settings.mjs';
import { pendingFor } from '../runtime/questions.mjs';
import { busPublish } from '../runtime/bus.mjs';
import { SPEED_TIERS, normSpeed } from '../runtime/speed-tier.mjs';
import { internalRequest } from '../agent-api/internal.mjs';
import { identityOfCtx } from '../runtime/identity.mjs';
import { pendingOf, answerCard, userOnlyWaiting } from '../runtime/claude-pending.mjs';
import { USER_ONLY_CODE, USER_ONLY_REASON } from '../runtime/user-only.mjs';
import { locateSessionPaths, identityCtx } from '../claude-projects.mjs';

// 权限模式从严到宽（同 runtime/permissions.mjs 的 MODE_RANK）；显示名同前端 lib/permissions.svelte.js
const MODE_ORDER = ['plan', 'default', 'acceptEdits', 'auto', 'bypassPermissions'];
const MODE_LABEL = { plan: '计划', default: '手动', acceptEdits: '接受编辑', auto: '自动', bypassPermissions: '绕过权限' };
const SPEED_LABEL = { standard: '标准', fast: '快速', ultrafast: '极速' };
const errOf = (r) => (r && r.json && (r.json.error || r.json.message)) || `状态 ${r && r.status}`;
const idn = (ctx) => identityOfCtx(ctx);

async function permissionView(ctx, sid) {
  try {
    const v = await internalRequest(idn(ctx), 'GET', `/api/claude/permission-mode?session=${encodeURIComponent(sid)}`);
    return v.status === 200 && v.json ? v.json : null;
  } catch { return null; }
}

/** 这个会话能改的设置与现值。models = 驱动的 models(ctx).models（官方 + 这个身份能用的自定义模型）。 */
export async function claudeSettings(ctx, sid, models = []) {
  const p = chatPrefsFor(ctx, sid) || {};
  const view = await permissionView(ctx, sid);
  const modes = (view && Array.isArray(view.modes) ? view.modes : MODE_ORDER).filter((m) => MODE_ORDER.includes(m));
  let styles = [];
  try { styles = outputStylesFor(ctx) || []; } catch { styles = []; }
  return [
    { key: 'model', label: '模型', value: p.model || null, choices: models.map((m) => ({ id: m.id, label: m.label })), when: 'live', note: '换到 / 换出自定义模型下一轮生效' },
    { key: 'effort', label: '推理强度', value: p.effort || null, choices: CAPABILITIES.claude.efforts.map((e) => ({ id: e.id, label: e.name })), when: 'live', note: '自定义模型另认它自己的档位' },
    { key: 'ultracode', label: 'Ultracode', type: 'bool', value: !!p.ultracode, when: 'live', note: '最耗额度' },
    { key: 'speed', label: '速度档', value: normSpeed(p.speed, p.fast), choices: SPEED_TIERS.map((id) => ({ id, label: SPEED_LABEL[id] || id })), when: 'next', note: '型号支持才生效，另计用量' },
    { key: 'permission_mode', label: '权限模式', value: (view && view.mode) || null, default: 'default', choices: modes.map((id) => ({ id, label: MODE_LABEL[id] })), loosens: MODE_ORDER, when: 'live' },
    // 风格清单里有一项就叫 default：不列进可选值，"default" 照旧表示跟随设置里的默认风格
    { key: 'output_style', label: '输出风格', value: p.outputStyle || null, ...(styles.length ? { choices: styles.filter((id) => id !== 'default').map((id) => ({ id })) } : {}), when: 'next', note: '"default" = 跟随设置里的默认风格' },
  ];
}

const APPLIED_NOTE = { deferred: '绕过权限等它这一轮结束后开', blocked: '它眼下用的模型够不着自动模式，先按退路跑，换回官方模型后生效', parked: '已改到停放着的进程上' };

/** 改设置。patch 已按 claudeSettings 校验过键与取值（model / effort 由 session-config 再认）。 */
export async function claudeConfigureAll(ctx, sid, patch = {}) {
  const changed = {};
  const notes = [];
  const fails = [];
  let live = false;
  const tune = {};
  for (const k of ['model', 'effort', 'ultracode', 'speed']) if (patch[k] !== undefined) tune[k] = patch[k];
  if (Object.keys(tune).length) {
    const { claudeConfigure } = await import('../runtime/session-config.mjs');
    const r = await claudeConfigure(ctx, sid, tune);
    if (!r || !r.ok) return { ok: false, code: (r && r.code) || 'bad_args', reason: (r && r.reason) || '更新失败' };
    for (const k of Object.keys(tune)) changed[k] = r[k] !== undefined ? r[k] : tune[k];
    if (r.applied === 'live') live = true;
    if (r.note) notes.push(r.note);
  }
  if (patch.permission_mode !== undefined) {
    const want = patch.permission_mode || 'default';
    if (pendingFor(sid, ctx.key)) fails.push('权限模式没改：它正在等用户回答提问或批准工具，用户可以在那里自己切。');
    else {
      const r = await internalRequest(idn(ctx), 'POST', '/api/claude/permission-mode', { mode: want, sessionId: sid });
      if (r.status !== 200) fails.push(`权限模式没改：${errOf(r)}`);
      else {
        changed.permission_mode = want;
        const ap = (r.json && r.json.applied) || '';
        if (ap === 'live') live = true;
        if (APPLIED_NOTE[ap]) notes.push(`权限模式：${APPLIED_NOTE[ap]}。`);
      }
    }
  }
  if (patch.output_style !== undefined) {
    const v = validSessionOutputStyle(ctx, patch.output_style);
    if (!v.ok) fails.push(`输出风格没改：没有叫「${String(patch.output_style).slice(0, 40)}」的输出风格。`);
    else {
      setChatPrefsOutputStyle(ctx, sid, v.value);
      busPublish(ctx.key, { type: 'output_style', sessionId: sid, style: v.value });
      changed.output_style = v.value;
      notes.push('输出风格下一轮生效。');
    }
  }
  if (!Object.keys(changed).length) return { ok: false, code: 'failed', reason: fails.join(' ') || '没有改成任何一项' };
  if (fails.length) notes.push('没改成的：' + fails.join(' '));
  return { ok: true, applied: live ? 'live' : 'next', changed, note: notes.join(' ') };
}

// 会话里最近几条「用户这一方」的消息的 uuid（回退用；侧链、元信息、只有工具结果的不算）。只读 transcript 末尾 4MB
function userTurnUuids(ctx, sid) {
  const p = locateSessionPaths(ctx.claudeProjects, identityCtx(ctx), sid);
  if (!p) return null;
  const size = statSync(p.file).size;
  const len = Math.min(size, 4 * 1024 * 1024);
  const fd = openSync(p.file, 'r');
  const buf = Buffer.alloc(len);
  try { readSync(fd, buf, 0, len, size - len); } finally { closeSync(fd); }
  const out = [];
  for (const line of buf.toString('utf8').split('\n')) {
    if (!line.includes('"user"')) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type !== 'user' || o.isSidechain || o.isMeta || !o.uuid) continue;
    const c = o.message && o.message.content;
    const hasText = typeof c === 'string' ? !!c.trim() : Array.isArray(c) && c.some((b) => b && b.type === 'text' && String(b.text || '').trim());
    if (hasText) out.push(o.uuid);
  }
  return out;
}

const viaRoute = async (ctx, method, url, body) => internalRequest(idn(ctx), method, url, body);

export const claudeActions = {
  rename: async (ctx, sid, { title = '' } = {}) => {
    const t = String(title || '').trim().slice(0, 120);
    const r = await viaRoute(ctx, 'POST', '/api/claude/library', { op: 'title', id: sid, title: t });
    if (r.status !== 200) return { ok: false, reason: errOf(r) };
    return { ok: true, text: t ? `已改名为「${t}」。` : '已回到自动标题。' };
  },
  archive: async (ctx, sid) => {
    const r = await viaRoute(ctx, 'POST', '/api/claude/archive', { id: sid, on: true });
    if (r.status !== 200) return { ok: false, reason: errOf(r) };
    if (Array.isArray(r.json?.skipped) && r.json.skipped.includes(sid)) return { ok: false, code: 'busy', reason: '它正在跑，跑完再归档（或先 stop_session）。' };
    return { ok: true, text: '已归档（侧栏的已归档列表里能找回）。' };
  },
  unarchive: async (ctx, sid) => {
    const r = await viaRoute(ctx, 'POST', '/api/claude/archive', { id: sid, on: false });
    return r.status === 200 ? { ok: true, text: '已取消归档。' } : { ok: false, reason: errOf(r) };
  },
  delete: {
    irreversible: true, idle: true, desc: '删除（连同对话记录，撤不回）',
    run: async (ctx, sid) => {
      const r = await viaRoute(ctx, 'POST', '/api/session/delete', { id: sid });
      return r.status === 200 ? { ok: true, text: '已删除。' } : { ok: false, reason: errOf(r) };
    },
  },
  compact: {
    idle: true,
    // 同空闲自动压缩：重放一条 /compact，不发完成通知、不当成父会话派的轮（不回汇报）
    run: async (ctx, sid) => {
      const { startTurn } = await import('../runtime/session-family/launch.mjs');
      const r = await startTurn(ctx, sid, { message: '/compact', family: { origin: { kind: 'idle-compact', from: [] }, noPreempt: true }, whole: true });
      return r && r.ok ? { ok: true, text: '已开始压缩上下文，压完它照常空闲。' } : { ok: false, reason: (r && r.reason) || '启动失败' };
    },
  },
  rewind: {
    idle: true, desc: '对话往回退 turns 轮（只退对话，文件不动；它下一轮从那里接着）',
    run: async (ctx, sid, { turns } = {}) => {
      const n = Math.floor(Number(turns));
      if (!(n >= 1)) return { ok: false, code: 'bad_args', reason: 'turns 要给：往回退几轮（≥1）。' };
      let list;
      try { list = userTurnUuids(ctx, sid); } catch { list = null; }
      if (!list) return { ok: false, code: 'not_found', reason: '找不到这个会话的记录。' };
      if (n > list.length) return { ok: false, code: 'bad_args', reason: `它最近只有 ${list.length} 轮可退。` };
      const r = await viaRoute(ctx, 'POST', '/api/claude/rewind', { sessionId: sid, uuid: list[list.length - n], mode: 'chat' });
      return r.status === 200 ? { ok: true, text: `已把对话往回退 ${n} 轮（文件没动）；它下一轮从那里接着。` } : { ok: false, reason: errOf(r) };
    },
  },
  answer: async (ctx, sid, args = {}) => {
    if (userOnlyWaiting(ctx, sid, args.id)) return { ok: false, code: USER_ONLY_CODE, reason: USER_ONLY_REASON };
    const card = pendingOf(ctx, sid).find((p) => p.id === args.id);
    if (!card) return { ok: false, code: 'not_found', reason: `它没有 id 为 ${args.id} 的卡在等（可能已经答过或超时）。` };
    const r = await answerCard(ctx, args, { card });
    return r.ok ? { ok: true, text: '已替它回答，它会接着跑。' } : r;
  },
};

/** 在等人回答的卡 → 会话信息里的一行。 */
export function claudePendingList(ctx, sid) {
  return pendingOf(ctx, sid).map((p) => ({
    id: p.id,
    kind: p.kind === 'paused' ? 'other' : p.kind,
    title: p.title || p.question || (p.questions && p.questions[0] && p.questions[0].question) || (p.kind === 'plan' ? '计划审批' : ''),
    detail: p.kind === 'approval' ? [p.tool, p.description].filter(Boolean).join('：')
      : p.kind === 'question' ? (p.questions || []).map((q) => `${q.question}（${q.options.join(' / ')}）`).join('；')
      : p.kind === 'plan' ? String(p.plan || '').slice(0, 300) : '',
    answerWith: p.answerWith,
  }));
}

export const CLAUDE_API_HINT = '排队消息、导出、收藏、后台任务、文件回滚等其余操作：/api/claude/*、/api/session/*（body 带会话 id），经 bridge 操作 api.call 调（api.routes 列出全部路由）。';
