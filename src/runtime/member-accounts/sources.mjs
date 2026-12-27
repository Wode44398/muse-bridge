// 用量来源台账：成员的每个会话，从什么时候起花的是谁的（服主提供的 / 他自己的）。用量页据此把同一份会话记录拆成两份，
// 两份相加必然等于总数。管理员没有「谁的」之分，不记。
//
// <数据目录>/usage-sources.jsonl，一行一次变化（没变就不写）：
//   { a: agent, s: 会话, t: 毫秒, o: 's' 服主的 | 'o' 自己的, c?: 自己的哪个账号 / 服务, m?: 型号, x?: 1 }
//   · 没有 m：这个会话从 t 起主线程花的是谁的；
//   · 有 m：这个会话里这个型号的请求花的是谁的（子 agent 派到了第三方服务，和主线程可能不是一边）；
//   · x：这一段是按「用尽后改用另一边」自动换过去的。
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { userRoot } from '../../config/index.mjs';
import { parseOwnerKey } from '../principal.mjs';

const FILE = 'usage-sources.jsonl';
const books = new Map();   // 数据目录 → Map(`agent|会话` → { main: 段[], models: Map(型号 → 段[]) })

const dirOf = (who) => {
  if (who && typeof who === 'object') return who.kind === 'user' && who.dataDir ? who.dataDir : '';
  const o = parseOwnerKey(who);
  return o?.kind === 'user' ? path.join(userRoot(o.id), '.bridge') : '';
};

function put(book, r) {
  const key = r.a + '|' + r.s;
  let e = book.get(key);
  if (!e) book.set(key, (e = { main: [], models: new Map() }));
  let list = e.main;
  if (r.m) { list = e.models.get(r.m); if (!list) e.models.set(r.m, (list = [])); }
  list.push({ t: r.t, o: r.o, c: r.c || '', x: !!r.x });
}
function bookOf(dir) {
  let b = books.get(dir);
  if (b) return b;
  b = new Map();
  let text = '';
  try { text = readFileSync(path.join(dir, FILE), 'utf8'); } catch {}
  for (const line of text.split('\n')) {
    if (!line) continue;
    let r; try { r = JSON.parse(line); } catch { continue; }
    if (r && r.a && r.s && Number(r.t) > 0 && (r.o === 's' || r.o === 'o')) put(b, r);
  }
  books.set(dir, b);
  return b;
}
const lastAt = (list, ms) => { for (let i = (list?.length || 0) - 1; i >= 0; i--) if (list[i].t <= ms) return list[i]; return null; };

/**
 * 记一笔。who = 身份上下文或 owner 键；不是成员的不记。
 * @returns 这之前的那一段 { o, x }（没有 = null），调用方据此判断是不是换了边
 */
export function noteSource(who, { agent, sid, side, ref = '', model = '', auto = false, at = Date.now() }) {
  const dir = dirOf(who);
  if (!dir || !sid || (side !== 'own' && side !== 'shared')) return null;
  const book = bookOf(dir);
  const e = book.get(agent + '|' + sid);
  const list = model ? e?.models.get(model) : e?.main;
  const prev = list?.at(-1) || null;
  const o = side === 'own' ? 'o' : 's';
  // 服主的账号不写是哪一个：这份文件在成员自己的目录里
  const c = side === 'own' ? String(ref || '') : '';
  // 主线程在这之后换过边的，型号那一段要重记一次：读的时候两段里取较晚的
  const stale = model && prev && (e.main.at(-1)?.t || 0) > prev.t;
  if (prev && !stale && prev.o === o && prev.c === c && prev.x === !!auto) return prev;
  const r = { a: agent, s: String(sid), t: Math.round(at), o, ...(c ? { c } : {}), ...(model ? { m: String(model) } : {}), ...(auto ? { x: 1 } : {}) };
  put(book, r);
  try { mkdirSync(dir, { recursive: true }); appendFileSync(path.join(dir, FILE), JSON.stringify(r) + '\n', { mode: 0o600 }); }
  catch (e2) { console.error('[usage-sources] 没记上：', e2?.message || e2); }
  return prev;
}

/** 这个会话的主线程最近一次花的是谁的：{ o: 's' | 'o', x: 是不是按「用尽后改用另一边」换过去的 }，没有记录回 null。 */
export const lastSource = (who, agent, sid) => { const dir = dirOf(who); return (dir && bookOf(dir).get(agent + '|' + sid)?.main.at(-1)) || null; };

/** 这个数据目录的读法：of(agent, 会话, 型号, 毫秒) → 's' | 'o' | ''（没有记录，不猜）。只有子 agent 的请求才给型号。 */
export function sourceReader(who) {
  const dir = dirOf(who);
  if (!dir) return null;
  return (agent, sid, model, ms) => {
    const e = bookOf(dir).get(agent + '|' + sid);
    if (!e) return '';
    const main = lastAt(e.main, ms), own = model ? lastAt(e.models.get(model), ms) : null;
    const seg = own && (!main || own.t >= main.t) ? own : main;
    return seg ? seg.o : '';
  };
}

export function dropSources(who) { books.delete(dirOf(who)); }
export function _resetSourcesForTest() { books.clear(); }
