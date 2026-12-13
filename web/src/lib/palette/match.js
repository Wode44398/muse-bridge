// i18n-ignore-file（拼音表、分词与句式规则里的中文是数据，不是界面文字）
// 命令面板的匹配：一个算法同时管原字、拼音全拼、拼音首字母、半个音节、英文跳字。
//
// 把标题拆成一个个字，查询拆成一个个字母，从左到右对：标题里的每个字要么跳过，要么「吃掉」查询里的一段——
//   原字（外 吃 外）、整段拼音（外 吃 wai）、首字母（外 吃 w，zh / ch / sh 算两个字母的首字母）、
//   查询末尾没打完的半个音节（观 吃 gu）、英文和数字逐个字母。
// 每种吃法有分，连着吃、吃在词头加分，中间跳过扣分；动态规划取总分最高的那条对法，同时得到命中了哪几个字（界面加粗用）。
// 空格把查询分成几个词：每个词都得对上（标题、副标题、关键词里任一处），分数相加。
//
// 纯函数，不碰界面，node:test 直接测。
import { readings, isHan } from './pinyin.js';

const SEP = /[\s\-_/\\.·:：,，、()（）「」《》'"“”<>|+]/;
const isUp = (c) => c >= 'A' && c <= 'Z';
const isLow = (c) => c >= 'a' && c <= 'z';
const MAX = 72;   // 只对标题的前 72 个字
// 中文没有空格，词头靠浏览器自带的分词（Intl.Segmenter，词典分词）：「月尘壁纸」里「壁」是词头，「面板重做」里「板」不是。
// 没有分词的环境退回「每个汉字都算词头」（宽一些，不会漏）。
let seg = null;
try { seg = new Intl.Segmenter('zh-Hans-CN', { granularity: 'word' }); } catch { seg = null; }
function wordStarts(text) {
  if (!seg) return null;
  const at = new Set();
  for (const w of seg.segment(text)) at.add(w.index);
  return at;
}

/** 预处理一段文字（建索引时做一次）。 */
export function prep(text) {
  const chars = Array.from(String(text || '')).slice(0, MAX);
  const n = chars.length;
  const lc = new Array(n), py = new Array(n), sep = new Array(n), ws = new Array(n);
  const starts = wordStarts(chars.join(''));
  let off = 0;
  for (let i = 0; i < n; i++) {
    const c = chars[i];
    lc[i] = c.toLowerCase();
    py[i] = isHan(c) ? readings(c) : null;
    sep[i] = SEP.test(c);
    const p = i ? chars[i - 1] : '';
    ws[i] = !i || SEP.test(p) || (isUp(c) && isLow(p)) || (isHan(c) !== isHan(p)) || (/\d/.test(c) !== /\d/.test(p)) || (isHan(c) && (starts ? starts.has(off) : true));
    off += c.length;
  }
  return { text: chars.join(''), chars, lc, py, sep, ws, n };
}

const G_CHAR = 10, G_HAN = 13, G_FULL = 10, G_PART = 7.5, G_INIT = 6.5, G_LOOSE = 4.5;
const B_ADJ = 5, B_WS = 4, P_GAP = 1.6, P_GAP_IN = 0.8, P_SKIPWORD = 4, P_LEAD = 0.35, NEG = -1e9;

/** 一个词（小写、无空格）对一段预处理过的文字。回 { score, idx }，对不上回 null。 */
export function fuzzy(q, P) {
  const m = q.length, n = P.n;
  if (!m || !n) return null;
  // memo[adj][i][j]
  const memo = [new Float64Array((n + 1) * (m + 1)).fill(NaN), new Float64Array((n + 1) * (m + 1)).fill(NaN)];
  const pick = [new Int16Array((n + 1) * (m + 1)), new Int16Array((n + 1) * (m + 1))];   // 0 = 跳过，k>0 = 吃掉 k 个字母

  function opts(i, j, adj, out) {
    out.length = 0;
    const c = P.lc[i], qc = q[j];
    const near = adj || P.ws[i];
    if (c === qc) out.push(1, isHan(P.chars[i]) ? G_HAN : (near ? G_CHAR : G_LOOSE));
    const rs = P.py[i];
    if (rs) for (const p of rs) {
      const L = p.length;
      if (q.startsWith(p, j)) out.push(L, G_FULL + L * 0.4);
      // 首字母：要么落在词头，要么紧接着上一个命中的字（「bz」对「壁纸」，不对「面板|重做」里的「板重」）
      if (p[0] === qc && near) {
        out.push(1, G_INIT);
        if (L > 2 && p[1] === 'h' && q[j + 1] === 'h') out.push(2, G_INIT + 0.6);
        // 查询末尾没打完的半个音节
        const rest = m - j;
        if (rest > 1 && rest < L && p.startsWith(q.slice(j))) out.push(rest, G_PART);
      }
    }
    return out;
  }

  const buf = [];
  function best(i, j, adj) {
    if (j === m) return 0;
    if (i === n) return NEG;
    const at = i * (m + 1) + j;
    const mm = memo[adj];
    if (!Number.isNaN(mm[at])) return mm[at];
    // 跳过这个字：分隔符不算断开、不扣分
    let r, pk = 0;
    if (P.sep[i]) r = best(i + 1, j, adj);
    // 词中间的英文字母跳过得便宜些（cdx → Codex）；匹配到一半整个跳过一个词头，说明是跨词硬凑，多扣
    else r = best(i + 1, j, 0) - (j === 0 ? P_LEAD : (P.py[i] ? P_GAP : P_GAP_IN) + (P.ws[i] ? P_SKIPWORD : 0));
    const o = opts(i, j, adj, buf).slice();
    for (let x = 0; x < o.length; x += 2) {
      const k = o[x];
      const tail = best(i + 1, j + k, 1);
      if (tail <= NEG / 2) continue;
      const s = o[x + 1] + (adj ? B_ADJ : 0) + (P.ws[i] ? B_WS : 0) + tail;
      if (s > r) { r = s; pk = k; }
    }
    mm[at] = r; pick[adj][at] = pk;
    return r;
  }

  const score = best(0, 0, 0);
  if (score <= NEG / 2) return null;
  // 太散的对法不要：平均每个字母至少要拿到这么多分
  if (score / m < 4.2) return null;
  const idx = [];
  let i = 0, j = 0, adj = 0;
  while (j < m && i < n) {
    const k = pick[adj][i * (m + 1) + j];
    if (k > 0) { idx.push(i); j += k; adj = 1; } else if (!P.sep[i]) adj = 0;
    i++;
  }
  return { score, idx };
}

/** 整句查询 → 词（小写）。 */
export const terms = (query) => String(query || '').toLowerCase().split(/\s+/).filter(Boolean);

/**
 * 一条候选对整句查询。item：{ P: prep(标题), S?: prep(副标题), K?: [prep(关键词)…] }
 * 回 { score, idx（标题里命中的字）, via: 'title' | 'sub' | 'keys' }，有一个词对不上就回 null。
 */
export function matchItem(ts, item) {
  if (!ts.length) return { score: 0, idx: [], via: 'title' };
  let total = 0, via = 'keys';
  const hit = new Set();
  for (const t of ts) {
    let bestS = NEG, bestIdx = null, bestVia = '';
    const a = fuzzy(t, item.P);
    if (a) { bestS = a.score; bestIdx = a.idx; bestVia = 'title'; }
    if (item.S) { const b = fuzzy(t, item.S); if (b && b.score * 0.6 > bestS) { bestS = b.score * 0.6; bestIdx = null; bestVia = 'sub'; } }
    if (item.K) for (const k of item.K) { const c = fuzzy(t, k); if (c && c.score * 0.55 > bestS) { bestS = c.score * 0.55; bestIdx = null; bestVia = 'keys'; } }
    if (bestS <= NEG / 2) return null;
    total += bestS;
    if (bestIdx) for (const i of bestIdx) hit.add(i);
    if (bestVia === 'title') via = 'title'; else if (bestVia === 'sub' && via !== 'title') via = 'sub';
  }
  const idx = [...hit].sort((x, y) => x - y);
  // 命中的字占标题越多越好；整句就是标题开头再加一点
  total += 18 * (idx.length / Math.max(4, item.P.n));
  const whole = ts.join(' ');
  if (item.P.lc.join('').startsWith(whole)) total += 14;
  return { score: total, idx, via };
}

/** 命中的字 → 连续区间 [[from, to)…]，界面加粗用。 */
export function ranges(idx) {
  const out = [];
  for (const i of idx) { const last = out[out.length - 1]; if (last && last[1] === i) last[1] = i + 1; else out.push([i, i + 1]); }
  return out;
}

/** 标题按命中区间切成段：[{ t, on }]。 */
export function segments(text, idx) {
  const chars = Array.from(String(text || ''));
  if (!idx || !idx.length) return [{ t: chars.join(''), on: false }];
  const out = [];
  let at = 0;
  for (const [a, b] of ranges(idx)) {
    if (a > at) out.push({ t: chars.slice(at, a).join(''), on: false });
    out.push({ t: chars.slice(a, b).join(''), on: true });
    at = b;
  }
  if (at < chars.length) out.push({ t: chars.slice(at).join(''), on: false });
  return out;
}

/** 正文里找一个词（原字，不走拼音）→ 前后各留一点的摘要段 [{ t, on }]，找不到回 null。 */
export function snippet(body, ts, span = 16) {
  const low = String(body || '').toLowerCase();
  for (const t of ts) {
    if (t.length < 2 && !isHan(t)) continue;
    const at = low.indexOf(t);
    if (at < 0) continue;
    const a = Math.max(0, at - span), b = Math.min(body.length, at + t.length + span * 2);
    return [
      { t: (a ? '…' : '') + body.slice(a, at), on: false },
      { t: body.slice(at, at + t.length), on: true },
      { t: body.slice(at + t.length, b) + (b < body.length ? '…' : ''), on: false },
    ];
  }
  return null;
}
