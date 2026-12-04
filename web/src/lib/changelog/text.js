// 更新日志的显示：按天的标题、正文去掉开头重复的标题、收着时那两行从哪开始、展开后 ①②③ 拆条、搜索命中高亮。
import { locale, t } from '../i18n.js';

const ymd = (d) => String(d || '').split('-').map(Number);
const iso = (dt) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
const WEEK = () => [t('周日'), t('周一'), t('周二'), t('周三'), t('周四'), t('周五'), t('周六')];

// 今天 · 12月4日 / 昨天 · 12月3日 / 12月2日 周三（不是今年的带上年份）
export function dayLabel(date, now = new Date()) {
  const [y, m, d] = ymd(date);
  if (!y) return date;
  const today = iso(now), yest = iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  const md = y === now.getFullYear() ? t('{m}月{d}日', { m, d }) : t('{y}年{m}月{d}日', { y, m, d });
  if (date === today) return t('今天 · {md}', { md });
  if (date === yest) return t('昨天 · {md}', { md });
  return t('{md} {week}', { md, week: WEEK()[new Date(y, m - 1, d).getDay()] });
}
export const fullDate = (date) => { const [y, m, d] = ymd(date); return y ? t('{y}年{m}月{d}日', { y, m, d }) : date; };
// 月份名交给浏览器的本地化：中文「12月 / 2025年12月」，英文「Dec / Dec 2025」
export const monthLabel = (k) => {
  const [y, m] = ymd(k);
  return new Date(y, m - 1, 1).toLocaleDateString(locale(), y === new Date().getFullYear() ? { month: 'short' } : { year: 'numeric', month: 'short' });
};

// 以前的说明没有单独的标题，标题是从说明开头那一句取的（到冒号、句号或分号）：显示正文时把这一截去掉，别念两遍
export function bodyOf(title, notes) {
  const n = String(notes || '');
  if (title && n.startsWith(title)) {
    const rest = n.slice(title.length);
    if (/^[：:。；]/.test(rest)) return rest.slice(1).trim() || n;
  }
  return n;
}

// 收着时显示的那两行：搜索命中在正文靠后时从命中处前面一点开始，让高亮露出来
export function summaryOf(body, q, title = '') {
  const ql = String(q || '').trim().toLowerCase();
  if (!ql || title.toLowerCase().includes(ql)) return body;
  const i = body.toLowerCase().indexOf(ql);
  return i < 34 ? body : '…' + body.slice(Math.max(0, i - 16));
}

// 展开后：①②③ 分点拆成一条一条（[{ n:'①', text }]，开头没编号的那段 n 为空）
export function paragraphs(body) {
  return String(body || '').split(/(?=[①-⑳])/).map((s) => s.trim()).filter(Boolean).map((p) => {
    const m = /^([①-⑳])\s*([\s\S]*)$/.exec(p);
    return m ? { n: m[1], text: m[2] } : { n: '', text: p };
  });
}

// 搜索高亮：切成 [{ t, m }]，m=true 的那段包 <mark>（不拼 HTML）
export function marks(text, q) {
  const s = String(text || ''), ql = String(q || '').trim().toLowerCase();
  if (!ql) return [{ t: s, m: false }];
  const out = [], low = s.toLowerCase();
  let at = 0;
  for (let i = low.indexOf(ql); i >= 0; i = low.indexOf(ql, i + ql.length)) {
    if (i > at) out.push({ t: s.slice(at, i), m: false });
    out.push({ t: s.slice(i, i + ql.length), m: true });
    at = i + ql.length;
  }
  if (at < s.length) out.push({ t: s.slice(at), m: false });
  return out;
}
