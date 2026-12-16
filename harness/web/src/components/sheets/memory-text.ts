// 记忆面板的文案表：类型 / 可信度 / 状态的中文名、条目问题码的人话、服务端英文校验原文的翻译；
// 还有四类 / 字形 / 经历的名字与短日期、「多久以前」（memory-viz.ts 要给服务端测试直接 import，碰不了翻译层，文案都放这里）。
// 列表行与展开的详情共用（纯函数，不碰 DOM）。
import type { MemoryMeta } from "../../lib/api.ts";
import { isEn, locale, t, tc, tr } from "../../lib/i18n.ts";
import type { Glyph, Lane, MemoryHistoryWhy } from "./memory-viz.ts";

export const TYPE_LABEL: Record<MemoryMeta["type"], string> = { user: t("偏好"), feedback: t("做法"), project: t("项目"), reference: t("参考") };
export const CONF_LABEL: Record<MemoryMeta["confidence"], string> = {
  user_confirmed: t("你已确认"),
  verified: t("已验证"),
  observed: t("观察到"),
  inferred: t("推测"),
};
export const STATUS_LABEL: Record<MemoryMeta["status"], string> = {
  proposed: t("待确认"),
  active: t("生效中"),
  stale: t("已失效"),
  superseded: t("已被替代"),
  rejected: t("已驳回"),
};

// 四类（统计卡 / 分组标题 / 空组提示），归类口径见 memory-viz.ts 的 laneOf
export const LANE_TEXT: Record<Lane, { label: string; empty: string }> = {
  proposed: { label: t("待确认"), empty: t("暂无待确认的记忆") },
  held: { label: t("已隔离"), empty: t("暂无已隔离的记忆") },
  active: { label: t("生效"), empty: t("暂无生效的记忆") },
  retired: { label: t("已退场"), empty: t("暂无已退场的记忆") },
};
export const GLYPH_TEXT: Record<Glyph, string> = {
  proposed: t("待确认"),
  held: t("已隔离"),
  active: t("生效中"),
  stale: t("已失效"),
  superseded: t("已被替代"),
  rejected: t("已驳回"),
};
// 经历（每一份旧版是怎么来的）：是事件名不是按钮——「改写 / 删除 / 驳回 / 撤销驳回」在英文里走名词语境，别和按钮上的动词撞
export const HISTORY_TEXT: Record<MemoryHistoryWhy, string> = {
  overwrite: tc("名词", "改写"),
  delete: tc("名词", "删除"),
  retire: t("退场"),
  superseded: t("被替代"),
  reject: tc("名词", "驳回"),
  restore: tc("名词", "撤销驳回"),
};

// 条目自带的问题码（issues[]）→ 人话；认不出的原样给；unverified-legacy-metadata 不给人看
const ISSUE_TEXT: Array<[RegExp, (m: RegExpMatchArray) => string]> = [
  [/^missing-why$/, () => t("缺「Why:」")],
  [/^missing-how-to-apply$/, () => t("缺「How to apply:」")],
  [/^expired$/, () => t("已过期")],
  [/^missing-anchor:(.+)$/, (m) => t("挂靠文件不存在：{path}", { path: m[1] })],
  [/^invalid-anchor:(.+)$/, (m) => t("挂靠路径无效：{path}", { path: m[1] })],
  [/^active-topic-conflict:(.+)$/, (m) => t("同一主题存在多条生效记忆：{ids}", { ids: m[1] })],
  [/^sensitive-content$/, () => t("疑似含密钥（正文已隐藏）")],
  [/^missing-evidence$/, () => t("缺证据")],
  [/^missing-verification-time$/, () => t("缺验证时间")],
  [/^active-but-inferred$/, () => t("仅为推测，却标记为生效")],
  [/^legacy-schema$/, () => t("旧格式")],
  [/^missing-topic$/, () => t("缺主题")],
  [/^missing-description$/, () => t("缺说明")],
  [/^injection-pattern$/, () => t("疑似提示注入：模型仅可见标题，全文仅你可见")],
  [/^external-session$/, () => t("写入该记忆的会话读取过网页等外部内容，需你确认后生效")],
];
export function issueText(issue: string): string {
  for (const [re, say] of ISSUE_TEXT) {
    const m = issue.match(re);
    if (m) return say(m);
  }
  return issue === "unverified-legacy-metadata" ? "" : issue;
}
// 列表上的「⚠ n」按过滤掉隐藏项之后的条数算
export const issuesOf = (m: MemoryMeta): string[] => (m.issues ?? []).map(issueText).filter(Boolean);

export function fmtDate(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : iso;
}

export const originText = (m: MemoryMeta): string =>
  m.origin === "user"
    ? t("由你写入")
    : m.origin === "model"
      ? m.attended === false ? t("由模型写入（无人值守）") : t("由模型写入")
      : m.origin === "dream"
        ? m.status === "active" ? t("整理时依据你的原话生效") : m.declaredStatus === "stale" ? t("整理时退场") : t("整理时已修改")
        : "";

// 离线整理的复核意见：只在「这一版看过」时算数（reviewedAt ≥ updated）
export type ReviewVerdict = NonNullable<MemoryMeta["reviewVerdict"]>;
export const REVIEW_TEXT: Record<ReviewVerdict, string> = {
  supported: t("对照原对话：成立"),
  unclear: t("对照原对话：无法判断"),
  contradicted: t("对照原对话：不成立"),
};
export function reviewOf(m: MemoryMeta): { verdict: ReviewVerdict; note: string; at: string } | null {
  if (!m.reviewedAt || !m.reviewVerdict || m.reviewedAt < (m.updated || "")) return null;
  return { verdict: m.reviewVerdict, note: m.reviewNote ?? "", at: m.reviewedAt };
}
// 「待确认」里整理过、对照原对话成立的：面板给一键全部确认
export const confirmable = (m: MemoryMeta): boolean => m.declaredStatus === "proposed" && reviewOf(m)?.verdict === "supported" && !(m.issues ?? []).includes("injection-pattern");

// 复核意见里服务端附的固定说明（memory-dream.ts，英文）→ 人话；模型写的那句理由原样留着（提示词要它用你说话的语言）
const WHY_NOT: Array<[RegExp, (m: RegExpMatchArray) => string]> = [
  [/^quote not found in what the user typed$/, () => t("原对话中未找到引用的原话")],
  [/^no quote$/, () => t("未摘录你的原话")],
  [/^this workspace's prompt budget is full$/, () => t("此项目加入提示的记忆已达上限")],
  [/^another active note covers topic \S+ \((.+)\)$/, (m) => t("同一主题已有生效的「{ids}」", { ids: m[1] })],
  [/^session \S+ was not among the conversations shown$/, () => t("引用的对话不是此记忆的原对话")],
  [/^only preferences and working rules take effect on your words$/, () => t("仅偏好与做法可依据原话直接生效，项目与环境相关的事实需由你确认")],
];
const whyNot = (s: string): string => {
  for (const [re, say] of WHY_NOT) {
    const m = s.match(re);
    if (m) return say(m);
  }
  return tr(s);
};
export function reviewNoteText(note: string): string {
  let m = note.match(/^(.*) \(left as is: confirmed by the user — the dream only comments on it\)$/s);
  if (m) return t("{reason}（已由你确认，整理仅提供意见，不作修改）", { reason: m[1] });
  m = note.match(/^(.*) \(left in place: its source conversation is only a guess\)$/s);
  if (m) return t("{reason}（未退场：原对话仅按写入时间推测，不作为依据）", { reason: m[1] });
  m = note.match(/^(.*) \(not promoted: (.+)\)$/s);
  if (m) return t("{reason}（未生效：{why}）", { reason: m[1], why: whyNot(m[2]) });
  m = note.match(/^(.*) \(absorbed ([a-z0-9-, ]+)\)$/s);
  if (m) return t("{reason}（已合并 {ids}）", { reason: m[1], ids: m[2] });
  m = note.match(/^merged into ([a-z0-9-]+): (.*)$/s);
  if (m) return t("已合并到「{id}」：{reason}", { id: m[1], reason: m[2] });
  m = note.match(/^seen in (\d+) sessions(?: \(not promoted: (.+)\))?$/);
  if (m) return m[2] ? t("已在 {n} 个对话中出现（未生效：{why}）", { n: m[1], why: whyNot(m[2]) }) : t("已在 {n} 个对话中出现", { n: m[1] });
  if (note === "the dream gave no decision for this note") return t("整理时模型未对此记忆给出结论");
  return note;
}

// ── 短日期与「多久以前」 ────────────────────────────────────────────────────────────
const DAY = 86_400_000;
const msOf = (iso?: string) => {
  const v = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(v) ? v : NaN;
};

// 短日期：今年「9/28」、往年「2025/9/28」；英文按界面语言写月名（Sep 28 / Sep 28, 2025）
export function fmtShortDate(iso?: string, now = Date.now()): string {
  const ts = msOf(iso);
  if (!Number.isFinite(ts)) return "";
  const d = new Date(ts);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  if (isEn()) {
    const opts: Intl.DateTimeFormatOptions = sameYear ? { month: "short", day: "numeric" } : { year: "numeric", month: "short", day: "numeric" };
    return new Intl.DateTimeFormat(locale(), opts).format(d);
  }
  const md = `${d.getMonth() + 1}/${d.getDate()}`;
  return sameYear ? md : `${d.getFullYear()}/${md}`;
}

// 多久以前（按天粗分）：今天 / 昨天 / n 天前（两周内）/ n 周前（两个月内）/ n 个月前（一年内）/ 更早给短日期。
// 只给档位与数：英文里它总嵌在句中（Updated today、most recently 3 days ago），大小写与语序跟着整句走，
// 所以文案由调用处按整句各取一键（MemoryOverview 的「最近 …」、MemoryDetail 的「召回 … 次，最近 …」）。
// n = 天 / 周 / 月数；date 只在 k = "date" 时有值（一年以上给短日期）
export type Ago = { k: "today" | "yesterday" | "days" | "weeks" | "months" | "date"; n: number; date: string };
export function agoOf(iso?: string, now = Date.now()): Ago | null {
  const ts = msOf(iso);
  if (!Number.isFinite(ts)) return null;
  const days = Math.floor((now - ts) / DAY);
  if (days <= 0) return { k: "today", n: 0, date: "" };
  if (days === 1) return { k: "yesterday", n: 1, date: "" };
  if (days < 14) return { k: "days", n: days, date: "" };
  if (days < 60) return { k: "weeks", n: Math.round(days / 7), date: "" };
  if (days < 365) return { k: "months", n: Math.round(days / 30.44), date: "" };
  return { k: "date", n: days, date: fmtShortDate(iso, now) };
}

// K9：写成 active、但因为注入特征 / 外部内容会话被扣成待确认的，也归「待确认」——那是在等你拍板
export type MemoryGroup = "proposed" | "active" | "other";
export const groupOf = (m: MemoryMeta): MemoryGroup =>
  m.declaredStatus === "proposed" || m.status === "proposed" ? "proposed" : m.status === "active" ? "active" : "other";

// 服务端的校验原文是英文：常见的几条说成人话，认不出的原样给
const PROBLEM_TEXT: Array<[RegExp, (m: RegExpMatchArray) => string]> = [
  [/must include a Why: section/, () => t("需包含「Why:」段落，说明原因")],
  [/must include a How to apply: section/, () => t("需包含「How to apply:」段落，说明今后的做法")],
  [/cannot already be expired/, () => t("已过期，请移除或修改到期时间")],
  [/anchor does not exist: (.+)$/, (m) => t("挂靠文件已不存在：{path}", { path: m[1] })],
  [/credential or private key/, () => t("内容中疑似包含密钥，请仅记录存放位置，不要记录密钥值")],
  [/needs a one-sentence description/, () => t("需填写一句话说明")],
  [/needs a title/, () => t("需填写标题")],
  [/needs content/, () => t("正文不能为空")],
];
export function explain(error: string): string[] {
  const parts = /problems, fix them all in one retry: (.*)$/.exec(error)?.[1]?.split(/;\s*\(\d+\)\s*/) ?? [error];
  return parts
    .map((p) => p.replace(/^\(\d+\)\s*/, "").trim())
    .filter(Boolean)
    .map((p) => {
      for (const [re, say] of PROBLEM_TEXT) {
        const m = p.match(re);
        if (m) return say(m);
      }
      return tr(p); // 认不出的：英文校验原文原样；服务端的中文报错（工作空间不对之类）走字典
    });
}
