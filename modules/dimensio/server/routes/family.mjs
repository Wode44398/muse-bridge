// 会话协作的同机接口（dimensio harness → bridge，harness/server/session-family.ts 的 familyBridge.call）：
//   POST /agent/family/spawn   dimensio 会话开一个 bridge 这边的会话（agent 缺省 claude；第 3 期起也能是 agy / codex …）
//   POST /agent/family/send    dimensio 会话给 bridge 这边的会话发消息 / 子会话（dimensio）给父会话汇报 / 回执 / 「用户插手」通报
//   POST /agent/family/state   dimensio 子会话（父会话在 bridge 这边的）开工 / 收工
//   POST /agent/family/info    问几个 bridge 这边会话的标题 / 状态 / 最新回答（只答跟 dimensio 会话有父子关系或调用往来的）
//   POST /agent/family/gone    { id }：dimensio 的一个会话删了，把它从这边的会话树里清掉（只认会话树或调用台账里标着 dimensio 的那些 id）
//   POST /agent/family/config  第 3 期：harness 起来时（之后每 5 分钟）拉协作配置 { v, agents, spaces }（../collab.mjs dimensioCollabConfig）
//   POST /agent/family/manage     dimensio 会话管 bridge 这边的一个会话 { from, to, action, args?, settings?, model?, effort?, confirmed?, cwd? }
//                                 （harness/server/session-manage.ts）：action = info / configure / stop / read / 驱动实现的操作（rename、delete、answer …）。
//                                 目标按内核的规矩认（targetOf：会话树、调用号、工作组、协作空间、<agent>:<id> 任意会话），执行在内核
//                                 runtime/session-family/manage.mjs。放宽权限、不可撤回的操作内核要用户点头：没带 confirmed:true 时回
//                                 { ok:false, code:'declined', confirm:{ question, detail } }，harness 在它那边弹卡，用户同意了带 confirmed:true 重发。
//                                 回复带 text（内核按 dimensio 的工具名渲染好的结果文案，harness 原样给模型看）
//   POST /agent/family/configure  老 harness 用：改模型 / 推理强度 { from, to, model?, effort?, cwd? }（null = 回到默认）
//   POST /agent/family/stop       老 harness 用：停下这一轮 { from, to, cwd? }
//                                 （这两条和 manage 同一套目标规矩，只是不收别的设置、不弹确认）
// 鉴权 = 同机实例凭据（核心 agent-api/instance-auth.mjs instanceCaller）：只认本机直连；管理员实例的主机密钥 → 管理员，
// 成员实例的按人令牌 → 他本人——碰得到的只有这个身份自己的会话（父子台账、会话都按身份分）。只给 dimensio 实例
//（按人令牌里签着 agent；主机密钥看它自报的 X-Bridge-Agent）。开 Claude 会话要这个身份有 Claude；开别家由内核按那一家的驱动判。
// 运行时在核心 runtime/session-family.mjs（spawnFromForeign / deliverFromForeign / foreignState / foreignInfo）。
import { instanceCaller } from '@bridge/core/agent-api/instance-auth.mjs';
import { readBody } from '@bridge/core/runtime/body.mjs';
import { spawnFromForeign, deliverFromForeign, foreignState, foreignInfo, configureFor, stopFor, inFamily, agentOf, sessionGone } from '@bridge/core/runtime/session-family.mjs';
import { manageFromDimensio } from './family-manage.mjs';
import { spawnTargets } from '@bridge/core/collab/drivers.mjs';
import { CLAUDE_MODELS } from '@bridge/core/config/capabilities.mjs';
import { isCustomModelId } from '@bridge/core/runtime/claude-providers.mjs';
import { dimensioCollabConfig, dimensioCollabDriver, noteHarnessCollabV } from '../collab.mjs';
import { claudeDriver } from '@bridge/core/collab/claude-driver.mjs';
import { tierOf } from '@bridge/core/collab/models.mjs';

const bearer = (req) => { const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || ''); return m ? m[1].trim() : ''; };
const reply = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
const str = (v, n) => String(v ?? '').slice(0, n);
const claudeModelOk = (m) => typeof m === 'string' && m.length <= 120 && (CLAUDE_MODELS.has(m) || isCustomModelId(m));
const AGENT_RE = /^[a-z][a-z0-9-]{1,15}$/;
const OPS = ['spawn', 'send', 'state', 'info', 'config', 'configure', 'stop', 'manage', 'gone'];
export const FAMILY_PATHS = OPS.map((op) => '/agent/family/' + op);

// 开别家时那一家挂载新会话要一阵子：harness 那边要拿到会话 id 才登记父子关系、才认得它的汇报，所以不收 pending——
// 交给内核 openForeign 的 waitFinal 等最终结果（一个计时方：最多 120 秒，harness 那边的请求时限是 150 秒）。
// 内核回了「没开成」之后才晚到的会话，内核按取消处理（停掉、不登记，见 session-family.mjs openForeign）。
// 层数协议：b.depth = 发起会话在 harness 看来的层数（1–64 的整数，其余当没给），内核和自己算的取大。
/** 老测试钩子（兼容）：等最终结果的时限改由内核的 _setOpenForeignTimes 管。 */
export async function _setPendingWait({ waitMs = null } = {}) {
  const { _setOpenForeignTimes } = await import('@bridge/core/runtime/session-family.mjs');
  _setOpenForeignTimes({ waitFinal: waitMs });
}
const depthOfBody = (v) => (Number.isInteger(v) && v >= 1 && v <= 64 ? v : 0);

export async function handleFamily(op, req, res) {
  const who = instanceCaller(req, bearer(req));
  if (!who) return reply(res, who === null ? 403 : 401, { ok: false, error: who === null ? 'forbidden' : 'unauthorized' });
  if (who.instance !== 'dimensio') return reply(res, 403, { ok: false, error: '会话协作接口只给 dimensio 实例' });
  if (!who.ctx) return reply(res, 403, { ok: false, error: '这个账号没有 Claude' });
  let b;
  try { b = JSON.parse((await readBody(req, 256 * 1024)) || '{}'); } catch { return reply(res, 400, { ok: false, error: 'bad json' }); }
  if (!b || typeof b !== 'object') b = {};
  // 来拉配置的 harness 是认第 3 期协议的那一版（老版本没有这个请求）
  if (op === 'config') {
    try { noteHarnessCollabV(who.ctx.key, 2); } catch {}
    try { return reply(res, 200, { ok: true, ...dimensioCollabConfig(who.ctx) }); }
    catch (e) { return reply(res, 500, { ok: false, error: String((e && e.message) || e) }); }
  }
  // 删了的是 dimensio 自己的会话，清的是这个身份自己的表，和他此刻有没有 Claude 无关：Claude 被收回之后也要清得掉
  if (op === 'gone') {
    const id = str(b.id, 100);
    try {
      // 规划者先删的话，组员的链接已经跟着没了，只剩工作组记录与调用台账还认得它，也要清
      if (!inFamily(who.ctx, id, 'dimensio') && agentOf(who.ctx, id) !== 'dimensio') return reply(res, 200, { ok: false, error: '会话树里没有这个 dimensio 会话' });
      // 先按收工记一笔：父会话在等「子会话都停下」的，别再等一个已经删了的
      dimensioCollabDriver.noteState(who.ctx, id, false);
      foreignState(who.ctx, { sid: id, working: false });
      sessionGone(who.ctx, id, { agent: 'dimensio' });
      return reply(res, 200, { ok: true });
    } catch (e) { return reply(res, 500, { ok: false, error: String((e && e.message) || e) }); }
  }
  const target = AGENT_RE.test(String(b.agent || '')) ? String(b.agent) : 'claude';
  // 开 Claude 会话、以及原来那几条（给 Claude 会话发消息、报状态、问情况）要这个身份有 Claude；开别家由内核按那一家的驱动判能不能用
  if (!who.ctx.allowClaude && !(op === 'spawn' && target !== 'claude') && !(op !== 'spawn' && anyOtherAgent(who.ctx))) {
    return reply(res, 403, { ok: false, error: '这个账号没有 Claude' });
  }
  try {
    if (op === 'spawn') {
      // 12-09：开 Claude 时 model 写 auto:<档> → 按 Claude 驱动的 normalize 落（Claude 调用策略的阶梯；没开就默认模型 + 按难度取的档位），
      // 说明随回复的 note 带回去（harness 拼进工具结果）
      const cAuto = target === 'claude' && tierOf(b.model) ? claudeDriver.normalize(who.ctx, { model: str(b.model, 120), effort: b.effort ? str(b.effort, 20) : undefined }) : null;
      const r = await spawnFromForeign(who.ctx, who.identity, {
        parent: str(b.parent, 100), parentTitle: str(b.parentTitle, 120), parentName: str(b.parentName, 40),
        title: str(b.title, 60), prompt: str(b.prompt, 32_000), background: str(b.background, 32_000),
        ...(b.project ? { project: str(b.project, 300) } : {}), ...(b.name ? { name: str(b.name, 24) } : {}),
        // dimensio 给的模型：开 Claude 时只认 Claude 认得的 id（白名单 / 自定义模型），认不出就按默认模型开（和 agy 的会话工具同一口径）；
        // 开别家原样交给内核，由那一家驱动的 normalize 认
        ...(cAuto ? (cAuto.model ? { model: cAuto.model } : {})
          : target === 'claude' ? (claudeModelOk(b.model) ? { model: str(b.model, 120) } : {}) : (b.model ? { model: str(b.model, 120) } : {})),
        ...(target !== 'claude' ? { agent: target } : {}),
        ...(cAuto ? (cAuto.effort ? { effort: cAuto.effort } : {}) : b.effort ? { effort: str(b.effort, 20) } : {}),
        ...(b.cwd ? { cwd: str(b.cwd, 1000) } : {}),
        ...(depthOfBody(b.depth) ? { depth: depthOfBody(b.depth) } : {}),
        waitFinal: true,
      });
      return reply(res, 200, r.ok ? { ...r, ...(cAuto && cAuto.note && !r.note ? { note: cAuto.note } : {}) } : { ok: false, code: r.code, error: r.reason });
    }
    if (op === 'send') {
      const r = await deliverFromForeign(who.ctx, who.identity, {
        from: str(b.from, 100), fromName: str(b.fromName, 40), fromTitle: str(b.fromTitle, 120), to: str(b.to, 100),
        kind: b.kind === 'note' ? 'note' : 'message', text: str(b.text, 20_000), status: str(b.status, 20),
        // 第 3 期：回执带上它回的是哪一次调用；「用户插手」通报 / 用户插过手的汇报
        ...(b.call ? { call: str(b.call, 20) } : {}),
        ...(b.notice === true ? { notice: true } : {}),
        ...(b.driver === 'user' ? { driver: 'user' } : {}),
        // 12-06：只结案（那条消息这一轮处理掉了、不另发回执）。协作配置带 settle 时 harness 才发（../collab.mjs dimensioCollabConfig）
        ...(b.settle === true && b.kind === 'note' ? { settle: true, ...(b.cover === 'report' ? { cover: 'report' } : {}) } : {}),
      });
      return reply(res, 200, r.ok ? r : { ok: false, error: r.reason });
    }
    if (op === 'state') return reply(res, 200, { ok: foreignState(who.ctx, { sid: str(b.sid, 100), working: b.working === true }) });
    if (op === 'manage') return reply(res, 200, await manageFromDimensio(who.ctx, b));
    if (op === 'configure' || op === 'stop') {
      // 目标按内核 targetOf 认（同 manage）：同一身份的 dimensio 实例本来就能经 bridge 操作管这个账号下的任意会话
      const from = str(b.from, 100), to = str(b.to, 200);
      if (!from || !to) return reply(res, 200, { ok: false, error: '要给 from（发起的 dimensio 会话）和 to（目标会话）' });
      const caller = { agent: 'dimensio', sid: from, cwd: b.cwd ? str(b.cwd, 1000) : '' };
      if (op === 'stop') {
        const r = await stopFor(who.ctx, caller, { to });
        return reply(res, 200, r.ok ? r : { ok: false, error: r.reason });
      }
      // model / effort：没带 = 不动；null 或 '' = 回到默认；其余是目标那一家自己的写法（auto:<档> 由内核按那一家的阶梯落）
      const opt = (k, n) => (!Object.prototype.hasOwnProperty.call(b, k) ? {} : { [k]: b[k] === null || b[k] === '' ? null : str(b[k], n) });
      const r = await configureFor(who.ctx, caller, { to, ...opt('model', 120), ...opt('effort', 20) });
      return reply(res, 200, r.ok ? r : { ok: false, error: r.reason });
    }
    if (op === 'info') return reply(res, 200, { ok: true, sessions: await foreignInfo(who.ctx, Array.isArray(b.ids) ? b.ids.map((x) => str(x, 100)) : []) });
    return reply(res, 404, { ok: false, error: 'unknown op' });
  } catch (e) {
    return reply(res, 500, { ok: false, error: String((e && e.message) || e) });
  }
}

// 这个身份除了 Claude 还有没有别的 bridge 这边的 agent 能和 dimensio 往来（没有 Claude 的成员也能经它们协作）
function anyOtherAgent(ctx) {
  try { return spawnTargets(ctx).some((d) => d && d.agent !== 'claude' && d.agent !== 'dimensio'); } catch { return false; }
}

export function registerFamilyRoutes(router) {
  for (const op of OPS) router.on('POST', '/agent/family/' + op, (req, res) => handleFamily(op, req, res));
}
