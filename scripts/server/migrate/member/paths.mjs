// 路径换算：成员在原来服务器上的位置 → 搬过去之后的位置。字符串里怎么认路径沿用 src/users-migrate.mjs（账号整机搬家用的同一份）。
import { realpathSync } from 'node:fs';
import { encodeCwd, makeRewriter } from '../../../../src/users-migrate.mjs';

export { encodeCwd };

const trim = p => String(p).replace(/[\\/]+$/, '');
const fold = (p, win) => { const s = trim(p).replace(/\\/g, '/'); return win ? s.toLowerCase() : s; };
export const under = (p, base, win) => { const a = fold(p, win), b = fold(base, win); return a === b || a.startsWith(b + '/'); };

/**
 * pairs：[[旧位置, 新位置], …]；越具体的先换，换过的已经是新系统的写法，后面的碰不到它。
 * win：旧位置是不是 Windows（大小写不分）。renames：[[旧文件名, 新文件名], …]，名字太长、换了名的那几个
 */
export function mapper(pairs, { win = process.platform === 'win32', renames = [], disk = true } = {}) {
  const list = pairs.filter(([a, b]) => a && b).map(([a, b]) => ({ from: trim(a), to: b, rw: makeRewriter(a, b), end: new RegExp(trim(a).split(/[\\/]+/).map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]+') + '(?=[，。；：、！？）】》」』”’])', win ? 'gi' : 'g') })).sort((a, b) => b.from.length - a.from.length);
  renames = renames.toSorted((a, b) => b[0].length - a[0].length);   // 长的先换：短名字可能正好是长名字的一截
  // 旧位置编码成的会话目录名（Claude 把路径里的符号都换成 -），正文里也会出现
  const slugs = list.map(m => ({ to: encodeCwd(m.to), re: new RegExp('(?<![A-Za-z0-9])' + encodeCwd(m.from).replace(/-/g, '\\-') + '(?![A-Za-z0-9])', 'gi') }));
  // 先粗筛：不含这些字样的不用细看。套在别的位置里面的不用单列，外面那层的名字一定会出现
  const outer = list.filter(m => !list.some(o => o !== m && o.from.length < m.from.length && under(m.from, o.from, win)));
  const probes = [...new Set(outer.flatMap(m => { const last = m.from.split(/[\\/]+/).pop().toLowerCase(); return [last, encodeCwd(last).toLowerCase()]; }))].filter(p => p.length > 1);
  const hot = s => { const low = s.toLowerCase(); return probes.some(p => low.includes(p)) || renames.some(([a]) => s.includes(a)); };

  // Windows 不分大小写，记下来的路径常和磁盘上的写法不一致（有的干脆整条转成小写），到了 Linux 就成了另一个目录。先照磁盘上的写法改正
  const seen = new Map();
  function written(p) {
    if (!win || !disk || p.length > 1024 || /[\r\n\t]/.test(p)) return p;
    const hit = list.find(m => under(p, m.from, win)); if (!hit) return p;
    if (seen.has(p)) return seen.get(p);
    let out = p;
    try { const real = realpathSync.native(p), base = realpathSync.native(hit.from); if (under(real, base, win)) out = hit.from + real.slice(trim(base).length); } catch {}
    if (seen.size < 50000) seen.set(p, out);
    return out;
  }
  function str(s) {
    if (typeof s !== 'string' || !s || !hot(s)) return s;
    let t = written(s);
    for (const m of list) t = m.rw.str(t);
    // 后面紧跟中文标点的，上面那份规则认不出是路径结尾
    for (const m of list) t = t.replace(m.end, m.to);
    for (const m of slugs) t = t.replace(m.re, m.to);
    for (const [a, b] of renames) if (t.includes(a)) t = t.split(a).join(b);
    return t;
  }
  function value(v) {
    if (typeof v === 'string') return str(v);
    if (Array.isArray(v)) return v.map(value);
    if (!v || typeof v !== 'object') return v;
    if (SIGNED.has(v.type) || SIGNED.has(v.t) || typeof v.signature === 'string') return v;
    const out = {};
    for (const [k, x] of Object.entries(v)) out[str(k)] = value(x);
    return out;
  }
  /** 单独一条路径。不在旧位置里的回 '' */
  const path = p => (typeof p === 'string' && list.some(m => under(p, m.from, win)) ? str(p) : '');
  /** 会话目录名：<旧位置编码>-<后面的> → 新的。不是从这几个位置来的回 '' */
  const slug = name => { for (const m of list) { const a = encodeCwd(m.from), cut = name.slice(0, a.length); if ((win ? cut.toLowerCase() === a.toLowerCase() : cut === a) && (name.length === a.length || name[a.length] === '-')) return encodeCwd(m.to) + name.slice(a.length); } return ''; };
  return { str, value, path, slug, hot };
}
// 思考内容带签名，改一个字续聊就会被拒。Claude 用 type 标，dimensio 用 t 标
const SIGNED = new Set(['thinking', 'redacted_thinking']);

// Windows 按字符算文件名（255 个），Linux 按字节算：一个汉字三字节，八十多个汉字的名字就放不下
const LIMIT = 255, MARK = 8, bytes = s => Buffer.byteLength(s);
export function fitName(name, hash) {
  if (bytes(name) <= LIMIT) return name;
  const dot = name.lastIndexOf('.'), ext = dot > 0 && bytes(name.slice(dot)) <= 20 ? name.slice(dot) : '', tail = '~' + hash.slice(0, MARK) + ext;
  const stem = [...name.slice(0, name.length - ext.length)];
  let room = LIMIT - bytes(tail), n = 0;
  while (n < stem.length && bytes(stem[n]) <= room) room -= bytes(stem[n++]);
  return stem.slice(0, n).join('') + tail;
}
