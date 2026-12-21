// 几条发版请求合成一版：标题、说明（中英各一份）。纯函数，不碰文件。

const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
export const TITLE_MAX = 30;
const TITLE_EN_MAX = 90;

const mark = (i) => (i < CIRCLED.length ? CIRCLED[i] : `(${i + 1})`);
const trimTail = (s) => String(s).trim().replace(/[\s；;，,。.、]+$/u, '').trim();

// 英文说明里 (2) 这种括号数字也可能是正文，只有从 (1) 起连续编号才当分点
function itemMarks(s) {
  const circled = [...s.matchAll(/[①-⑳]/g)];
  if (circled.length) return circled;
  const paren = [...s.matchAll(/\((\d{1,2})\)/g)];
  if (!paren.length || paren.some((m, i) => Number(m[1]) !== i + 1)) return [];
  return paren;
}

// 一条说明拆成分点：已经写了 ①②③（或英文的 (1)(2)）就按它拆，没写就是一整点。
// 第一个编号前面的引子并进第一点，免得重新编号后引子悬空。
export function splitItems(notes) {
  const s = String(notes || '').replace(/\s+/g, ' ').trim();
  if (!s) return [];
  const marks = itemMarks(s);
  if (!marks.length) return [trimTail(s)].filter(Boolean);
  const items = [];
  for (let i = 0; i < marks.length; i++) {
    const from = marks[i].index + marks[i][0].length;
    const to = i + 1 < marks.length ? marks[i + 1].index : s.length;
    const it = trimTail(s.slice(from, to));
    if (it) items.push(it);
  }
  const lead = trimTail(s.slice(0, marks[0].index)).replace(/[：:]$/, '').trim();
  if (lead && items.length) items[0] = `${lead}：${items[0]}`;
  else if (lead) items.push(lead);
  return items;
}

export function mergeNotes(list, { sep = '；', end = '。' } = {}) {
  const notes = list.map((n) => String(n || '').trim()).filter(Boolean);
  if (notes.length <= 1) return notes[0] || '';
  const items = notes.flatMap(splitItems);
  return items.map((it, i) => `${mark(i)} ${it}`).join(sep) + end;
}

// 标题的主干：第一个逗号 / 冒号 / 括号之前那一段（够长才截，免得只剩两三个字）
export function titleHead(title) {
  const t = trimTail(title);
  const k = t.search(/[，,：:；;（(]/);
  return k >= 4 ? t.slice(0, k).trim() : t;
}

// 多条的标题仍是一句二三十字的话：能并列就并列，放不下就「第一条的主干等 N 项更新」
export function mergeTitle(titles) {
  const ts = titles.map(trimTail).filter(Boolean);
  if (ts.length <= 1) return { title: ts[0] || '', how: 'single' };
  const joined = ts.join('、');
  if (joined.length <= TITLE_MAX) return { title: joined, how: 'joined' };
  const heads = ts.map(titleHead).join('、');
  if (heads.length <= TITLE_MAX) return { title: heads, how: 'heads' };
  const suffix = `等 ${ts.length} 项更新`;
  let first = titleHead(ts[0]);
  const room = TITLE_MAX - suffix.length;
  if (first.length > room) first = first.slice(0, Math.max(4, room - 1)) + '…';
  return { title: first + suffix, how: 'summary' };
}

function mergeTitleEn(titles, how) {
  const ts = titles.map(trimTail);
  if (ts.length === 1) return ts[0];
  const joined = ts.join('; ');
  if (how !== 'summary' && joined.length <= TITLE_EN_MAX) return joined;
  const more = ts.length - 1;
  return `${ts[0]} and ${more} more update${more > 1 ? 's' : ''}`;
}

// tickets: [{ title, notes, titleEn?, notesEn? }]，按登记先后排好。
// 英文只有每条都带了才合：缺一条就整版不写译文（半份译文和中文对不上，界面会显示错的英文）。
export function mergeTickets(tickets) {
  if (!tickets.length) throw new Error('没有要合并的请求');
  const warnings = [];
  const { title, how } = mergeTitle(tickets.map((t) => t.title));
  const notes = mergeNotes(tickets.map((t) => t.notes));
  let titleEn = null, notesEn = null;
  const allTitleEn = tickets.every((t) => t.titleEn), allNotesEn = tickets.every((t) => t.notesEn);
  if (allTitleEn) titleEn = mergeTitleEn(tickets.map((t) => t.titleEn), how);
  else if (tickets.some((t) => t.titleEn)) warnings.push('有的请求没带英文标题，这一版不写英文标题');
  if (allNotesEn) notesEn = mergeNotes(tickets.map((t) => t.notesEn), { sep: '; ', end: '.' });
  else if (tickets.some((t) => t.notesEn)) warnings.push('有的请求没带英文说明，这一版不写英文说明');
  if (tickets.length === 1) {
    titleEn = tickets[0].titleEn || null;
    notesEn = tickets[0].notesEn || null;
  }
  return { title, notes, titleEn, notesEn, warnings };
}
