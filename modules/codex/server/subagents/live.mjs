// 子智能体此刻在做什么。Codex 的历史接口（thread/turns/list）只给已完成的条目，正在跑的命令、正在写的那段回答
// 要靠通知自己记，中途点开一个子智能体才接得上。只记进行中的条目，完成即丢：整轮内容以 Codex 自己的历史为准。
// 每个 app-server 进程一份，只收没有 bridge 轮在接的线程（runtime/turn.mjs 的 _onThreadNotification）。

import { slimItem } from './slim.mjs';

const MAX_THREADS = 200;
const TEXT_MAX = 48 * 1024;
// 成员沙箱里的进程发什么都可能是编的：段号、条目数不设上限的话，一条通知就能把整个 bridge 的内存撑满
const MAX_PARTS = 64;
const MAX_ITEMS = 64;
const grow = (s, d) => { const v = (s || '') + d; return v.length > TEXT_MAX ? v.slice(-TEXT_MAX) : v; };
const ms = (sec) => (Number.isFinite(sec) && sec > 0 ? (sec < 1e12 ? sec * 1000 : sec) : 0);

/** 通知里的文字增量 → { itemId, field, part, delta }；不是增量回 null。 */
function deltaOf(method, p) {
  switch (method) {
    case 'item/agentMessage/delta': return { itemId: p.itemId, field: 'text', part: 0, delta: p.delta || '' };
    case 'item/reasoning/summaryTextDelta': {
      const part = Number.isInteger(p.summaryIndex) ? p.summaryIndex : 0;
      return { itemId: p.itemId, field: 'summary', part, delta: part >= 0 && part < MAX_PARTS ? p.delta || '' : '' };
    }
    case 'item/commandExecution/outputDelta': return { itemId: p.itemId, field: 'output', part: 0, delta: p.delta || '' };
    default: return null;
  }
}

function append(item, { field, part, delta }) {
  if (field === 'text') item.text = grow(item.text, delta);
  else if (field === 'output') item.aggregatedOutput = grow(item.aggregatedOutput, delta);
  else {
    const list = Array.isArray(item.summary) ? item.summary.slice() : [];
    while (list.length <= part) list.push('');
    list[part] = grow(list[part], delta);
    item.summary = list;
  }
}

export class AgentLive {
  constructor() {
    this.threads = new Map();    // threadId -> { turnId, startedAt, items: Map<itemId, item> }
    this.watchers = new Map();   // threadId -> Set<fn>
  }

  /** 收一条线程通知；归成事件后转给在看这个线程的人。 */
  note(method, params) {
    const id = params?.threadId;
    if (!id) return;
    const ev = this._apply(id, method, params);
    if (!ev) return;
    for (const fn of [...(this.watchers.get(id) || [])]) { try { fn(ev); } catch {} }
  }

  _open(id, turnId, startedAt = Date.now()) {
    const st = { turnId: turnId || '', startedAt, items: new Map() };
    this.threads.delete(id);
    this.threads.set(id, st);
    if (this.threads.size > MAX_THREADS) this.threads.delete(this.threads.keys().next().value);
    return st;
  }

  _apply(id, method, p) {
    const delta = deltaOf(method, p);
    if (delta) {
      const item = this.threads.get(id)?.items.get(delta.itemId);
      if (!delta.delta) return null;
      if (item) append(item, delta);
      return { type: 'delta', ...delta };
    }
    switch (method) {
      case 'turn/started': {
        const st = this._open(id, p.turn?.id, ms(p.turn?.startedAt) || Date.now());
        return { type: 'turn', turnId: st.turnId, startedAt: st.startedAt };
      }
      case 'item/started': {
        // 没有轮在跑也会来条目：下一层做完时，记在派它的那个闲着的线程上。不能因此算它在跑，等完成那一条就够了
        const st = this.threads.get(id);
        if (!p.item?.id || !st) return null;
        const item = slimItem(p.item);
        st.items.set(item.id, item);
        if (st.items.size > MAX_ITEMS) st.items.delete(st.items.keys().next().value);
        return { type: 'item', turnId: st.turnId, done: false, item: { ...item } };
      }
      case 'item/completed': {
        if (!p.item?.id) return null;
        const st = this.threads.get(id);
        st?.items.delete(p.item.id);
        return { type: 'item', turnId: st?.turnId || p.turnId || '', done: true, item: slimItem(p.item) };
      }
      case 'turn/completed': {
        const t = p.turn || {};
        this.threads.delete(id);
        return { type: 'turn-end', turnId: t.id || '', status: t.status || 'completed', error: t.error?.message || '', completedAt: ms(t.completedAt) || Date.now(), durationMs: t.durationMs ?? null };
      }
      case 'thread/closed':
      case 'thread/deleted': return this._drop(id);
      default: return null;
    }
  }

  _drop(id) {
    const st = this.threads.get(id);
    if (!st) return null;
    this.threads.delete(id);
    return { type: 'turn-end', turnId: st.turnId, status: 'interrupted', error: '', completedAt: Date.now(), durationMs: null };
  }

  /** 这个线程此刻的状态（拷贝）；没在跑回 null。 */
  current(id) {
    const st = this.threads.get(id);
    return st ? { turnId: st.turnId, startedAt: st.startedAt, items: [...st.items.values()].map((x) => ({ ...x })) } : null;
  }

  /** 最近开始、还没完成的那一步（列表里「正在做什么」用），不带输出。 */
  step(id) {
    const items = this.threads.get(id)?.items;
    const last = items?.size ? [...items.values()].at(-1) : null;
    if (!last) return null;
    const { aggregatedOutput, text, summary, contentItems, changes, ...rest } = last;
    return { ...rest, ...(changes ? { changes: changes.map((c) => ({ path: c.path, kind: c.kind })) } : {}) };
  }

  watch(id, fn) {
    let set = this.watchers.get(id);
    if (!set) this.watchers.set(id, (set = new Set()));
    set.add(fn);
    return () => {
      set.delete(fn);
      if (!set.size && this.watchers.get(id) === set) this.watchers.delete(id);
    };
  }

  /** 进程退出：在跑的全部按中断收尾。 */
  reset() {
    for (const id of [...this.threads.keys()]) {
      const ev = this._drop(id);
      for (const fn of [...(this.watchers.get(id) || [])]) { try { fn(ev); } catch {} }
    }
  }
}
