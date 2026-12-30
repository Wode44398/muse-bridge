// 系统提示词页的状态：选着哪一套、还没存完的改动、写到一半的正文、按它们算出来的全文。
// 一次只发一个保存（后一个要用前一个回来的 at），改动先在界面上生效，没存成就退回并写在那一行上；手写的字不退回，留着等重试。
import { untrack } from 'svelte';
import { errorText } from '../../../lib/adminUserChange.js';
import { t } from '../../../lib/i18n.js';
import { presetError, presetName } from '../../../lib/promptPresets/create.svelte.js';
import { claudeProduct } from './claude.js';
import { compose, full, total } from './segs.js';
import { fileName } from './labels.js';
import { showToast } from '../../../lib/toast.svelte.js';

const KEEP = 16;
/** 跨页面记着的东西，每一家一份：各家都有 default 这一套，混在一起会把一家的字摆到另一家去 @type {Map<string, ReturnType<typeof memory>>} */
const rooms = new Map();
function memory() {
  /** 离开以后才没存成的字：再进来时摆回那一行 @type {Record<string, { id: string, field: string, next: Record<string, unknown>, error: string }>} */
  const lost = $state({});
  return {
    lost,
    /** 上次看的是哪一套、拿哪个项目和型号预览：离开这一页再回来还是它 */
    last: { cur: 'default', cwd: '', model: '' },
    /** 算过的全文：来回切预设时先摆上，再问一遍 @type {Map<string, any>} */
    seen: new Map(),
    /** 每一项最后一次改动是哪次的：离开又回来时才分得清哪次在后 */
    owner: new Map(),
  };
}
const roomOf = (id) => { let r = rooms.get(id); if (!r) rooms.set(id, (r = memory())); return r; };

const say = (e) => (e?.body && typeof e.body === 'object' && e.body.error ? presetError(e) : errorText(e));
const FIELDS = ['body', 'text', 'tweak', 'append', 'off', 'tools', 'skills', 'md', 'mem', 'files', 'attach'];
/** 用户自己写的字：没存成时留在输入框里，也算没保存 */
const WRITTEN = ['append', 'name'];
const draftKey = (id, kind) => id + ':' + kind;
const savedText = (p, kind) => (kind === 'tweak' ? p?.tweak?.text : p?.text) ?? '';

/** @param {typeof claudeProduct} [product] 哪一家的：接口、分段目录、名称与能力都由它给 */
export function createDesk(product = claudeProduct) {
  const { assignPreset, createPreset, loadPresets, officialText, pp, previewPreset, removePreset, savePreset, settlePreset } = product.store;
  const { last, seen, owner, lost } = roomOf(product.id);
  const q = $state({ cur: last.cur, cwd: last.cwd, model: last.model, any: false, opts: {}, drafts: {}, ops: {}, want: {}, bulk: false, waiting: false, late: false, error: '', official: 0 });
  let view = $state.raw(null), of = $state(''), ghosts = [], jobs = new Map(), chain = Promise.resolve(), calm = 0, gone = false;
  /** 切来源切到第几次、自己删的是哪几套 */
  const turns = new Map(), dropped = new Map();

  const raw = $derived(pp.list.find((p) => p.id === q.cur) ?? pp.list[0]);
  const s = $derived(raw ? { ...raw, ...(q.opts[raw.id] ?? {}) } : null);
  // 微调和全部重写各有一份草稿，切到另一档时留着
  const draft = $derived(s ? q.drafts[draftKey(s.id, s.body)] ?? null : null);
  const unsaved = (d) => d.text !== savedText(pp.list.find((p) => p.id === d.id), d.kind);
  const dirty = $derived(!!draft && unsaved(draft));
  const drafts = $derived(Object.values(q.drafts).filter(unsaved));
  const stuck = $derived(Object.entries(q.ops).filter(([, o]) => o.keep && o.state === 'failed'));
  /** 和服务器上那份不同的部分：随预览带去，没存完、没保存的也看得到 */
  const patch = $derived.by(() => {
    if (!s) return {};
    const out = { ...(q.opts[s.id] ?? {}) };
    if (dirty) { if (draft.kind === 'tweak') out.tweak = { base: draft.base, text: draft.text }; else out.text = draft.text; }
    return out;
  });
  const ask = $derived(s ? { id: s.id, patch, cwd: q.cwd, model: q.model, sum: JSON.stringify([s.id, q.cwd, q.model, FIELDS.map((k) => patch[k] ?? s[k])]) } : null);

  const NAME = () => ({
    fix: t('固定添加'), body: t('正文'), edit: t('正文中的改动'), note: product.noteName,
    mine: (x) => (x.kind === 'append' ? t('追加指令') : x.kind === 'mem' ? t('记忆') : x.kind === 'md' ? product.mdName(x) : fileName(x.path)),
  });
  const dir = $derived({ list: product.sections(), usable: product.usable });
  const segs = $derived.by(() => {
    if (!view || !s) return [];
    const L = compose(view, s, NAME(), untrack(() => ghosts), { dir, loose: product.loose, order: product.order, fixSrc: product.fixSrc });
    ghosts = L.filter((x) => x.part === 'mine' || x.part === 'local');
    return L;
  });

  /** 一次换掉很多段：全文直接换好，不演每一段的收放 */
  function bulk(fn) { q.bulk = true; clearTimeout(calm); try { return fn(); } finally { calm = setTimeout(() => (q.bulk = false), 700); } }

  function show(sum, v) {
    if (of && JSON.parse(of)[0] !== JSON.parse(sum)[0]) ghosts = [];
    of = sum; view = v;
    const b = v.segs.filter((x) => x.kind === 'body');
    if (b.length && b.every((x) => x.src !== 'custom')) q.official = b.reduce((n, x) => n + x.tokens, 0);
    seen.delete(sum); seen.set(sum, v);
    if (seen.size > KEEP) seen.delete(seen.keys().next().value);
  }

  let turn = 0, ctl = null, timer = 0, soft = 0;
  async function read(a, retry = false) {
    const n = ++turn;
    ctl?.abort(); ctl = new AbortController(); clearTimeout(soft);
    q.waiting = true; soft = setTimeout(() => { if (n === turn) q.late = true; }, 600);
    try {
      const v = await previewPreset(a.id, { patch: a.patch, cwd: a.cwd || undefined, model: a.model || undefined, retry }, { signal: ctl.signal });
      if (n === turn) { q.error = ''; show(a.sum, v); }
    } catch (e) { if (n === turn) q.error = say(e); }
    finally { if (n === turn) { clearTimeout(soft); q.waiting = q.late = false; } }
  }
  /** 在组件初始化里调一次：选项、项目、型号一变就重算；写字时等停下来再算 */
  function watch() {
    let was = null;
    /** 见过的预设：开页时上次那套已经没了，直接回默认，不用提示 */
    const met = new Set();
    $effect(() => {
      if (!pp.loaded) return;
      const ids = new Set(pp.list.map((p) => p.id));
      untrack(() => {
        for (const [key, d] of Object.entries(q.drafts)) if (!ids.has(d.id)) delete q.drafts[key];
        for (const id of Object.keys(q.opts)) if (!ids.has(id)) delete q.opts[id];
        for (const key of Object.keys(q.ops)) if (!key.startsWith('assign:') && !ids.has(key.split(':')[0])) delete q.ops[key];
        if (!ids.has(q.cur)) {
          const id = q.cur; pick('default');
          if (dropped.has(id)) dropped.set(id, true); else if (met.has(id)) showToast(t('该预设已在别处删除'));
        }
        for (const id of ids) met.add(id);
      });
    });
    $effect(() => {
      if (!pp.loaded) return;
      for (const [key, x] of Object.entries(lost)) untrack(() => {
        delete lost[key];
        if (!pp.list.some((p) => p.id === x.id)) return;
        q.opts[x.id] = { ...(q.opts[x.id] ?? {}), ...x.next };
        q.ops[key] = { state: 'failed', keep: true, error: x.error, again: () => put(x.next, x.field, x.id) };
      });
    });
    $effect(() => {
      const a = ask; if (!a || !(q.model || q.any)) return;
      untrack(() => {
        if (a.sum === was?.sum) return;
        const had = seen.get(a.sum), typing = was?.id === a.id && dirty; was = a;
        if (had) bulk(() => show(a.sum, had));
        clearTimeout(timer); timer = setTimeout(() => read(a), typing ? 400 : 60);
      });
    });
    $effect(() => () => { clearTimeout(timer); clearTimeout(soft); clearTimeout(calm); gone = true; turn++; ctl?.abort(); });
  }

  /** 一项的保存结果，直接摊给那一行 */
  const op = (field, id = q.cur) => { const o = q.ops[id + ':' + field]; return o ? { state: o.state, error: o.error ?? '', onretry: o.again ?? null } : {}; };
  const line = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };

  /**
   * 改几项。改动立刻生效，成了回真。值可以是「旧值 => 新值」：排到它、重试它时按当时最新的那份再算，不会拿旧的整份盖掉别处的修改
   * @param {Record<string, unknown>} next @param {string} [field] 结果写在哪一行
   */
  function put(next, field = Object.keys(next)[0], id = q.cur) {
    const key = id + ':' + field, names = Object.keys(next), me = {}, find = () => pp.list.find((p) => p.id === id);
    const on = (p) => Object.fromEntries(names.map((k) => [k, typeof next[k] === 'function' ? next[k](p[k]) : next[k]]));
    const step = names.some((k) => typeof next[k] === 'function'), keep = names.every((k) => WRITTEN.includes(k));
    const last = () => names.every((k) => owner.get(id + '.' + k) === me);
    if (!find()) return Promise.resolve(false);
    q.opts[id] = { ...(q.opts[id] ?? {}), ...on({ ...find(), ...(q.opts[id] ?? {}) }) };
    for (const k of names) owner.set(id + '.' + k, me);
    q.ops[key] = { state: 'saving' };
    jobs.set(key, (jobs.get(key) ?? 0) + 1);
    const settled = () => { const o = { ...(q.opts[id] ?? {}) }; for (const k of names) if (owner.get(id + '.' + k) === me) delete o[k]; if (Object.keys(o).length) q.opts[id] = o; else delete q.opts[id]; };
    return line(async () => {
      const p = find();
      try {
        if (!p) { settled(); delete q.ops[key]; return false; }
        const at = p.at || 0, got = await savePreset(id, on(p), at);
        carry(id, at, got.at || 0);
        settled();
        // 前一步没存成的提示留着；整项换掉的，后一次成了前一次就不用管了
        if (jobs.get(key) === 1 && !(step && q.ops[key]?.state === 'failed')) delete q.ops[key];
        return true;
      } catch (e) {
        const clash = e?.status === 409, held = keep && last();
        if (clash) await loadPresets().catch(() => {});
        if (!held) settled();
        const error = !clash ? say(e) : keep ? t('该预设已在别处修改，再次保存将覆盖') : t('该预设已在别处修改，已载入最新内容');
        if (gone) { showToast(say(e), 'err'); if (held) lost[key] = { id, field, next, error }; }
        if (step || last()) q.ops[key] = { state: 'failed', keep: held, error, again: () => put(next, field, id) };
        return false;
      } finally { jobs.set(key, jobs.get(key) - 1); }
    });
  }
  /** 自己存过一次：写到一半的正文跟着认新的那一版，不会把自己当成别处的修改 */
  function carry(id, from, to) { for (const d of Object.values(q.drafts)) if (d.id === id && d.at === from) d.at = to; }

  /* —— 正文 —— */

  /** 从官方正文起步的一份微调 */
  const fresh = async () => { const o = await officialText(q.model); return { base: { version: o.version, model: o.model, text: o.text }, text: o.text }; };
  async function setBody(kind) {
    const id = q.cur, key = id + ':body', n = (turns.get(id) ?? 0) + 1, was = q.want[id];
    turns.set(id, n); delete q.want[id];
    if (kind === s.body) { if (was || q.ops[key]?.state === 'failed') delete q.ops[key]; return true; }
    if (kind !== 'tweak' || s.tweak) return bulk(() => put({ body: kind }, 'body', id));
    // 微调要对着一份官方原文存：先取来。取的时候又点了别的，这一次就作罢
    q.want[id] = kind; q.ops[key] = { state: 'saving' };
    try {
      const tw = await fresh(); if (turns.get(id) !== n) return false;
      delete q.want[id];
      return await bulk(() => put({ body: 'tweak', tweak: tw }, 'body', id));
    } catch (e) {
      if (turns.get(id) !== n) return false;
      delete q.want[id];
      q.ops[key] = { state: 'failed', error: say(e), again: () => (q.cur === id ? setBody(kind) : false) };
      return false;
    }
  }
  const textOf = (id, kind) => q.drafts[draftKey(id, kind)]?.text ?? savedText(pp.list.find((p) => p.id === id), kind);
  function write(text) {
    const kind = s.body, key = draftKey(s.id, kind), d = q.drafts[key];
    if (kind === 'official') return;
    if (d) {
      d.text = text;
      // 改回了存着的样子：草稿撤掉，之后别处的修改才显示得出来
      if (!unsaved(d) && (kind !== 'tweak' || d.base.text === raw.tweak?.base?.text)) delete q.drafts[key];
      return;
    }
    q.drafts[key] = { id: s.id, kind, text, at: raw.at || 0, ...(kind === 'tweak' ? { base: $state.snapshot(s.tweak.base) } : {}) };
  }
  /** 换成眼下这一版官方正文：微调是一处都没改，全部重写是拿它当起点。取的时候又写了字就不换 */
  async function restart() {
    const { id, body: kind } = s, key = draftKey(id, kind), was = textOf(id, kind), at = raw.at || 0, tw = await fresh();
    if (kind === 'official' || textOf(id, kind) !== was) return;
    q.drafts[key] = { id, kind, text: tw.text, at: q.drafts[key]?.at ?? at, ...(kind === 'tweak' ? { base: tw.base } : {}) };
  }
  const forget = (id = q.cur, kind = s?.body) => { delete q.drafts[draftKey(id, kind)]; delete q.ops[id + ':draft:' + kind]; };
  function keepDraft(id = q.cur, kind = s?.body) {
    const slot = draftKey(id, kind), key = id + ':draft:' + kind;
    if (!q.drafts[slot]) return Promise.resolve(true);
    q.ops[key] = { state: 'saving' };
    return line(async () => {
      const d = q.drafts[slot]; if (!d) { delete q.ops[key]; return true; }
      const text = d.text, from = d.at;
      try {
        const got = await savePreset(id, kind === 'tweak' ? { tweak: { base: $state.snapshot(d.base), text } } : { text }, from);
        delete q.ops[key];
        if (q.drafts[slot]?.text === text) delete q.drafts[slot];
        carry(id, from, got.at || 0);
        return true;
      } catch (e) {
        if (e?.status === 409) { await loadPresets().catch(() => {}); d.at = pp.list.find((p) => p.id === id)?.at || 0; }
        q.ops[key] = { state: 'failed', error: e?.status === 409 ? t('该预设已在别处修改，再次保存将覆盖') : say(e), again: () => keepDraft(id, kind) };
        return false;
      }
    });
  }
  /** 离开这一页前：不只眼前这一套，每一套没存的都存。哪份没存成就翻到那一套，原因写在它那一行 */
  async function saveAll() {
    for (const [key, o] of [...stuck]) if (await o.again() === false) { pick(key.split(':')[0]); return false; }
    for (const { id, kind } of [...drafts]) if (!await keepDraft(id, kind)) { pick(id); return false; }
    return true;
  }
  function forgetAll() {
    q.drafts = {};
    for (const [key] of [...stuck]) { const [id, k] = key.split(':'), o = { ...(q.opts[id] ?? {}) }; delete o[k]; if (Object.keys(o).length) q.opts[id] = o; else delete q.opts[id]; delete q.ops[key]; }
    for (const key of Object.keys(q.ops)) if (key.includes(':draft:')) delete q.ops[key];
  }
  /** 预设或官方正文在选的时候变过：重取两边，冲突按最新内容重新列出来 */
  async function settle(picks) {
    const id = q.cur, { version, model } = view?.official ?? {};
    q.ops[id + ':conflict'] = { state: 'saving' };
    return line(async () => {
      const at = pp.list.find((p) => p.id === id)?.at || 0;
      try { const got = await settlePreset(id, picks, { official: { version, model }, baseAt: at }); carry(id, at, got.at || 0); delete q.ops[id + ':conflict']; return true; }
      catch (e) { if (e?.status === 409) { await loadPresets().catch(() => {}); if (ask) await read(ask); } q.ops[id + ':conflict'] = { state: 'broken', error: say(e) }; return false; }
    });
  }

  /* —— 预设本身 —— */

  const pick = (id) => { last.cur = id; bulk(() => (q.cur = id)); };
  const nameBad = (name, but = '') => { const n = name.trim(); return !n ? t('名称不能为空') : pp.list.some((p) => p.id !== but && presetName(p) === n) ? t('名称已被使用') : ''; };
  async function add(name, from) { const p = await createPreset({ from, name: name.trim() }); pick(p.id); return p; }
  /** 删掉或恢复初始设置。眼前这一页因此换成了别的预设时回真 */
  async function drop(id) {
    const key = id + ':preset'; q.ops[key] = { state: 'saving' }; dropped.set(id, false);
    try {
      const left = await line(() => removePreset(id)); delete q.ops[key];
      forget(id, 'tweak'); forget(id, 'rewrite');
      if (!left && q.cur === id) { pick('default'); dropped.set(id, true); }
      const moved = dropped.get(id); if (left) dropped.delete(id);
      return moved;
    } catch (e) { dropped.delete(id); q.ops[key] = { state: 'broken', error: say(e), again: () => drop(id) }; return false; }
  }
  async function assign(path, preset) {
    const key = 'assign:' + path; q.ops[key] = { state: 'saving' };
    try { await assignPreset(path, preset); delete q.ops[key]; return true; }
    catch (e) { q.ops[key] = { state: 'failed', error: say(e), again: () => assign(path, preset) }; return false; }
  }

  return {
    product, get dir() { return dir; },
    /** 型号问过了但一个都没有：由服务器用默认型号预览 */
    anyModel() { q.any = true; },
    get s() { return s; }, get cur() { return q.cur; }, get view() { return view; }, get segs() { return segs; }, get draft() { return draft; }, get dirty() { return dirty; },
    /** 来源那一格显示哪一档：还在取官方正文时先显示要去的那档 */
    get body() { return s ? q.want[s.id] ?? s.body : 'official'; },
    /** 这一套里另外一档还没保存的草稿 */
    get others() { return drafts.filter((d) => d.id === s?.id && d.kind !== s.body).map((d) => d.kind); },
    get dirtyAll() { return drafts.length > 0 || stuck.length > 0; }, saveAll, forgetAll,
    get total() { return total(segs); }, get full() { return full(segs, q.official); }, get bulk() { return q.bulk; }, get late() { return q.late; }, get waiting() { return q.waiting; },
    /** 程序自带的附加说明这次没取到：正文与 Bridge 说明还在，全文与合计少了这一块 */
    get partsMissing() { return !!view?.partsMissing; }, get error() { return q.error; },
    /** 眼前这份全文是不是正好按现在的选择算的 */
    get fresh() { return !!ask && of === ask.sum; },
    get cwd() { return q.cwd; }, set cwd(v) { last.cwd = v; bulk(() => (q.cwd = v)); }, get model() { return q.model; }, set model(v) { last.model = v; bulk(() => (q.model = v)); },
    get text() { return !s ? '' : draft?.text ?? savedText(s, s.body); }, get base() { return draft?.base ?? s?.tweak?.base ?? null; },
    watch, again: () => ask && read(ask, true), op, put, setBody, write, restart, forget, save: keepDraft, settle, pick, nameBad, add, drop, assign,
    opOf: (key) => q.ops[key] ?? null, official: () => officialText(q.model),
  };
}
