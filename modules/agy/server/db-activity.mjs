// 读 agy 会话库 conversations/<id>.db 里各步骤的状态（status: 1=PENDING, 2=RUNNING, 3=DONE, 7=ERROR, 8=GENERATING, 9=WAITING）。
// 只读打开、读完即关，不占 agy 的锁。单独一个文件、只依赖 node：进沙箱的成员，这段在他的沙箱里跑（member/db-worker.mjs）。
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';

const WAITING = 9, PLANNER = 15;
const ACTIVE = new Set([1, 2, 8, WAITING]);

let sqlite;
function open(file) {
  if (sqlite === undefined) { try { sqlite = createRequire(import.meta.url)('node:sqlite'); } catch { sqlite = null; } }
  return sqlite?.DatabaseSync && existsSync(file) ? new sqlite.DatabaseSync(file, { readOnly: true }) : null;
}

/**
 * 步骤的创建时间（毫秒）；认不出回 0。metadata 是 protobuf，第 1 个字段就是 Timestamp：0a <长度> 08 <varint 秒> …
 */
function stepCreatedAt(meta) {
  if (!meta || meta[0] !== 0x0a || meta[2] !== 0x08) return 0;
  let sec = 0;
  for (let i = 3, mul = 1; i < meta.length && i < 13; i += 1, mul *= 128) {
    sec += (meta[i] & 127) * mul;
    if (!(meta[i] & 128)) return Number.isSafeInteger(sec * 1000) ? sec * 1000 : 0;
  }
  return 0;
}

/** 读不到（没有 node:sqlite、库没了、正被改写）回 null。 */
export function readActivity(file) {
  let db = null;
  try {
    db = open(file);
    if (!db) return null;
    const cols = new Set(db.prepare('PRAGMA table_info(steps)').all().map((c) => c?.name));
    const hasStepType = cols.has('step_type'), hasMeta = cols.has('metadata');
    const agg = db.prepare(
      'SELECT count(*) AS total, sum(CASE WHEN status IN (1, 2, 8, 9) THEN 1 ELSE 0 END) AS active, sum(CASE WHEN status = 9 THEN 1 ELSE 0 END) AS waiting, max(idx) AS maxIdx FROM steps',
    ).get();
    const totalSteps = Number(agg?.total) || 0, activeSteps = Number(agg?.active) || 0, waitingSteps = Number(agg?.waiting) || 0;
    const lastIdx = agg?.maxIdx != null ? Number(agg.maxIdx) : -1;
    const lastStatus = lastIdx >= 0 ? Number(db.prepare('SELECT status FROM steps WHERE idx = ?').get(lastIdx)?.status) || 0 : 0;
    const planner = hasStepType ? db.prepare('SELECT max(idx) AS maxIdx FROM steps WHERE step_type = ?').get(PLANNER)?.maxIdx : null;
    const maxPlannerIdx = planner != null ? Number(planner) : -1;
    const activeStepIdxs = [], activeTurnStepIdxs = [], waitingStepIdxs = [];
    let turnStepAt = Infinity;   // 前台在跑的步骤里最晚的创建时间；有一步认不出就整个当不知道（0）
    if (activeSteps > 0) {
      const sql = `SELECT idx, status${hasStepType ? ', step_type' : ''}${hasMeta ? ', metadata' : ''} FROM steps WHERE status IN (1, 2, 8, 9)`;
      for (const row of db.prepare(sql).all()) {
        if (row?.idx == null) continue;
        const idx = Number(row.idx), st = Number(row.status) || 0;
        activeStepIdxs.push(idx);
        if (st === WAITING) waitingStepIdxs.push(idx);
        // 转入后台运行的工具命令（run_command / schedule）在模型已继续生成后续 PLANNER_RESPONSE 收尾后
        // 仍会在 steps 表里保留 status=2(RUNNING)，其 step_type≠15 且 idx < maxPlannerIdx。
        // 必须把它与前台轮（模型生成中、最新 PLANNER_RESPONSE 之后的同步工具或 status=9 待审批步骤）区分开，
        // 否则后台监视器会把它误判成「模型正在后台自动唤醒」并永久卡在空直播态。
        if (!hasStepType || st === WAITING || Number(row.step_type) === PLANNER || maxPlannerIdx < 0 || idx >= maxPlannerIdx) {
          activeTurnStepIdxs.push(idx);
          const at = stepCreatedAt(row.metadata);
          turnStepAt = !at || !turnStepAt ? 0 : turnStepAt === Infinity ? at : Math.max(turnStepAt, at);
        }
      }
    }
    return {
      exists: true, totalSteps, activeSteps, waitingSteps, activeStepIdxs, activeTurnStepIdxs, waitingStepIdxs,
      hasActiveSteps: activeSteps > 0 || ACTIVE.has(lastStatus),
      hasRunning: activeTurnStepIdxs.length > 0 || ACTIVE.has(lastStatus),
      hasWaiting: waitingSteps > 0 || lastStatus === WAITING,
      lastIdx, lastStatus, maxPlannerIdx,
      turnStepAt: turnStepAt === Infinity ? 0 : turnStepAt,
    };
  } catch { return null; } finally { try { db?.close(); } catch {} }
}
