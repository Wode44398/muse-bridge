// 微调官方正文：存的是「改的时候的官方原文 + 改成了什么」，用的时候三方合并到当时的官方版上——
// 没碰过的地方跟着官方走，改过的地方留着用户的；两边都改了同一处时先用用户的，另列出来让人选。
//
// 按句比：官方正文一条常常是长长的一整行，按行比的话改半句就和同一行里别的更新撞上。
// 换行单独成段：算进句子里的话，删掉下一行会改到上一句末尾的换行数，没动过的上一句就被当成改过。
const PIECE = /\n+|[^\n]+?(?:[.!?。！？](?=[ \t])[ \t]*|(?=\n)|$)/g;
export const pieces = (s) => (String(s || '').match(PIECE) || []).filter((x) => x !== '');

const CELLS = 4_000_000;   // LCS 表格的上限：再大就把中间整段当成改过

/** a 里每一句对到 b 里的第几句（-1 = 没有）。 */
function match(a, b) {
  const to = new Int32Array(a.length).fill(-1);
  let s = 0, ea = a.length, eb = b.length;
  while (s < ea && s < eb && a[s] === b[s]) { to[s] = s; s++; }
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; to[ea] = eb; }
  const n = ea - s, m = eb - s;
  if (!n || !m || n * m > CELLS) return to;
  const w = m + 1;
  const t = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i * w + j] = a[s + i] === b[s + j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[s + i] === b[s + j]) { to[s + i] = s + j; i++; j++; } else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) i++; else j++;
  }
  return to;
}

/**
 * base = 改的时候的官方版，mine = 改成的样子，theirs = 现在的官方版。
 * → { text, segs, conflicts }
 *   segs：按顺序的 { src: 'official' | 'custom', text, was? }，was = 这里官方原来写的（删掉的句子 text 为空）；
 *   conflicts：[{ at: segs 下标, base, mine, theirs }]。
 */
export function merge(base, mine, theirs) {
  const B = pieces(base), M = pieces(mine), T = pieces(theirs);
  const bm = match(B, M), bt = match(B, T);
  const segs = [], conflicts = [];
  const push = (src, text, was) => {
    const last = segs[segs.length - 1];
    if (src === 'official') { if (!text) return; if (last && last.src === 'official') last.text += text; else segs.push({ src, text }); return; }
    segs.push({ src, text, was });
  };
  let i = 0, j = 0, k = 0;
  const flush = (ei, ej, ek) => {
    const b = B.slice(i, ei).join(''), m = M.slice(j, ej).join(''), t = T.slice(k, ek).join('');
    if (m === b || m === t) push('official', t);
    else {
      push('custom', m, t);
      if (t !== b) conflicts.push({ at: segs.length - 1, base: b, mine: m, theirs: t });
    }
  };
  // 第 x 句之前这道缝在另一版里的位置：这句或上一句还在就定得下来。缝两边各改各的不算撞上。
  const cut = (to, x) => (to[x] >= 0 ? to[x] : x > 0 && to[x - 1] >= 0 ? to[x - 1] + 1 : -1);
  for (let x = 0; x < B.length; x++) {
    const cj = cut(bm, x), ck = cut(bt, x);
    if (cj >= 0 && ck >= 0 && (x > i || cj > j || ck > k)) { flush(x, cj, ck); i = x; j = cj; k = ck; }
    if (bm[x] < 0 || bt[x] < 0) continue;
    push('official', B[x]);
    i = x + 1; j = bm[x] + 1; k = bt[x] + 1;
  }
  flush(B.length, M.length, T.length);
  return { text: segs.map((s) => s.text).join(''), segs, conflicts };
}

/** 对当前官方版合并一套微调；official 为空（截不到）时用手上那份原样。 */
export const mergeTweak = (tweak, official) => merge(tweak.base.text, tweak.text, official ? official.text : tweak.base.text);

/**
 * 选完冲突：picks[i] = 'mine' | 'theirs'（第 i 处）。返回对着新官方版的微调，选过的几处以后不再提。
 * 没选的仍是冲突（先用用户的）：预设不带记忆时，落在记忆那段里的冲突没列给用户看，不能替他定。
 * 做法：那几处的 base 留着旧官方的写法，下次合并照样撞上。
 */
export function settleTweak(tweak, official, picks = {}) {
  const r = mergeTweak(tweak, official);
  const base = r.segs.map((s) => (s.src === 'official' ? s.text : s.was));
  r.conflicts.forEach((c, n) => {
    if (picks[n] === 'theirs') r.segs[c.at].text = c.theirs;
    else if (picks[n] !== 'mine') base[c.at] = c.base;
  });
  return { base: { version: official.version, model: official.model, text: base.join('') }, text: r.segs.map((s) => s.text).join('') };
}
