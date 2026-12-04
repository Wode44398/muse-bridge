// 更新日志的查询（/api/app/changelog 与 agent 操作 app.changelog 共用）：搜索、分页、按月份汇总、数一数比某一版新的有几版。
// 列表本身只读（config/changelog.mjs），这里不缓存过滤结果：六百来条，逐条比一次字符串比维护缓存便宜。
import { CHANGELOG } from '../config/changelog.mjs';

export const CHANGELOG_PAGE = 60;
const MAX_LIMIT = 200;
const clampInt = (v, lo, hi, dflt) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};

// 标题、正文按子串；版本号按前缀（「9.8」= 9.80～9.89，带不带 v 都行），versionCode 要整个对上
export function matchRelease(e, ql) {
  if (!ql) return true;
  const ver = ql.replace(/^v/, '');
  return e.title.toLowerCase().includes(ql) || e.notes.toLowerCase().includes(ql)
    || (/^\d+(\.\d*)?$/.test(ver) && (e.name.startsWith(ver) || String(e.code) === ver));
}

export function queryChangelog({ q = '', offset = 0, limit = CHANGELOG_PAGE, since = 0 } = {}, list = CHANGELOG) {
  const ql = String(q || '').trim().toLowerCase();
  const items = ql ? list.filter((e) => matchRelease(e, ql)) : list;
  const off = clampInt(offset, 0, items.length, 0);
  const lim = clampInt(limit, 0, MAX_LIMIT, CHANGELOG_PAGE);
  // 按月份汇总（电脑上右边那一列按月跳）：first 是这个月第一条在过滤结果里的位置，前端据此往下翻页到那里
  // 每天几版（按天分组的标题上写着）：分页取的时候前端只看得到一部分，自己数不准
  const months = [], days = {};
  items.forEach((e, i) => {
    const k = e.date.slice(0, 7), last = months[months.length - 1];
    if (last && last.k === k) last.n++; else months.push({ k, n: 1, first: i });
    days[e.date] = (days[e.date] || 0) + 1;
  });
  const s = clampInt(since, 0, Number.MAX_SAFE_INTEGER, 0);
  const head = list[0], tail = list[list.length - 1];
  return {
    total: items.length, offset: off, items: items.slice(off, off + lim), months, days,
    latest: head ? { code: head.code, name: head.name } : null,
    oldest: tail ? { code: tail.code, name: tail.name, date: tail.date } : null,
    // since 不给（0）时不数：前端第一次打开、还没有「上次看过哪一版」时不该把全部都算成新的
    newer: s ? list.filter((e) => e.code > s).length : 0,
  };
}
