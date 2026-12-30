// 会话协作的 HTTP 接口（运行时在 session-family.ts）。
//   前端：GET  /api/family                侧栏挂子会话、未读数、在干活的 Claude 子会话
//         GET  /api/family/related/:id    一个会话的相关会话（父 / 子 / 兄弟，含 Claude 那边的）
//   bridge（同机、带令牌直连，modules/dimensio/server/routes/harness.mjs 的 familyCall）：
//         POST /api/family/spawn | deliver | state | info
//         POST /api/family/gone     bridge 那边的一个会话删了 { id, agent }：从这边的会话树里摘掉（只认这边表里标着 bridge 那一侧的子会话）
//         POST /api/family/stop     第 3 期：bridge 那边的父会话停下它开的 dimensio 子会话这一轮 { sid } → { ok, wasRunning }
//         POST /api/family/configure 老 bridge 用：改一个 dimensio 会话之后的轮用的模型 / 推理强度 { sid, model?, effort? }（null = 回到默认）
//                                   → { ok, applied:"next", provider, model, effort, running, note }（父会话的 configure_session、bridge 操作 chat.configure）
//         POST /api/family/manage   管一个 dimensio 会话 { sid, action, args }（bridge 的 dimensio 协作驱动，见 session-manage.ts inboundManage）：
//                                   settings | configure { patch } | pending | read { limit } | rename | archive | unarchive | delete | compact | rewind | answer。
//                                   确认（放宽、删除）已在 bridge 那边做过，这里只执行；失败 409 + { ok:false, code, error }
//         POST /api/family/config   第 3 期：bridge 推来的协作配置 { agents, spaces }（harness 起来时自己也拉一次，见 collab-config.ts）
//         POST /api/family/own-keys  成员实例：服主开关了「成员使用自己的 API Key」{ open }（tenant.ts ownKeysClosed，当场生效）
//         POST /api/family/routine | routine-status   定时任务用 dimensio 跑（routine-runs.ts）
// bridge 那几条要求请求头 x-dimensio-family-call: 1——bridge 的反代转发浏览器请求时会把这个头剥掉，所以只有 bridge 服务端自己发得出来：
// 浏览器里的页面（同样带着令牌经反代进来）冒充不了「Claude 会话发来的消息」。
// 第 3 期起这几条的回复都带 collabV: 2：bridge 据此知道这个 harness 认回执与「用户插手」通报（老 harness 不带，bridge 就先不送这两样）。
import type { Express, Request, Response } from "express";
import { applyCollabConfig, familyView, inboundConfigure, inboundDeliver, inboundGone, inboundInfo, inboundSpawn, inboundState, inboundStop, relatedSessions } from "./session-family.ts";
import { routineStatus, startRoutine } from "./routine-runs.ts";
import { inboundManage } from "./session-manage.ts";
import { setOwnKeysOpen } from "./tenant.ts";

export const FAMILY_CALL_HEADER = "x-dimensio-family-call";
// 不认识阶段通知的旧收件箱会把它当成最终回报。
export const COLLAB_V = 3;
const ID_RE = /^[A-Za-z0-9_-]{8,100}$/;
const str = (v: unknown, n: number) => String(v ?? "").slice(0, n);

function fromBridge(req: Request, res: Response): boolean {
  if (req.get(FAMILY_CALL_HEADER) === "1") return true;
  res.status(403).json({ ok: false, error: "only bridge itself may call this" });
  return false;
}

export function registerFamilyRoutes(app: Express): void {
  app.get("/api/family", (_req, res) => {
    res.json(familyView());
  });

  app.get("/api/family/related/:id", async (req, res) => {
    const id = String(req.params.id);
    if (!ID_RE.test(id)) {
      res.status(400).json({ error: "bad session id" });
      return;
    }
    res.json(await relatedSessions(id, { reports: true }));
  });

  app.post("/api/family/spawn", async (req, res) => {
    if (!fromBridge(req, res)) return;
    const b = req.body ?? {};
    const r = await inboundSpawn({
      parent: str(b.parent, 100),
      parentTitle: str(b.parentTitle, 120),
      parentName: str(b.parentName, 40),
      title: str(b.title, 60),
      prompt: str(b.prompt, 32_000),
      background: str(b.background, 32_000),
      ...(b.project ? { project: str(b.project, 300) } : {}),
      ...(b.model ? { model: str(b.model, 120) } : {}),
      ...(b.name ? { name: str(b.name, 24) } : {}),
      ...(b.parentAgent ? { parentAgent: str(b.parentAgent, 16) } : {}),
      ...(b.effort ? { effort: str(b.effort, 20) } : {}),
      ...(b.call ? { call: str(b.call, 20) } : {}),
      ...(b.cwd ? { cwd: str(b.cwd, 1000) } : {}),
      ...(Number.isInteger(b.depth) ? { depth: Number(b.depth) } : {}),
    });
    if (!r.ok) {
      res.status(r.code === "refused" ? 403 : r.code === "bad" ? 400 : 409).json({ ok: false, code: r.code, error: r.reason, collabV: COLLAB_V });
      return;
    }
    res.json({ ...r, collabV: COLLAB_V });
  });

  app.post("/api/family/deliver", async (req, res) => {
    if (!fromBridge(req, res)) return;
    const b = req.body ?? {};
    const r = await inboundDeliver({
      from: str(b.from, 100),
      fromName: str(b.fromName, 40),
      fromTitle: str(b.fromTitle, 120),
      to: str(b.to, 100),
      kind: b.kind === "note" ? "note" : "message",
      text: str(b.text, 20_000),
      status: str(b.status, 20),
      ...(b.waitId ? { waitId: str(b.waitId, 64), group: str(b.group, 20) } : {}),
      ...(b.fromAgent ? { fromAgent: str(b.fromAgent, 16) } : {}),
      ...(b.call ? { call: str(b.call, 20) } : {}),
      ...(b.receipt === true ? { receipt: true } : {}),
      ...(b.notice === true ? { notice: true } : {}),
      ...(b.driver === "user" ? { driver: "user" } : {}),
      // 第 4 期：看板摘要块（规划者收的汇报才有；≤ 2000 字，超了在 inboundDeliver 里当没给）
      ...(typeof b.board === "string" && b.board ? { board: str(b.board, 4000) } : {}),
    });
    if (!r.ok) {
      res.status(409).json({ ok: false, error: r.reason, collabV: COLLAB_V });
      return;
    }
    res.json({ ...r, collabV: COLLAB_V });
  });

  app.post("/api/family/state", (req, res) => {
    if (!fromBridge(req, res)) return;
    const b = req.body ?? {};
    res.json({ ok: inboundState({ sid: str(b.sid, 100), working: b.working === true }), collabV: COLLAB_V });
  });

  app.post("/api/family/gone", (req, res) => {
    if (!fromBridge(req, res)) return;
    const id = str(req.body?.id, 100);
    res.json({ ok: ID_RE.test(id) && inboundGone(id), collabV: COLLAB_V });
  });

  app.post("/api/family/stop", (req, res) => {
    if (!fromBridge(req, res)) return;
    const r = inboundStop({ sid: str(req.body?.sid, 100) });
    if (!r.ok) {
      res.status(409).json({ ok: false, error: r.reason, collabV: COLLAB_V });
      return;
    }
    res.json({ ...r, collabV: COLLAB_V });
  });

  // model / effort：没带 = 不动；null 或 "" = 回到默认；其余原样交给 configureSession 认（认不出 409 + 原因，什么都不改）
  app.post("/api/family/configure", async (req, res) => {
    if (!fromBridge(req, res)) return;
    const b = req.body ?? {};
    const opt = (k: "model" | "effort", n: number) => (!(k in b) ? {} : { [k]: b[k] === null || b[k] === "" ? null : str(b[k], n) });
    const r = await inboundConfigure({ sid: str(b.sid, 100), ...opt("model", 120), ...opt("effort", 20) });
    if (!r.ok) {
      res.status(409).json({ ok: false, error: r.reason, collabV: COLLAB_V });
      return;
    }
    res.json({ ...r, collabV: COLLAB_V });
  });

  app.post("/api/family/manage", async (req, res) => {
    if (!fromBridge(req, res)) return;
    const b = req.body ?? {};
    const sid = str(b.sid, 100);
    const action = str(b.action, 40).trim();
    const args = b.args && typeof b.args === "object" && !Array.isArray(b.args) ? (b.args as Record<string, unknown>) : {};
    try {
      const r = await inboundManage(sid, action, args);
      if (r.ok !== true) {
        res.status(409).json({ ...r, ok: false, error: String(r.reason ?? "没做成"), collabV: COLLAB_V });
        return;
      }
      res.json({ ...r, collabV: COLLAB_V });
    } catch (e) {
      res.status(500).json({ ok: false, code: "failed", error: (e as Error).message, collabV: COLLAB_V });
    }
  });

  // 拉不到时 harness 自己每 5 分钟兜底拉一次；推来的形状不对 400、缓存不动
  app.post("/api/family/config", (req, res) => {
    if (!fromBridge(req, res)) return;
    const ok = applyCollabConfig(req.body);
    res.status(ok ? 200 : 400).json(ok ? { ok: true, collabV: COLLAB_V } : { ok: false, error: "bad config", collabV: COLLAB_V });
  });

  app.post("/api/family/own-keys", (req, res) => {
    if (!fromBridge(req, res)) return;
    setOwnKeysOpen(req.body?.open !== false);
    res.json({ ok: true });
  });

  app.post("/api/family/info", async (req, res) => {
    if (!fromBridge(req, res)) return;
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map((x: unknown) => str(x, 100)).filter((x: string) => ID_RE.test(x)) : [];
    res.json({ ok: true, sessions: await inboundInfo(ids), collabV: COLLAB_V });
  });

  // 定时任务（bridge 的 Routines，routine-runs.ts）：开 / 续一个会话起一轮，再按 runId 等结局。拒收是 200 + { ok:false, code }，
  // bridge 按 code 判（busy = 接着用的会话正在跑，这次跳过；gone = 那个会话没了，改开新的）。
  app.post("/api/family/routine", async (req, res) => {
    if (!fromBridge(req, res)) return;
    const b = req.body ?? {};
    const c = b.config && typeof b.config === "object" ? b.config : {};
    const conf: Record<string, string> = {};
    for (const k of ["provider", "model", "thinking", "workspace", "permissionMode"]) if (typeof c[k] === "string" && c[k].trim()) conf[k] = str(c[k], 1000);
    try {
      res.json(await startRoutine({
        ...(b.sessionId ? { sessionId: str(b.sessionId, 100) } : {}),
        title: str(b.title, 120),
        prompt: str(b.prompt, 60_000),
        config: conf,
      }));
    } catch (e) {
      res.status(500).json({ ok: false, code: "start", error: (e as Error).message });
    }
  });

  app.post("/api/family/routine-status", async (req, res) => {
    if (!fromBridge(req, res)) return;
    const b = req.body ?? {};
    try {
      res.json(await routineStatus(str(b.id, 100), str(b.runId, 100), Number(b.waitMs) || 0));
    } catch (e) {
      res.status(500).json({ ok: false, code: "status", error: (e as Error).message });
    }
  });
}
