// 把接口回的全文排成图和全文共用的一列：固定添加、正文、程序自带的附加说明、Bridge 说明、附加内容、CLAUDE.md 与记忆，先后就是发出去的先后。
// 说明段开关一按就变（分段原文手上都有），正文与附加内容以接口回的为准。
import { SECTIONS, sectionUsable } from '../../../../../src/runtime/claude-prompt/sections.mjs';

const CLAUDE = { list: SECTIONS, usable: sectionUsable };
/** 各章的先后，多数家按这个；不一样的在产品对象里给 order */
export const ORDER = ['fix', 'body', 'given', 'notes', 'mine', 'local'];
const KIND = ['append', 'file', 'md', 'mem'];
/** CLAUDE.md 与记忆是项目里的文件，不是这套预设写的：单独一章、单独一种来源 */
const roomOf = (kind) => (kind === 'md' || kind === 'mem' ? { part: 'local', src: 'local' } : { part: 'mine', src: 'custom' });

/** 这一段说明现在带不带：开着，而且这套预设的工具范围用得上。dir 是这一家的分段目录 */
export const noteUsable = (id, s, dir = CLAUDE) => { const d = dir.list.find((x) => x.id === id); return !d || dir.usable(d, s); };
export const noteOn = (id, s, dir = CLAUDE) => !s.off.includes(id) && noteUsable(id, s, dir);

/** 附加内容、CLAUDE.md 与记忆里的一段叫什么 id：图、全文、设置行靠它对上 */
export const mineId = (x) => (x.kind === 'file' ? 'f:' + x.path : x.kind === 'md' ? 'md:' + (x.path || x.scope || '') : x.kind);

/**
 * @param {any} view /preview 的回包 @param {any} s 眼下这套预设（含还没存完的改动）
 * @param {{ note(id: string): string, mine(x: any): string, fix: string, body: string, edit: string }} name 各段的名字
 * @param {any[]} [ghosts] 上一次的附加内容、CLAUDE.md 与记忆：这次没有的留一项关着的，图上收成没有，不是突然不见
 * @param {{ dir?: { list: any[], usable(d: any, s: any): boolean }, loose?: boolean, order?: string[], fixSrc?: string }} [o] fixSrc 固定添加的那一块是谁加的；loose：目录里没有的段（没有开关，官方的、Bridge 的都有）也列出来，否则合计比实际发出去的少
 */
export function compose(view, s, name, ghosts = [], { dir = CLAUDE, loose = false, order = ORDER, fixSrc = 'official' } = {}) {
  const body = view.segs.filter((x) => x.kind === 'body'), sum = (L) => L.reduce((n, x) => n + x.tokens, 0);
  const own = body.filter((x) => x.src === 'custom'), given = body.filter((x) => x.src !== 'custom'), whole = !given.length && own.length > 0;
  const known = new Set(view.sections.map((x) => x.id)), rest = new Map();
  // 同一个 id 可能分几处发出去（例如多代理有两段）：合成一项，图、全文、设置行都按 id 认
  if (loose) for (const x of view.segs) {
    if (x.kind !== 'section' || known.has(x.id)) continue;
    const had = rest.get(x.id);
    if (had) { had.tok += x.tokens; had.text += '\n\n' + x.text; }
    else rest.set(x.id, { id: x.id, ...(x.src === 'official' ? { part: 'given', src: 'official' } : { part: 'notes', src: 'bridge' }), group: '', label: name.note(x.id), text: x.text, tok: x.tokens, on: true, loose: true });
  }
  const out = [
    ...(view.fixed.text ? [{ id: 'fix', part: 'fix', src: fixSrc, label: name.fix, text: view.fixed.text, tok: view.fixed.tokens, on: true }] : []),
    // 微调时图上分两块：官方原文与改动；全文里仍是连着的一篇，按 pieces 标出改过的句子
    { id: 'body', part: 'body', src: whole ? 'custom' : 'official', label: name.body, text: body.map((x) => x.text).join(''), pieces: body, tok: whole ? sum(own) : sum(given), all: sum(body), on: sum(body) > 0 },
    { id: 'edit', part: 'body', src: 'custom', label: name.edit, text: '', tok: whole ? 0 : sum(own), on: !whole && sum(own) > 0, chart: true },
    ...view.sections.map((x) => ({ id: x.id, ...(x.group === 'official' ? { part: 'given', src: 'official' } : { part: 'notes', src: 'bridge' }), group: x.group, label: name.note(x.id), text: x.text, tok: x.tokens, on: noteOn(x.id, s, dir) && !!x.text, phoneOnly: !!x.phoneOnly, varies: !!x.varies })),
    ...rest.values(),
  ];
  const mine = new Map();
  for (const x of view.segs) {
    if (!KIND.includes(x.kind)) continue;
    const id = mineId(x), had = mine.get(id);
    if (had) { had.tok += x.tokens; had.text += '\n\n' + x.text; had.files.push(x); } else mine.set(id, { id, ...roomOf(x.kind), kind: x.kind, native: !!x.native, label: name.mine(x), path: x.path || '', scope: x.scope || '', note: x.note || '', text: x.text, tok: x.tokens, on: true, files: [x] });
  }
  for (const g of ghosts) if (!mine.has(g.id)) mine.set(g.id, { ...g, tok: 0, text: '', note: '', files: [], on: false });
  return [...out, ...[...mine.values()].sort((a, b) => KIND.indexOf(a.kind) - KIND.indexOf(b.kind))].sort((a, b) => order.indexOf(a.part) - order.indexOf(b.part));
}

export const total = (L, f = () => true) => L.reduce((n, x) => n + (x.on && f(x) ? x.tok : 0), 0);
/** 图上整条代表多长：关掉的说明与缩短的正文也算在内，看得见省了多少 @param {number} official 官方正文多长，不知道就给 0 */
export function full(L, official) {
  const b = L.find((x) => x.id === 'body');
  return L.reduce((n, x) => n + (x.part === 'notes' || x.part === 'given' ? x.tok : x.part === 'body' ? 0 : x.on ? x.tok : 0), 0) + Math.max(official, b?.all ?? 0);
}
