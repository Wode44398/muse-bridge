// 协作驱动登记表：每家 agent 一份驱动。协作内核（runtime/session-family/）、在跑表（presence.mjs）、bridge 操作都只经驱动碰别家的会话。
// Claude 的在核心里（collab/claude-driver.mjs 导入即登记）；其余由各扩展入口导出 collab: { <agent id>: driver }，经 modules/registry.mjs 收上来。
//
// driver = {
//   agent, label                                   统一 id（config/agents.mjs，/^[a-z][a-z0-9-]{1,15}$/）与显示名
//   available?(ctx) → bool                         同步；缺省 = ctx.agents 含它
//   caps?: { steer, stop, ownInbox, idRe }         steer = 在跑时能插话；ownInbox = 收件箱在它自己那边（dimensio）；idRe = 会话 id 的格式
//   hint?: string                                  一句话「适合派什么活」（用户在设置 › 协作里改的优先，见 strengths.mjs）
//
//   —— 读 ——
//   live(ctx, scope?) → run[]                      同步：此刻在跑的轮。run.step = gen.collabStep（collab/step.mjs recordStep 记）；
//                                                  run.need = { kind, text, obj?, tool? }：卡在等人（obj = 待批的命令或路径原文，≤120 字）
//   projects(ctx) → [{ id, name, path, temp? }] | Promise
//   sessionCwd?(ctx, sid) → string                 同步
//   pathMoved?(ctx, from, to) → number             同步：一个工作目录整体从 from 挪到了 to（临时对话存为工作空间等，collab/move.mjs 调）；
//                                                  这一家自己按路径记的会话目录（在 from 里面的）跟着改，回改了几条。不改会话的更新时刻
//   recent?(ctx, scope?) → [{ sessionId, at, outcome: 'done' | 'error', title?, cwd?, text? }]
//                                                  同步、只读内存：没走会话消息通知（runtime/notices.mjs）的那家补「最近结局」；记下一条后
//                                                  发一个 WATCHED 里的总线事件或调 collab/step.mjs 的 pokeCollab(ctx.key) 让在跑表重算
//   state(ctx, sid) → 'working' | 'idle' | 'background' | 'gone'     同步、不发请求。'background' = 本体说完、后台还在跑：
//                                                  算「子会话还在干活」，但不是能插话的在跑轮、不占同时在跑的名额；变回空闲时调内核的 familyAgentSettled
//   title(ctx, sid) → string                       同步，拿不到 ''
//   report(ctx, sid, max = 6000) → string | Promise      最近一轮的最终回答
//   read?(ctx, sid, { limit = 20 }) → Promise<{ title, running, messages: [{ role, text }] }>    最近 limit 条
//   exists?(ctx, sid) → bool | undefined | Promise       true = 确有这个会话且属于这个身份；false = 没有；undefined = 这次没结论
//   traces?(ctx, sid) → bool | Promise             exists 回 false 之后再问：它那边还有没有这个会话留下的东西（记录还在、登记表读不出来）。
//                                                  有、或没答上来 = 不能当成删了，内核不据此清会话树；没有这个钩子 = 按 exists 的 false 算
//   inBackground?(ctx, sid) → bool                 同步：它此刻是不是后台会话（有后台会话的那几家给）；是的话它派出的会话也开在后台，
//                                                  它当规划者的组不顶到侧栏最前
//   info?(ctx, ids) → Promise<{ [sid]: { title, state, report } }>   批量问（ownInbox 那家给）
//   models?(ctx) → { models?: [{ id, label, efforts?, default? }], efforts?: [{ id, label }] } | null    同步；label 照厂商原名
//   autoTier?(ctx, tier) → { model, effort?, label? } | { native: true } | null    model 写 auto:<档> 时这一家的阶梯落点（collab/models.mjs）
//   normalize?(ctx, { model, effort }) → { model?, effort?, note? }   同步；认不出的丢掉、在 note 里说明
//
//   —— 派活与往来（spawn + deliver + state 三样齐了才算能当派活目标）——
//   spawn(ctx, req) → Promise<SpawnResult>         req.depth = 新会话的层数；req.quiet = 开成后台会话（没有后台会话的那几家不理）；
//                                                  形状与出错约定见 design/全agent协作-第3期落地方案.md 1.1
//   deliver(ctx, sid, text, opts) → Promise<DeliverResult>    同上 1.2
//   relayText?(text) → string                      转给这一家的文本加转来前缀与措辞改写
//   note?(ctx, sid, item) → Promise<{ ok, reason?, retry? }>    仅 ownInbox：汇报 / 回执交给它自己的收件箱
//   childState?(ctx, parentSid, childSid, working)  仅 ownInbox：它的某个外部子会话开工 / 收工了
//   noteState?(ctx, sid, working)                  对方那边报来它的某个会话开工 / 收工
//   peerGone?(ctx, sid, agent)                     仅自己另存一份父子表的那家（dimensio）：agent 家的会话 sid 删了，让它那边的表跟着清。
//                                                  异步、送不到就算了；不为此拉起实例。它自己的会话删了不会调
//
//   —— 管会话（runtime/session-family/manage.mjs；工具 configure_session / stop_session / manage_session 与 bridge 操作 sessions.manage）——
//   stop?(ctx, sid) → Promise<{ ok, wasRunning, reason? }>     要 caps.stop 为真
//   settings?(ctx, sid) → Setting[] | Promise      这个会话能改的设置与现值：
//                                                  { key, label, value（null = 默认）, choices?: [{ id, label?, note? }], type?: 'choice' | 'bool' | 'text',
//                                                    when?: 'live' | 'next' | 'idle', loosens?: [从严到宽的 id], note? }
//                                                  键尽量用中性名：model / effort / permission_mode / account / speed …；loosens 给了的，
//                                                  往后走（放宽）由内核先问用户
//   configure?(ctx, sid, patch) → Promise<{ ok, applied: 'live' | 'next', changed?, note?, reason?, code? }>
//                                                  patch 只含要改的键，null = 回默认；model / effort 已经过 normalize、auto:<档> 已落好。
//                                                  键与取值已按 settings 校验过；驱动只管执行，认不出的回 { ok:false, code:'bad_args' }
//   actions?: { [name]: { run(ctx, sid, args) → Promise<{ ok, text?, id?, reason?, code? }>, irreversible?, idle?, desc? } }
//                                                  标准名与说明见 manage.mjs ACTIONS（rename / archive / unarchive / delete / compact / fork / rewind / answer）；
//                                                  专有操作带 desc。irreversible = 内核先问用户；idle = 在跑时内核直接拒
//   pending?(ctx, sid) → Promise<[{ id, kind: 'approval' | 'question' | 'plan' | 'other', title, detail?, answerWith }]>    在等人回答的卡
//   userOnlyPending?(ctx, sid) → boolean | Promise<boolean>    有没有只能用户本人答的卡在等（pending 不列它们）：内核据此提醒去找用户
//   apiHint?: string                               其余操作去哪调（会话信息末尾一句，经 bridge 操作 api.call）
//
//   ops?: { list, search, read, send, wait, pending, answer, overview }   bridge 操作 sessions.* / chat.* 带 agent 参数时用（agent-api/ops/chat.mjs）
// }
//
// gen 上的约定字段（驱动开轮 / 插话时维护，收尾时交给内核的 familyAgentTurnEnded）：
//   gen.family        只有内核发起的轮才有：开轮时原样挂 spawn 的 req.family / deliver 的 opts.family（{ origin, calls }）。
//                     用户自己发起的轮一律没有，别在插话时补——内核靠它判这一轮是不是用户在聊。
//                     自动续跑的轮挂 { origin: { kind: 'auto' } }：内核接上这个会话上一轮的 family 照「父会话派的」收尾，认出是真人排的就去掉。
//   gen.familyTouched Set：这一轮里插进来过消息的会话（deliver 插话成功时把 opts.from 并进来）
//   gen.familyCalls   Set：这一轮里插进来的消息带的调用号，收尾时内核据此结案、发回执
//   gen.userTouched   真人在这一轮中途插过话

import { moduleCollabDrivers } from '../modules/registry.mjs';

const core = new Map();   // agent id → driver

const valid = (d) => !!d && typeof d === 'object' && typeof d.agent === 'string' && d.agent && typeof d.live === 'function';

/** 核心登记一份驱动（同一 agent 后登记的顶掉先登记的）。返回撤销函数。 */
export function registerCollabDriver(driver) {
  if (!valid(driver)) throw new TypeError('协作驱动至少要有 agent 与 live(ctx)');
  core.set(driver.agent, driver);
  return () => { if (core.get(driver.agent) === driver) core.delete(driver.agent); };
}

/** 全部驱动（核心在前、扩展在后；同一 agent 核心优先），不按身份过滤。 */
export function allCollabDrivers() {
  const out = [...core.values()];
  const seen = new Set(out.map((d) => d.agent));
  let ext = [];
  try { ext = moduleCollabDrivers(); } catch (e) { console.warn('[collab] 收扩展驱动出错：', e?.message || e); }
  for (const d of ext) {
    if (!valid(d) || seen.has(d.agent)) continue;
    seen.add(d.agent);
    out.push(d);
  }
  return out;
}

/** 这个身份能用的驱动：只留 ctx.agents 里开着的。 */
export function collabDrivers(ctx) {
  const on = new Set(Array.isArray(ctx?.agents) ? ctx.agents : []);
  return allCollabDrivers().filter((d) => on.has(d.agent));
}

export function _resetCollabDrivers() { core.clear(); }

// —— 写侧 ——

const LABELS = { claude: 'Claude', agy: 'Antigravity', codex: 'Codex', dimensio: 'dimensio' };

/** 有没有写侧：spawn + deliver + state 三样齐了才算能当派活目标。 */
export function writable(d) {
  return !!d && typeof d.spawn === 'function' && typeof d.deliver === 'function' && typeof d.state === 'function';
}

/** 取单家驱动：核心登记的优先，其次扩展导出的；都没有 null。不按身份过滤。 */
export function getDriver(agent) {
  if (!agent) return null;
  try { return allCollabDrivers().find((x) => x.agent === agent) || null; } catch { return null; }
}

/** 这个身份此刻能用这一家吗：驱动给了 available 就问它，否则看 ctx.agents。出错按不能用。 */
export function driverAvailable(ctx, d) {
  if (!d) return false;
  try {
    if (typeof d.available === 'function') return d.available(ctx) === true;
    return Array.isArray(ctx?.agents) && ctx.agents.includes(d.agent);
  } catch { return false; }
}

/** 能当派活目标的几家：有写侧、而且这个身份能用（顺序同 allCollabDrivers：核心在前）。 */
export function spawnTargets(ctx) {
  let list = [];
  try { list = allCollabDrivers(); } catch { list = []; }
  return list.map((d) => getDriver(d.agent) || d).filter((d) => writable(d) && driverAvailable(ctx, d));
}

/** 一家的显示名：驱动的 label，没有就用内置表，再没有就是 id。 */
export function labelOf(agent) {
  if (!agent) return '';
  try {
    const d = allCollabDrivers().find((x) => x.agent === agent);
    if (d && d.label) return String(d.label);
  } catch {}
  return LABELS[agent] || String(agent);
}
