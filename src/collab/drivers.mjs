// 协作驱动登记表：每家 agent 一份驱动，协作内核只经它们问「在跑什么」「有哪些项目」，以及（第 3 期起）开会话、送消息、停。
//
// driver = {
//   agent: 'agy', label: 'Antigravity',          // 统一 id（config/agents.mjs），/^[a-z][a-z0-9-]{1,15}$/
//   // —— 读侧（第 2 期，签名不变）——
//   live(ctx, scope?) → run[]                      同步
//                                                  run.step（可省）= gen.collabStep：{ kind, text, at, act?, obj? }——用 collab/step.mjs 的
//                                                    recordStep(gen, kind, text, key, { act, obj }) 记（act ∈ shell|edit|read|search|view|plan|other，
//                                                    obj = 命令 / 文件名 / 检索词，不带动词，≤120 字）
//                                                  run.need（可省）= { kind, text, obj?, tool? }：obj = 待批准的命令或路径原文（≤120 字），tool = 工具名
//   projects(ctx) → [{ id, name, path, temp? }] | Promise
//   sessionCwd?(ctx, sid) → string                 同步
//   recent?(ctx, scope?) → [{ sessionId, at, outcome: 'done' | 'error', title?, cwd?, text? }]   同步、只读内存（前端落地方案 S5 ②）
//                                                  给没走会话消息通知（runtime/notices.mjs）的那几家补「最近结局」——一轮收尾（完成 / 出错；
//                                                  人自己按的停止不算）时在自己的内存里记一条：at = 收尾时刻（毫秒），text = 回复摘要或报错（内核截 240 字），
//                                                  cwd 用于归工作空间（给了就不再问 sessionCwd）。内核负责：只留 30 分钟内的、此刻不在跑的、
//                                                  同会话和通知撞了取较新的、算 unread、标题去信封。驱动自己按会话只留最新一条、总数有上限即可。
//                                                  记下一条后要让在跑表重算：发一个 WATCHED 里的总线事件（如 dimensio.run），
//                                                  或调 collab/step.mjs 的 pokeCollab(ctx.key)。已走通知的几家（Claude / agy / Codex）不要再给，免得重复
//   // —— 能力（第 3 期）——
//   available?(ctx) → boolean                      同步；缺省 = ctx.agents 含它。agy：ctx.kind==='admin' && ctx.allowAgy !== false
//   caps?: { steer: bool, stop: bool, ownInbox: bool, idRe: RegExp }
//   hint?: string                                  一句话「适合派什么活」，进工具说明 / 协作说明（第 4 期补全，先留空）
//   // —— 写侧（有 spawn+deliver+state 三样才算「能当派活目标」）——
//   state(ctx, sid) → 'working' | 'idle' | 'background' | 'gone'  同步、不发请求；抛错按 idle
//                                                  'background' = 本体这一轮说完了、后台（子代理 / 后台任务）还在跑：内核等「子会话都停下」时算它在干活，
//                                                  但不是能插话的在跑轮（投递按空闲处理）、不占「同时在跑」的名额（集成修补 E1）
//                                                  从 'background' 变回空闲时，驱动调内核的 familyAgentSettled(ctx, agent, sid)（同步、不抛、幂等），
//                                                  让等它的父会话重新判一次（审查 M1）
//   title(ctx, sid) → string                       同步，拿不到 ''
//   report(ctx, sid, max = 6000) → string | Promise<string>   最近一轮的最终回答
//   read?(ctx, sid, { limit = 20 }) → Promise<{ title, running, messages: [{ role, text }] }>
//   spawn(ctx, req) → Promise<SpawnResult>
//   deliver(ctx, sid, text, opts) → Promise<DeliverResult>
//   stop?(ctx, sid) → Promise<{ ok, wasRunning, reason? }>
//   configure?(ctx, sid, { model?, effort?, ultracode?, speed? }) → Promise<{ ok, applied?: 'live' | 'next', model?, effort?, note?, reason? }>
//                                                  可选（12-13）：不发消息改这个会话的运行设置（父会话的 configure_session，内核 session-family/control.mjs configureFor）。
//                                                  model / effort 已按这一家的 normalize 认过（auto:<档> 已落成具体的）；null = 回到默认；没给的键不改。
//                                                  ultracode / speed 只有 Claude 会给。applied：'live' = 正在跑的这一轮已经换了，'next' = 下一轮开跑时生效。
//                                                  没有这个钩子 = 这家的会话改不了（内核照实告诉调用方去那一家的页面里改）
//   normalize?(ctx, { model, effort }) → { model?, effort?, note? }   同步；认不出的丢掉，在 note 里说明
//   note?(ctx, sid, item) → Promise<{ ok, reason?, retry? }>   仅 ownInbox：把汇报 / 回执交给对方自己的收件箱（抛错或 retry:true 时内核退避重试）
//   childState?(ctx, parentSid, childSid, working)        仅 ownInbox：「你的某个外部子会话开工 / 收工了」
//   info?(ctx, ids) → Promise<{ [sid]: { title, state, report } }>   可选：批量问几个会话（linkedSessions 用；ownInbox 那家给）
//   noteState?(ctx, sid, working)                          可选：对方那边报来「它的某个会话开工 / 收工了」（dimensio 的 /agent/family/state）
//   exists?(ctx, sid) → boolean | undefined | Promise<…>   约定 ①（12-06，复核后四种）：true = 这一家确实有这个会话且属于这个身份；
//                                                  false = 没有；undefined = 这次没结论、照常往下走（如 dimensio 实例没起）；抛错 = 确认不了。
//                                                  操作层的 chat.send 点名前问它（自带 5 秒时限），问过就给 sendFor 带 existsChecked: true；
//                                                  内核 sendFor(direct) 没带 existsChecked 时自己问，只在明确回 false 时拦
//   relayText?(text) → string                         可选：一段要转给这一家的文本 → 它的转来前缀 + 措辞改写（spawn、bridge 操作 chat.send 新开会话用）
//   normalize?(ctx, { model, effort })                   见上；Claude 驱动也有（模型清单 + 自定义模型、推理档）
//   models?(ctx) → { models?: [{ id, label, efforts?: string[], default?: true }], efforts?: [{ id, label }] } | null
//                                                  可选（12-09）：可选的型号与档位（label 照厂商原名），同步、只读内存；collab.agents 原样给规划者看。拿不到的字段省略
//   autoTier?(ctx, tier) → { model, effort?, label? } | { native: true } | null
//                                                  可选（12-09）：model 写 auto:<tier>（top / hard / normal / light）时这一家的阶梯落点；
//                                                  { native: true } = 那一家自己会解析 auto:<档>（原样交过去）；null / 没有这个钩子 = 没有阶梯，
//                                                  内核按默认模型 + 按难度取的档位开（collab/models.mjs resolveAutoFor，openForeign ⑥ 在 normalize 之前调）
//   ops?: { list, search, read, send, wait, stop, pending, answer, overview }   原 agentOps，签名不变
// }
// spawn / deliver 的入参与返回形状、同步异步与出错约定见设计文档《全agent协作-第3期落地方案》1.1–1.2。
// spawn 的 req 另带 depth（12-06，层数协议）：要开的新会话在 bridge 看来的层数（父会话层数 + 1，≥ 2 的整数；dimensio 原样转给 harness）。
//
// gen 上的三个约定字段（驱动开轮 / 插话时维护，收尾时交给内核的 familyAgentTurnEnded）：
//   gen.family        只有内核发起的轮才有：开轮时原样挂 spawn 的 req.family / deliver 的 opts.family（{ origin, calls }）。
//                     用户自己发起的轮一律没有——别在插话时给它补一个，内核靠「有没有 gen.family」判这一轮是不是用户在聊。
//   gen.familyTouched Set：这一轮里插进来过消息的会话（deliver 插话成功时把 opts.from 并进来）。
//   gen.familyCalls   Set：这一轮里插进来的消息带的调用号（deliver 插话成功时把 opts.family.calls 并进来），收尾时内核据此结案、发回执。
//   gen.userTouched   真人在这一轮中途插过话时为 true。
//   自动续跑的轮（agy 后台唤醒 / 被动轮、Codex 认领的续跑）挂 { origin: { kind: 'auto' } }（不带 from）：内核在 familyAgentTurnEnded 里
//   接上这个会话上一轮内核挂的 family（from / calls），照「父会话派的」收尾；认出是真人排的消息就去掉 family、按真人发话（familyAgentTurnStart user）。
// 驱动的 caps.steer === true 才会被内核当成「在跑时能插话」（在跑插入、插话不受连续上限扣）；没声明的按不会插话处理。
//
// Claude 驱动在核心里（collab/claude-driver.mjs 导入即登记）；其余由各扩展入口导出 collab: { <agent id>: driver }，
// 经 modules/registry.mjs 的 moduleCollabDrivers() 收上来。
// 老的 registerFamilyAgent 垫片（legacyWrite 表）在 agy / Codex 迁到驱动写侧后删掉了（集成修补 E4）。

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

// —— 第 3 期：写侧 ——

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
