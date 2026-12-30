// dimensio 协作驱动的「管会话」几个钩子（约定见核心 src/collab/drivers.mjs 的「管会话」一节；内核 runtime/session-family/manage.mjs）：
// settings / configure / actions / pending / read / apiHint。全部经 familyCall 'manage' 交给这个身份的 harness 实例的 /api/family/manage
//（harness/server/session-manage.ts inboundManage）——会话、权限模式、访问范围、离开模式、问答卡都在实例里，bridge 这边不留副本。
// 内核已经按 settings 校验过取值、在放宽权限 / 删除前问过用户，harness 那边只执行。
// 老 harness 没有 /api/family/manage（JSON 404，或抛出带 status 404 的错）：设置只报 model / effort 两项，configure 退回老接口
// /api/family/configure（只认 model / effort），别的操作照实说要等 dimensio 更新。

const OLD_MANAGE = '这个 dimensio 实例还没有管会话的接口（dimensio 重启到新版本后才有）：这一步去 dimensio 页面里那个会话上做';
const OLD_CONFIGURE = '这个 dimensio 实例还没有改会话设置的接口（dimensio 重启到新版本后才有）：告诉用户去 dimensio 页里那个会话的模型选择器里改';

/**
 * 造钩子。deps = { call(ctx, op, body, timeoutMs), available(ctx), idRe, efforts: Iterable<string>, onGone?(ctx, sid), onReport?(ctx, sid) → Promise<{ title, running, report }> }。
 * 返回要并进驱动的那几项。
 */
export function dimensioManageHooks(deps) {
  const { call, available, idRe } = deps;
  const efforts = [...(deps.efforts || [])];
  const legacySettings = () => [
    { key: 'model', label: '模型', value: undefined, when: 'next', note: '这个 dimensio 实例较旧，只能改模型与推理强度' },
    { key: 'effort', label: '推理强度', value: undefined, when: 'next', ...(efforts.length ? { choices: efforts.map((id) => ({ id })) } : {}) },
  ];

  // 回 harness 的回复（ok:true），或 { ok:false, old?, code?, reason }
  async function manage(ctx, sid, action, args = {}, timeoutMs = 15_000) {
    if (!available(ctx)) return { ok: false, code: 'unavailable', reason: 'dimensio 没开（或你的账号没有 dimensio）' };
    if (!idRe.test(String(sid || ''))) return { ok: false, code: 'bad_args', reason: 'dimensio 会话 id 不对' };
    let r;
    try { r = await call(ctx, 'manage', { sid, action, args }, timeoutMs); }
    catch (e) {
      if (e && e.status === 404) return { ok: false, old: true, reason: OLD_MANAGE };
      return { ok: false, code: 'failed', reason: 'dimensio 那边没答：' + ((e && e.message) || e) };
    }
    if (r && r.ok === true) return r;
    if (r && r.collabV === undefined && r.httpStatus === 404) return { ok: false, old: true, reason: OLD_MANAGE };
    return { ok: false, code: (r && r.code) || 'failed', reason: (r && (r.error || r.reason)) || 'dimensio 没做成' };
  }

  // 老接口：只改 model / effort（harness 的 /api/family/configure）
  async function legacyConfigure(ctx, sid, patch) {
    const val = (v, n) => (v === null || v === '' ? null : String(v).slice(0, n));
    const body = { sid };
    if (patch.model !== undefined) body.model = val(patch.model, 120);
    if (patch.effort !== undefined) body.effort = val(patch.effort, 20);
    let r;
    try { r = await call(ctx, 'configure', body, 15_000); }
    catch (e) { return { ok: false, reason: e && e.status === 404 ? OLD_CONFIGURE : 'dimensio 那边没答：' + ((e && e.message) || e) }; }
    if (!r || r.ok !== true) {
      if (r && r.collabV === undefined && r.httpStatus === 404) return { ok: false, reason: OLD_CONFIGURE };
      return { ok: false, reason: (r && r.error) || 'dimensio 没改' };
    }
    const changed = {};
    if (patch.model !== undefined && typeof r.model === 'string') changed.model = r.model;
    if (typeof r.effort === 'string') changed.effort = r.effort;
    const notes = [];
    if (r.running === true) notes.push('那个 dimensio 会话正在跑：这一轮按原来的设置跑完，下一轮起用新的。');
    if (typeof r.note === 'string' && r.note) notes.push(r.note.slice(0, 300) + '。');
    return { ok: true, applied: 'next', changed, ...(notes.length ? { note: notes.join('') } : {}) };
  }

  const act = (action, pick, extra = {}) => ({
    ...extra,
    async run(ctx, sid, args = {}) {
      // 替它答卡要点名哪一张（内核同样要求）：不按「只有一张」猜
      if (action === 'answer' && !String((args && args.id) ?? '').trim()) return { ok: false, code: 'bad_args', reason: 'answer 要给 id（卡的 id 在会话信息里）' };
      const r = await manage(ctx, sid, action, pick(args || {}), action === 'compact' ? 120_000 : 30_000);
      if (!r.ok) return { ok: false, code: r.code || (r.old ? 'unsupported' : 'failed'), reason: r.reason };
      if (action === 'delete') { try { deps.onGone?.(ctx, sid); } catch {} }
      return { ok: true, ...(typeof r.text === 'string' && r.text ? { text: r.text } : {}) };
    },
  });
  const none = () => ({});

  return {
    // 能改的设置与现值：model / effort / permission_mode / access / away（harness 按这个会话现在的配置报）。
    // 会话不在 → []；这次没问成（实例没起、超时）→ 只报 model / effort：内核据此拒掉别的键，不会在没拿到 loosens 的时候放宽权限。
    // 原样转交：每项的 default（回默认时落到的值）内核拿来判「回默认算不算放宽」；没带 default 的老实例，内核按放宽算
    async settings(ctx, sid) {
      if (!available(ctx)) return [];
      const r = await manage(ctx, sid, 'settings', {}, 10_000);
      if (r.ok && Array.isArray(r.settings)) return r.settings;
      if (r.code === 'not_found' || r.code === 'bad_args') return [];
      return legacySettings();
    },
    // 改设置（键与取值内核已按 settings 校验过、放宽已问过用户）。model / effort 落在会话配置快照上（在跑的这一轮照旧）；
    // permission_mode / access / away 当场生效：harness 回 applied:'live'（它在跑、只动了这几项）或 'next'
    async configure(ctx, sid, patch = {}) {
      if (!available(ctx)) return { ok: false, reason: 'dimensio 没开（或你的账号没有 dimensio），改不了 dimensio 会话' };
      if (!idRe.test(String(sid || ''))) return { ok: false, reason: 'dimensio 会话 id 不对' };
      const keys = Object.keys(patch || {});
      if (!keys.length) return { ok: false, code: 'bad_args', reason: '没有要改的' };
      const r = await manage(ctx, sid, 'configure', { patch }, 20_000);
      if (r.ok) {
        return {
          ok: true, applied: r.applied === 'live' ? 'live' : 'next',
          changed: r.changed && typeof r.changed === 'object' ? r.changed : { ...patch },
          ...(typeof r.note === 'string' && r.note ? { note: r.note.slice(0, 600) } : {}),
        };
      }
      if (r.old) {
        if (keys.every((k) => k === 'model' || k === 'effort')) return legacyConfigure(ctx, sid, patch);
        return { ok: false, code: 'unsupported', reason: OLD_MANAGE };
      }
      return { ok: false, code: r.code === 'bad_args' ? 'bad_args' : 'failed', reason: r.reason };
    },
    actions: {
      rename: act('rename', (a) => ({ title: String(a.title ?? '').slice(0, 200) }), { desc: '改标题（title；不能为空）' }),
      archive: act('archive', none),
      unarchive: act('unarchive', none),
      delete: act('delete', none, { irreversible: true }),
      compact: act('compact', none, { idle: true }),
      rewind: act('rewind', (a) => ({ turns: Number(a.turns) }), { idle: true }),
      answer: act('answer', (a) => {
        const o = {};
        for (const k of ['id', 'decision', 'feedback']) if (a[k] !== undefined && a[k] !== null) o[k] = String(a[k]).slice(0, k === 'feedback' ? 2000 : 200);
        if (a.answers !== undefined) o.answers = a.answers;
        return o;
      }),
    },
    // 在等人回答的卡（提问 / 审批 / 计划），问不到就当没有
    async pending(ctx, sid) {
      const r = await manage(ctx, sid, 'pending', {}, 8_000);
      return r.ok && Array.isArray(r.pending) ? r.pending : [];
    },
    // 有没有只能用户本人答的卡在等（老实例没有这个字段，当没有）
    async userOnlyPending(ctx, sid) {
      const r = await manage(ctx, sid, 'pending', {}, 8_000);
      return r.ok && r.userOnlyPending === true;
    },
    // 最近 limit 条看得见的消息（只要文字）。老实例、这次没问成：退回最新一段回答（info 里带的那份）
    async read(ctx, sid, { limit = 20 } = {}) {
      const n = Math.max(1, Math.min(200, Number(limit) || 20));
      const r = await manage(ctx, sid, 'read', { limit: n }, 15_000);
      if (r.ok && Array.isArray(r.messages)) {
        return { title: String(r.title || ''), running: r.running === true, messages: r.messages.map((m) => ({ role: m && m.role === 'assistant' ? 'assistant' : 'user', text: String((m && m.text) || '') })) };
      }
      const f = deps.onReport ? await deps.onReport(ctx, sid) : null;
      return { title: String((f && f.title) || ''), running: !!(f && f.running), messages: f && f.report ? [{ role: 'assistant', text: String(f.report) }] : [] };
    },
    apiHint: '排队消息、目标、检查点回滚、逐文件撤销等：经 bridge 操作 api.call 调 /api/harness/api/sessions/<会话 id>/… 下的接口（api.routes 列出全部），或在 dimensio 页面里操作。',
  };
}
