// 工作组的整组操作：全组暂停 / 继续，已有会话入组 / 退组。
//
//   pauseGroup(ctx, id, { by, note })        停下全组正在跑的，扣住发给组员的消息；记下每个人停在什么状态
//   resumeGroup(ctx, id, { by, text, notes }) 解除暂停，把停下前在干活的逐个叫起来
//   joinGroup(ctx, id, ref, { by })          已有会话入组：挂到规划者名下（链接带 joined），此后收组播、进看板、按组员汇报
//   leaveGroup(ctx, id, ref, { by })         退组：摘掉那条链接，会话回到原来的位置
// by = 'user' 或 { agent, sid }。组员不能停 / 恢复全组，只有规划者、用户和组外的会话（替用户办事的）能。
// 出错抛带 status 的 Error。

import { spaceFor } from '../spaces.mjs';
import { getDriver, driverAvailable, labelOf } from '../drivers.mjs';
import { samePath } from '../paths.mjs';
import { stopSession, sendFor, wakeSoon, wakeDue, clearStreak, addLink, removeLink, familyLink, rootOfFamily } from '../../runtime/session-family.mjs';
import { recordById, recordsRaw, upsertRecord, dropBareRecord, pushHistory, refOf, GROUP_RE } from './store.mjs';
import { groupById, groupOfSession, groupRaw, kernelOf, invalidateGroups } from './derive.mjs';
import { isProjectPlanner } from './project.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const REF_RE = /^([a-z][a-z0-9-]{1,15}):([A-Za-z0-9_-]{8,100})$/;
const STOP_WAIT_MS = 6000;
const RESUME_TEXT = '刚才是全组暂停，不是出错。现在恢复了，请从中断的地方接着做。';

function groupFor(ctx, id, by) {
  if (!GROUP_RE.test(String(id || ''))) throw fail(400, 'group 不对：形如 grp_xxxxxxxx');
  const G = groupRaw(ctx, id, { sync: true });
  if (!G) throw fail(404, `没有工作组 ${id}`);
  if (by && by !== 'user') {
    const me = groupOfSession(ctx, by.agent, by.sid, { sync: true });
    if (me && me.id === id && me.role === 'member') throw fail(403, '组员不能操作整个组：把理由写进汇报，或发消息给规划者');
  }
  return G;
}
const createOf = (ctx, id, G) => (recordById(ctx, id) ? null : { space: G.space, planner: G.planner, roots: G.roots });
const byRef = (by) => (by && by !== 'user' ? refOf(by.agent, by.sid) : 'user');
// 停着、但排着自动继续的（额度重置、服务重启、网络恢复），或消息正在把它叫起来的，也算在干活：暂停要连那次自动继续一起取消，恢复时要叫起来
const liveOf = (ctx, agent, sid) => {
  try {
    const d = getDriver(agent), st = d?.state?.(ctx, sid) || 'idle';
    return st === 'idle' && (d?.autoResuming?.(ctx, sid) || wakeDue(ctx, sid)) ? 'working' : st;
  } catch { return 'idle'; }
};
const within = (p, ms) => Promise.race([Promise.resolve(p), new Promise((r) => { const t = setTimeout(() => r(null), ms); t.unref?.(); })]);

/** 全组暂停。返回 { ok, group, already?, planner: 停没停规划者, members: [{ ref, name, title, was, stopped, tasks, held, reason? }] }。 */
export async function pauseGroup(ctx, id, { by = 'user' } = {}) {
  const G = groupFor(ctx, id, by);
  if (G.planner && isProjectPlanner(ctx, G.planner.agent, G.planner.sid)) throw fail(409, '项目对话的组用项目自己的暂停（POST /api/claude/project，paused: true）');
  const cur = recordById(ctx, id);
  if (cur?.paused) return { ok: true, already: true, group: groupById(ctx, id), planner: false, members: [] };
  const self = by && by !== 'user' ? refOf(by.agent, by.sid) : '';
  const people = G.members.map((m) => ({ agent: m.agent, sid: m.sid, name: m.name, title: m.title, was: liveOf(ctx, m.agent, m.sid) })).filter((m) => m.was !== 'gone');
  // 规划者自己来停的：它这一轮还要向用户交代，不停它自己
  const p = G.planner && refOf(G.planner.agent, G.planner.sid) !== self ? { ...G.planner, was: liveOf(ctx, G.planner.agent, G.planner.sid) } : null;
  // 先落「暂停」再动手停：停下的过程里新到的消息、汇报就已经被扣住，不会又把谁叫起来
  const rec = upsertRecord(ctx, id, (r) => {
    pushHistory(r, byRef(by), 'paused', 'false');
    r.paused = { at: Date.now(), by: byRef(by), planner: !!p && p.was !== 'idle', members: people.map((m) => ({ agent: m.agent, sid: m.sid, was: m.was })) };
  }, createOf(ctx, id, G));
  if (!rec) throw fail(500, '工作组保存失败');
  const stop = async (m) => {
    // 本来就闲着的不用停；它收件箱里还没送的由「暂停」扣着，恢复后照常送
    if (m.was === 'idle') return { ref: refOf(m.agent, m.sid), name: m.name || '', title: m.title || '', was: 'idle', stopped: true, tasks: [], held: 0 };
    const r = await within(stopSession(ctx, m.agent, m.sid, { title: m.title }), STOP_WAIT_MS);
    return { ref: refOf(m.agent, m.sid), name: m.name || '', title: m.title || '', was: m.was, stopped: !!(r && r.ok), tasks: (r && r.tasks) || [], held: (r && r.held) || 0, ...(r && r.ok ? {} : { reason: (r && r.reason) || `${labelOf(m.agent)} 没有答复，可能还在跑` }) };
  };
  const members = await Promise.all(people.map(stop));
  if (p && p.was !== 'idle') await stop({ ...p, title: '' });
  upsertRecord(ctx, id, (r) => { if (r.paused) r.paused.members = r.paused.members.map((x) => ({ ...x, tasks: members.find((m) => m.ref === refOf(x.agent, x.sid))?.tasks || [] })); });
  invalidateGroups(ctx);
  return { ok: true, group: groupById(ctx, id), planner: !!p && p.was !== 'idle', members };
}

/**
 * 全组继续。text = 附给每个人的话（缺省只说「从断点接着做」）；notes = { <名字 | 会话 id | agent:id>: 单独给它的话 }。
 * 叫起来的 = 暂停时在干活的，加上 notes 点了名的。返回 { ok, group, members: [{ ref, name, ok, reason? }], idle: [没叫的名字] }。
 */
export async function resumeGroup(ctx, id, { by = 'user', text = '', notes = null } = {}, deps = {}) {
  const G = groupFor(ctx, id, by);
  const cur = recordById(ctx, id);
  if (!cur?.paused) throw fail(409, '这个组没有暂停');
  const snap = cur.paused;
  const extra = notes && typeof notes === 'object' ? notes : {};
  const noteOf = (m) => String(extra[m.name] || extra[m.sid] || extra[refOf(m.agent, m.sid)] || '').trim();
  const known = new Set(G.members.flatMap((m) => [m.name, m.sid, refOf(m.agent, m.sid)]));
  const unknown = Object.keys(extra).filter((k) => !known.has(k));
  if (unknown.length) throw fail(400, `notes 里有认不出的组员：${unknown.slice(0, 5).join('、')}`);
  const next = upsertRecord(ctx, id, (r) => { pushHistory(r, byRef(by), 'paused', 'true'); r.paused = null; });
  if (!next) throw fail(500, '工作组保存失败');
  invalidateGroups(ctx);
  const send = deps.sendFor || sendFor;
  const from = G.planner;
  const out = [], idle = [];
  for (const m of G.members) {
    const s = snap.members.find((x) => x.sid === m.sid && x.agent === m.agent);
    const note = noteOf(m);
    if (!note && !(s && s.was !== 'idle')) { idle.push(m.name || m.title || m.sid.slice(0, 8)); wakeSoon(ctx, m.sid, { release: false }); continue; }
    const lost = s && s.tasks && s.tasks.length ? `停下时一起结束的后台任务，要的话重新跑：${s.tasks.join('、')}。` : '';
    const msg = [RESUME_TEXT + lost, String(text || '').trim(), note].filter(Boolean).join('\n\n');
    let r = { ok: false, reason: '这个组眼下没有规划者，没有人能替它发消息：请直接在那个会话里说「继续」' };
    // 以派它的那个会话的名义说：汇报按「谁派的回给谁」走，再下一层的组员不会错报给规划者
    const from = m.parent || G.planner;
    clearStreak(ctx, m.sid);   // 全组继续是明确的指令，不受「连续自动续」上限拦
    if (from) { try { r = await send(ctx, { agent: from.agent, sid: from.sid, cwd: G.space }, { to: m.sid, text: msg }); } catch (e) { r = { ok: false, reason: (e && e.message) || String(e) }; } }
    const ok = !!r.ok && r.how !== 'held';
    out.push({ ref: refOf(m.agent, m.sid), name: m.name || '', ok, ...(ok ? {} : { reason: r.reason || '消息还扣着，没能叫起它：请直接在那个会话里说「继续」' }) });
  }
  // 规划者自己也是被停下的：以用户身份告诉它接着做（它自己来恢复的不用）
  let planner = false;
  if (from && snap.planner && byRef(by) !== refOf(from.agent, from.sid) && deps.tellPlanner) {
    try { await deps.tellPlanner(from, `【工作组】${RESUME_TEXT}已经叫起来的组员：${out.filter((x) => x.ok).map((x) => x.name || x.ref).join('、') || '没有'}。`); planner = true; }
    catch (e) { console.warn('[collab] 告诉规划者恢复没成：', e?.message || e); }
  }
  if (from) wakeSoon(ctx, from.sid);
  // 暂停期间组员都走了：那时因为正暂停，记录留着；现在没人了，组随之解散
  if (!groupById(ctx, id)?.members.length && dropBareRecord(ctx, id)) invalidateGroups(ctx);
  return { ok: true, group: groupById(ctx, id), members: out, idle, planner };
}

/** 已有会话入组。ref = '<agent>:<会话 id>'，同一协作空间里、不在别的组里。返回 { ok, group, member }。 */
export async function joinGroup(ctx, id, ref, { by = 'user', name = '' } = {}, deps = {}) {
  const G = groupFor(ctx, id, by);
  const m = REF_RE.exec(String(ref || '').trim());
  if (!m) throw fail(400, 'session 要写成 <agent>:<会话 id>');
  const [, agent, sid] = m;
  if (!G.planner) throw fail(409, '这个组眼下没有规划者：先指定接任者');
  if (isProjectPlanner(ctx, G.planner.agent, G.planner.sid)) throw fail(409, '项目对话的组只收它自己开的讨论串');
  const mine = groupOfSession(ctx, agent, sid, { sync: true });
  if (mine && mine.id === id) throw fail(409, mine.role === 'planner' ? '它是这个组的规划者' : '它已经在这个组里');
  if (mine && (mine.role === 'member' || recordById(ctx, mine.id))) throw fail(409, `它已经是工作组 ${mine.id} 的${mine.role === 'planner' ? '规划者' : '组员'}：先让它退出或归档那个组`);
  const d = getDriver(agent);
  if (!d || !driverAvailable(ctx, d)) throw fail(403, `${agent} 未启用，或你的账号没有使用权限`);
  // 这一家的收件箱在它自己那边，不知道有了新的父会话，汇报送不回来（同接任的限制）
  if (d.caps?.ownInbox || getDriver(G.planner.agent)?.caps?.ownInbox) throw fail(400, `${labelOf(d.caps?.ownInbox ? agent : G.planner.agent)} 的会话暂不支持入组`);
  const sp = spaceFor(ctx, G.space);
  if (!sp || (Array.isArray(sp.agents) && !sp.agents.includes(agent))) throw fail(403, `这个协作空间没让 ${labelOf(agent)} 参与`);
  let dir = '';
  try { dir = String(kernelOf().dirOf(ctx, agent, sid) || ''); } catch {}
  const theirs = dir ? spaceFor(ctx, dir) : null;
  if (!theirs || !samePath(theirs.path, sp.path)) throw fail(400, '只能加入同一协作空间中的会话');
  const ex = deps.exists || ((c, s) => (typeof d.exists === 'function' ? d.exists(c, s) : undefined));
  if ((await within(Promise.resolve().then(() => ex(ctx, sid)).catch(() => undefined), 5000)) === false) throw fail(404, '没有这个会话（或它不是你的）');
  // 规划者是它的后代时挂过去会成环
  if (rootOfFamily(ctx, G.planner.sid) === sid || familyLink(ctx, sid)) throw fail(409, '它和这个组已经有派生关系，不能再加入');
  let ptitle = '';
  try { const t = getDriver(G.planner.agent)?.title?.(ctx, G.planner.sid); ptitle = typeof t === 'string' ? t : ''; } catch {}
  // 标题留空：入组不改它自己的标题。分开汇报：它有自己的节奏，别让一起汇报的那批等它
  addLink(ctx, sid, { parent: G.planner.sid, ...(G.planner.agent !== 'claude' ? { parentAgent: G.planner.agent } : {}), parentTitle: ptitle, title: '', name: name || sid.slice(0, 8), kind: 'fresh', ...(agent !== 'claude' ? { agent } : {}), report: 'each', joined: true });
  upsertRecord(ctx, id, (r) => { pushHistory(r, byRef(by), 'member', `+${refOf(agent, sid)}`); }, createOf(ctx, id, G));
  invalidateGroups(ctx);
  const group = groupById(ctx, id);
  return { ok: true, group, member: group?.members.find((x) => x.ref === refOf(agent, sid)) || null };
}

/** 退组（只退「加入」进来的；规划者派出去的会话本来就是它的子会话）。返回 { ok, group }；组随之解散时 group 为 null。 */
export function leaveGroup(ctx, id, ref, { by = 'user' } = {}) {
  const self = by && by !== 'user' ? refOf(by.agent, by.sid) : '';
  const G = groupFor(ctx, id, self && self === ref ? 'user' : by);   // 自己退自己的可以
  const m = REF_RE.exec(String(ref || '').trim());
  if (!m) throw fail(400, 'session 要写成 <agent>:<会话 id>');
  const x = G.members.find((k) => k.sid === m[2] && k.agent === m[1]);
  if (!x) throw fail(404, '它不在这个组里');
  // 规划者被删、还没人接任时，组员的链接已经没了，凭孤儿记录认
  const orphan = G.planner ? null : recordById(ctx, id)?.orphans.find((o) => o.sid === m[2] && o.joined);
  if (!familyLink(ctx, m[2])?.joined && !orphan) throw fail(409, '它是本组派出去的会话，不能退组；不再需要就归档它');
  removeLink(ctx, m[2]);
  memberLeft(ctx, G, m[1], m[2], by);
  return { ok: true, group: groupById(ctx, id) };
}

// 这个组员连同它名下的走了之后，组里还有没有人。members 按层排，上级一定在下级前面
function othersStay(G, ref) {
  const gone = new Set([ref]);
  for (const m of G.members) if (m.parent && gone.has(refOf(m.parent.agent, m.parent.sid))) gone.add(refOf(m.agent, m.sid));
  return G.members.some((m) => !gone.has(refOf(m.agent, m.sid)));
}

// 链接已经摘掉之后，组这一侧的收尾。G = 摘之前的组
function memberLeft(ctx, G, agent, sid, by) {
  const stay = othersStay(G, refOf(agent, sid));
  // 没人留下时不为记这一笔建记录：有记录的组没有组员也算一个组，会剩下一个空壳
  upsertRecord(ctx, G.id, (r) => {
    pushHistory(r, byRef(by), 'member', `-${refOf(agent, sid)}`);
    r.orphans = r.orphans.filter((o) => o.sid !== sid);
    r.roots = r.roots.filter((o) => o.sid !== sid);
  }, stay ? createOf(ctx, G.id, G) : null);
  if (!stay) dropBareRecord(ctx, G.id);
  invalidateGroups(ctx);
  // 组暂停时扣着的消息：它已经不归这个组管，照常送。组没暂停、是用户单独停下它的，仍然扣着
  wakeSoon(ctx, sid, { release: !!G.rec?.paused });
}

/** 内核的 leaving 钩子：用户把一个组员移出会话树（不限「加入」进来的）。返回摘掉链接之后的收尾；不是组员回 null。 */
export function leavingMember(ctx, agent, sid) {
  const me = groupOfSession(ctx, agent, sid, { sync: true });
  const G = me?.role === 'member' ? groupRaw(ctx, me.id, { sync: true }) : null;
  return G ? () => memberLeft(ctx, G, agent, sid, 'user') : null;
}

/** 内核唤醒前问：这个会话所在的组暂停着吗。'member' = 一律扣住；'planner' = 只扣组员的汇报；'' = 照常。只查索引，不抛。 */
export function pausedRole(ctx, agent, sid) {
  try {
    if (!recordsRaw(ctx).some((r) => r.paused)) return '';   // 每次唤醒、开轮都要问：没有暂停着的组就不去推组表
    const me = groupOfSession(ctx, agent || 'claude', sid);
    return me && groupRaw(ctx, me.id)?.rec?.paused ? me.role : '';
  } catch { return ''; }
}
