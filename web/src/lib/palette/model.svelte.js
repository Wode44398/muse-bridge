// 命令面板的模型：状态、按键、分步填参数、一句话解析、回执。界面（components/palette）只读它、只调它的方法。
// 候选怎么生成与排序在 view.js，每类条目能做什么在 actions.js，数据从同目录的几个来源拿；这里只管把它们串起来。
import { untrack } from 'svelte';
import { ui, me, screenOn } from '../state.svelte.js';
import { t, tc, tr } from '../i18n.js';
import { agentName, agentOfScreen, screenOf } from '../collab/agents.js';
import { collabOn } from '../collab/hub.svelte.js';
import { schedText, whenText } from '../routineText.js';
import { handoffToClaude } from '../claudeHandoff.js';
import { api } from '../api.js';
import { buildView, PREFIX } from './view.js';
import { actionsOf, perform, sessionAct, canSplit, canWindowSession, canArchive, askAgents, openExternalUrl } from './actions.js';
import { sess, allSessions, loadSessions, searchBodies, clearBodySearch } from './sessions.svelte.js';
import { settingItems, warmSettings } from './settings.js';
import { commandItems, loadOps } from './commands.svelte.js';
import { pageItems } from './pages.js';
import { files, searchFiles, clearFileSearch, manual, warmManual, searchManual, routineList, routinesOn, warmRoutines, usage, loadUsage, noteUse, useScore } from './extras.svelte.js';
import { looksLikeSentence, parseNL } from './nl.js';
import { grabContext } from './context.js';
import { runOp } from './api.js';
import { loadRoutines } from '../routines.svelte.js';

let seq = 0;
const clip = (s, n) => { const a = Array.from(String(s || '')); return a.length > n ? a.slice(0, n).join('') + '…' : a.join(''); };

export class PaletteModel {
  // —— 面板本身 ——
  open = $state(false);
  // 候选要不要算：开着时算。手机主页那块面板（PullPanel）还没拉开就要先摆好、收回胶囊的途中也不能空掉，
  // 所以它挂上时把 hold 置真：close() 之后候选留着，由它收完再 release()
  fed = $state(false);
  hold = false;
  track = null;                 // 分两列时方向键按看到的顺序走：各条的序号，先左列后右列
  byKey = false;                // 这次是键盘呼出来的
  stay = false;                 // 去别的分页时停在原样等那一页长出来（手机，和电脑的主页上）；电脑的分页里不等，点了当场收
  leaving = $state(false);      // 正停着等
  /** 选中的这一条此刻是哪个元素（手机）：去别的分页时那一页从它长出来。不给就从主页上的入口长 */
  origin = null;
  sys = $state(false);          // 系统级小窗（桌面客户端的全局热键呼出）：没有「细看」那一块，离开面板的动作交给主窗口
  ctx = $state(null);           // 带入的上下文：选中的文字 / 剪贴板里的链接
  text = $state('');
  scope = $state('all');
  hi = $state(0);
  col = $state('list');         // 焦点在哪一列：list 条目 / act 动作
  actHi = $state(0);
  flow = $state(null);          // 正在分步填参数的命令：{ cmd, args, shown, step }
  nl = $state(null);            // 一句话解析：{ q, phase: 'wait' | 'plan' | 'fail', plan }
  askAgent = $state('claude');
  narrow = $state(false);       // 界面没有「细看」那一块（手机、小窗）
  receipt = $state(null);       // 原地完成的操作留下的回执：{ id, text, undo?, err?, late? }；late = 面板收起后才回来的，还没人看过
  result = $state(null);        // 操作表里的操作执行后的返回：{ title, text }（在「细看」里看）
  busy = $state(false);
  expanded = $state({});
  /** 系统级小窗里：离开面板的动作怎么交给主窗口（由小窗的入口注入）。 */
  relay = null;

  pageAgent = $state('');       // 呼出时所在的那一页是哪一家（没有就是 ''）

  #nlTimer = 0;

  // ———————————————— 数据（都从来源现算，来源是响应式的） ————————————————
  sessions = $derived(this.fed ? allSessions() : []);
  settingDefs = $derived(this.fed ? settingItems() : []);
  commands = $derived(this.fed ? commandItems(this) : []);
  pages = $derived(this.fed ? pageItems() : []);
  routines = $derived(this.fed ? routineList() : []);
  askAgents = $derived(askAgents());
  get canAsk() { return this.askAgents.length > 0 && me.kind !== 'none'; }
  get canRoutine() { return routinesOn(); }
  get defaultAgent() { const a = this.pageAgent; return a && this.askAgents.includes(a) ? a : this.askAgents[0] || 'claude'; }
  get param() { return this.flow ? this.flow.cmd.params[this.flow.step] : null; }
  get usage() { return usage; }
  get searching() { return sess.searching || files.searching; }

  // 文案（view.js 与 nl.js 是纯函数，名字从这里给）
  L = {
    group: {
      get ctx() { return t('上下文'); }, get todo() { return t('待处理'); }, get run() { return t('运行中'); }, get next() { return t('即将触发'); }, get recent() { return t('最近'); },
      get top() { return t('最佳匹配'); }, get ses() { return t('会话'); }, get sesAll() { return t('全部会话'); }, get title() { return tc('claude', '标题'); }, get body() { return t('对话内容'); },
      get arch() { return t('已归档'); }, get cmd() { return t('命令'); }, get set() { return t('设置'); }, get file() { return t('文件'); }, get fileRecent() { return t('最近文件'); },
      get page() { return t('分页'); }, get rt() { return t('定时任务'); }, get help() { return t('手册'); }, get ask() { return t('转交 agent'); }, get nl() { return t('解析为操作'); },
    },
    more: (n) => t('再显示 {n} 条', { n }),
    agentSessions: (a) => t('{agent} 会话列表', { agent: agentName(a) }),
    routineSub: (r) => (r.nextRun ? whenText(r.nextRun) : schedText(r.schedule)),
    get none() { return t('无匹配结果'); },
    get searching() { return t('搜索中…'); },
    idleHint: { get file() { return t('输入文件名以搜索工作空间'); }, get help() { return t('输入关键词以搜索手册'); }, get ses() { return t('暂无会话'); } },
  };
  // 一句话解析出来的计划里用的名字
  NL = {
    name: { get stopAll() { return t('停止全部运行中的会话'); }, get routine() { return t('新建定时任务'); }, get find() { return t('查找会话'); }, get open() { return t('打开会话'); },
      get split() { return t('分屏打开'); }, get window() { return t('在新窗口打开'); }, get archive() { return t('归档'); }, get stop() { return t('停止'); }, get setting() { return t('修改设置'); } },
    arg: { get count() { return t('数量'); }, get when() { return t('时间'); }, get agent() { return t('执行 agent'); }, get prompt() { return t('内容'); }, get keyword() { return t('关键词'); }, get time() { return t('时间'); }, get session() { return t('会话'); } },
    when: { get today() { return t('今天'); }, get yesterday() { return t('昨天'); }, get daybefore() { return t('前天'); }, get lastweek() { return t('近 2 周'); } },
    none: { get running() { return t('暂无运行中的会话'); }, get session() { return t('无匹配的会话'); } },
    agent: (a) => agentName(a),
    more: (n) => t('（共 {n} 条，已选最近一条）', { n }),
    get sep() { return t('、'); }, get on() { return t('开启'); }, get off() { return t('关闭'); },
  };

  // ———————————————— 候选 ————————————————
  view = $derived.by(() => {
    if (!this.fed) return { groups: [], mode: 'idle' };
    return buildView({
      model: this, q: this.text, scope: this.scope, flow: this.flow, sys: this.sys, pageAgent: this.pageAgent, ctx: this.ctx, ctxItems: this.#ctxItems(),
      nl: this.nl, expanded: this.expanded, now: Date.now(), canAsk: this.canAsk,
      sessions: this.sessions, remote: sess.remote, files, settings: this.settingDefs, commands: this.commands, pages: this.pages, routines: this.routines, manual,
      searching: { ses: sess.searching, file: files.searching }, useScore, L: this.L,
    });
  });
  flat = $derived(this.view.groups.flatMap((g) => g.items));
  cur = $derived(this.flat[Math.min(this.hi, this.flat.length - 1)] || null);
  actions = $derived(this.cur ? actionsOf(this, this.cur) : []);

  #ctxItems() {
    const c = this.ctx;
    if (!c) return [];
    const mk = (id, title, icon) => ({ key: 'ctx:' + id, kind: 'ctx', act: id, title, icon, seg: [{ t: title, on: false }] });
    if (c.kind === 'text') return [...(screenOn('claude') ? [mk('ask', t('用此内容询问 Claude'), 'send')] : []), mk('find', t('在全部会话中搜索此内容'), 'search')];
    return [...(screenOn('claude') ? [mk('read', t('由 Claude 读取此链接'), 'send')] : []), mk('browse', t('在浏览器中打开'), 'globe')];
  }

  // ———————————————— 执行 ————————————————
  /** 执行条目的某个动作（默认第一个）。动作可以是异步的：期间 busy，出错落成回执。 */
  async run(it = this.cur, actId = null) {
    if (!it || this.busy) return;
    const acts = actionsOf(this, it);
    const a = actId ? acts.find((x) => x.id === actId) : acts[0];
    if (!a) return;
    if (it.kind !== 'opt' && it.kind !== 'more') noteUse(it.key);
    await this.#settle((sig) => perform(this, it, a.id, sig), { quiet: it.kind === 'setting' });
  }
  // 一次只跑一个动作。面板一收起就翻篇（#task）：没等到的那一次回来时只留下回执，不碰后来的状态，不会把又打开的面板关掉。
  // 动作拿到一个中止信号（#ctl）：被收起叫停的，等到一半就别再把人带走、也别动输入框；已经发出去的请求照常办完
  #task = 0;
  #ctl = null;
  async #settle(fn, { quiet = false } = {}) {
    const my = ++this.#task, born = seq, ctl = this.#ctl = new AbortController();
    this.busy = true;
    let out = null;
    try { out = await fn(ctl.signal); }
    catch (e) { out = { receipt: { text: tr(String(e?.message || e)) || t('操作失败'), err: true } }; }
    if (my !== this.#task) {
      // 收起后才回来的：留到下次拉开（已经又开着就是现在看见了）。这期间做了别的、那边的回执已经摆着，不盖掉它，除非这一次是出错
      if (out?.receipt && (out.receipt.err || !(this.receipt?.id > born))) this.receipt = { id: ++seq, ...out.receipt, late: !this.open };
      return;
    }
    this.busy = false;
    this.leaving = false;
    if (!out) { this.#clampHi(); return; }
    if (out.flow) return this.startFlow(out.flow);
    if (out.result !== undefined) this.result = out.result;
    if (out.receipt) this.receipt = { id: ++seq, ...out.receipt };
    if (out.leave) { this.close(); return; }
    if (!quiet) { this.col = 'list'; this.actHi = 0; }
    this.#clampHi();
  }
  #clampHi() { queueMicrotask(() => { if (this.hi > this.flat.length - 1) this.hi = Math.max(0, this.flat.length - 1); }); }
  async undo() {
    const r = this.receipt;
    if (!r?.undo || this.busy) return;
    await this.#settle(async () => { await r.undo(); return { receipt: { text: t('已撤销') } }; });
  }
  expand(group) { this.expanded = { ...this.expanded, [group]: true }; }

  // —— 给 actions.js / nl.js 用的几个口 ——
  sessionAct(s, act, sig = null) { return sessionAct(this, s, act, sig); }
  canSplit(s) { return canSplit(s); }
  canWindow(s) { return canWindowSession(s); }
  canArchive(s) { return canArchive(s); }
  scheduleText(sc) { return schedText(sc); }
  changeSetting(d, v) {
    const prev = d.get();
    if (prev === v) return { receipt: { text: t('{name} · {v}', { name: d.label, v: d.text() }) } };
    d.set(v);
    // 语言这类一改就重新载入的：回执来不及看，不留撤销
    return { receipt: { text: t('{name} · {v}', { name: d.label, v: d.note ? d.note : d.text() }), undo: d.note ? null : () => { d.set(prev); } } };
  }
  async stopAll() {
    const run = this.sessions.filter((s) => s.st === 'run');
    const r = await Promise.allSettled(run.map((s) => runOp('chat.stop', { ...(s.agent === 'claude' ? {} : { agent: s.agent }), sessionId: s.id })));
    this.reloadSoon();
    return { receipt: { text: t('已停止 {n} 个会话', { n: r.filter((x) => x.status === 'fulfilled').length }) } };
  }
  async createRoutine({ schedule, agent, prompt }) {
    const r = await api.createRoutine({ name: clip(prompt, 40), prompt, schedule, enabled: true, agent });
    this.reloadRoutines();
    const id = r?.routine?.id;
    return { receipt: { text: t('已创建定时任务 · {when}', { when: schedText(schedule) }), undo: id ? async () => { await api.deleteRoutine(id); this.reloadRoutines(); } : null } };
  }
  reloadRoutines() { if (routinesOn()) loadRoutines(); }
  reloadSessions() { loadSessions({ force: true }); }
  /** 状态是总线推的，列表（新会话、标题）要自己重拉：操作之后过一会儿拉一次 */
  reloadSoon() { setTimeout(() => { if (this.open) loadSessions({ force: true }); }, 1200); }

  /** 一句话任务：在那一家开一条新对话。发出去就回到「现在」，新对话随即出现在「运行中」。 */
  async ask(text, agent, sig = null) {
    const msg = String(text || '').trim();
    if (!msg) return null;
    if (!collabOn() || this.sys) {
      // 没有总览（老服务端）看不到它跑没跑起来；系统级小窗里则直接进主窗口的对话
      if (agent !== 'claude') throw new Error(t('此处仅支持发送给 Claude'));
      this.close();
      if (this.relay) this.relay({ kind: 'handoff', text: msg, send: true }); else handoffToClaude(msg, { send: true });
      return { leave: true };
    }
    const d = await runOp('chat.send', { ...(agent === 'claude' ? {} : { agent }), message: msg });
    if (!sig?.aborted) this.clearInput();
    this.reloadSoon();
    const sid = d?.sessionId || '';
    return { receipt: { text: t('已发送给 {agent} · 新对话', { agent: agentName(agent) }), open: sid ? { agent, sessionId: sid } : null } };
  }
  ctxAct(act) {
    const c = this.ctx;
    if (!c) return null;
    if (act === 'find') { this.scope = 'ses'; this.setText(clip(c.text, 24).replace(/…$/, '')); return null; }
    if (act === 'ask') { this.close(); handoffToClaude('> ' + c.text + '\n\n'); return { leave: true }; }
    if (act === 'read') { this.close(); handoffToClaude(c.url + '\n\n'); return { leave: true }; }
    if (act === 'browse') { this.close(); openExternalUrl(c.url); return { leave: true }; }
    return null;
  }
  /** 回执上的「打开」：去刚发出去的那条对话 */
  openReceipt() { const o = this.receipt?.open; if (o) return this.#settle((sig) => sessionAct(this, { agent: o.agent, id: o.sessionId, title: '' }, 'open', sig)); }

  // ———————————————— 分步填参数 ————————————————
  startFlow(cmd, preset = {}) {
    if (!cmd.params?.length) { this.clearInput(); return this.#settle(() => cmd.run(this, preset)); }
    this.flow = { cmd, args: { ...preset }, shown: {}, step: 0 };
    this.text = ''; this.hi = 0; this.col = 'list'; this.actHi = 0; this.#stopNL();
  }
  pickOption(o) {
    const f = this.flow, p = this.param;
    if (!f) return null;
    const value = o.free ? this.text.trim() : o.id;
    f.args[p.id] = value; f.shown[p.id] = { label: o.free ? value : o.label, agent: o.agent || '' };
    this.text = ''; this.hi = 0;
    if (f.step + 1 < f.cmd.params.length) { f.step += 1; return null; }
    const args = { ...f.args }, cmd = f.cmd;
    this.flow = null; this.scope = 'all';
    return cmd.run(this, args);
  }
  flowBack() {
    const f = this.flow;
    if (!f) return;
    if (f.step === 0) { this.flow = null; this.text = ''; this.hi = 0; return; }
    f.step -= 1;
    const p = f.cmd.params[f.step];
    delete f.args[p.id]; delete f.shown[p.id];
    this.text = ''; this.hi = 0;
  }

  // ———————————————— 输入与按键 ————————————————
  setText(v) {
    let s = String(v ?? '');
    // 开头的范围前缀被收走，变成输入条左边那个字符；已经在某个范围里时，空着再打一个前缀就换过去
    if (!this.flow) {
      const sc = PREFIX[s[0]];
      if (sc && (this.scope === 'all' || this.text === '')) { this.scope = sc; s = s.slice(1).replace(/^\s+/, ''); }
    }
    this.text = s; this.hi = 0; this.col = 'list'; this.actHi = 0; this.expanded = {}; this.result = null; this.receipt = null;
    this.#feed();
  }
  setScope(id) { this.scope = id; this.hi = 0; this.col = 'list'; this.expanded = {}; this.#feed(); }
  clearInput() { this.text = ''; this.scope = 'all'; this.hi = 0; this.col = 'list'; this.actHi = 0; this.#stopNL(); clearBodySearch(); clearFileSearch(); }

  // 输入变了：该问服务端的去问（都带防抖），该解析的去解析
  #feed() {
    const q = this.text.trim();
    if (this.flow) return;
    if (this.scope === 'all' || this.scope === 'ses') searchBodies(q); else clearBodySearch();
    if (this.scope === 'all' || this.scope === 'file') searchFiles(q); else clearFileSearch();
    if (this.scope === 'help') { warmManual(); searchManual(q); }
    this.#scheduleNL();
  }
  #stopNL() { clearTimeout(this.#nlTimer); this.nl = null; }
  #scheduleNL() {
    clearTimeout(this.#nlTimer);
    const q = this.text.trim();
    if (this.flow || this.scope !== 'all' || !looksLikeSentence(q)) { this.nl = null; return; }
    if (this.nl?.q === q) return;
    this.nl = { q, phase: 'wait', plan: null };
    // 停手再解析：边打边换计划看着晃
    this.#nlTimer = setTimeout(() => this.resolveNL(q), 320);
  }
  resolveNL(q = this.text.trim()) {
    clearTimeout(this.#nlTimer);
    if (this.text.trim() !== q) return;
    let plan = null;
    try { plan = parseNL(q, this); } catch { plan = null; }
    this.nl = { q, phase: plan ? 'plan' : 'fail', plan };
  }

  move(d) {
    if (this.col === 'act') { const n = this.actions.length; if (n) this.actHi = (this.actHi + d + n) % n; return; }
    const n = this.flat.length;
    if (!n) return;
    const k = this.track?.length === n ? this.track : null, at = Math.min(this.hi, n - 1), i = ((k ? k.indexOf(at) : at) + d + n) % n;
    this.hi = k ? k[i] : i;
  }
  toActions() { if (this.cur && this.actions.length > 1 && !this.narrow) { this.col = 'act'; this.actHi = 0; return true; } return false; }
  toList() { if (this.col === 'act') { this.col = 'list'; return true; } return false; }
  cycleAsk(d = 1) { const L = this.askAgents; if (L.length < 2) return; const i = Math.max(0, L.indexOf(this.askAgent)); this.askAgent = L[(i + d + L.length) % L.length]; }

  /** 回车。ctrl = 同时按着 Ctrl / ⌘：走标着「Ctrl ↵」的那个动作 */
  enter(ctrl = false) {
    const it = this.cur;
    if (!it) return;
    if (this.col === 'act') return this.run(it, this.actions[this.actHi]?.id);
    if (ctrl) { const a = this.actions.find((x) => x.keys === 'Ctrl ↵'); if (a) return this.run(it, a.id); }
    return this.run(it);
  }

  /** 面板自己认的键；处理了回 true */
  key(e) {
    const k = e.key, mod = e.ctrlKey || e.metaKey;
    if (k === 'ArrowDown') { this.move(1); return true; }
    if (k === 'ArrowUp') { this.move(-1); return true; }
    if (k === 'Enter') { if (e.isComposing || e.keyCode === 229) return false; this.enter(mod); return true; }
    if (k === 'Tab') {
      const asking = this.cur?.kind === 'ask' || (this.cur?.kind === 'nl' && this.actions[0]?.id === 'ask');
      if (e.shiftKey) { if (!this.toList() && asking) this.cycleAsk(-1); return true; }
      if (this.col === 'list' && asking) { this.cycleAsk(1); return true; }
      if (this.col === 'list') this.toActions(); else this.toList();
      return true;
    }
    if (k === 'ArrowRight' && this.col === 'list' && !mod && e.target?.selectionStart === e.target?.value?.length) return this.toActions();
    if (k === 'ArrowLeft' && this.col === 'act') { this.toList(); return true; }
    if (k === 'Backspace' && this.text === '' && !e.repeat) {
      if (this.flow) { this.flowBack(); return true; }
      if (this.scope !== 'all') { this.setScope('all'); return true; }
      return false;
    }
    if (k === 'Escape') {
      if (this.col === 'act') { this.col = 'list'; return true; }
      if (this.flow) { this.flowBack(); return true; }
      if (this.text || this.scope !== 'all') { this.clearInput(); return true; }
      this.close(); return true;
    }
    // 回执还在就先撤它：接着打字时回执已经收走（setText），那时 Ctrl+Z 才归输入框
    if (mod && (k === 'z' || k === 'Z') && this.receipt?.undo) { this.undo(); return true; }
    return false;
  }

  // ———————————————— 开合 ————————————————
  /** scope：一呼出就落在哪个范围（分页侧栏的「搜索」给 'ses'）；agent：这一页是哪一家（排序时它的会话靠前、一句话任务默认发给它） */
  show({ scope = 'all', agent = null, sys = this.sys, key = false } = {}) {
    if (me.kind === 'none') return;
    this.byKey = key;
    if (this.leaving) this.close();               // 停在原样等着的时候又呼出：不去了，重新开始
    this.sys = sys;
    const a = agent ?? agentOfScreen(ui.screen) ?? '';
    this.pageAgent = a;
    this.askAgent = this.defaultAgent;
    this.#fresh(scope);
    if (this.receipt?.late) this.receipt = { ...this.receipt, late: false };
    this.fed = true; this.open = true;
    untrack(() => {
      loadSessions(); loadOps(); warmSettings(); warmRoutines(); loadUsage();
      if (scope === 'help') warmManual();
      if (!sys) grabContext().then((c) => { if (this.open && !this.text && c) this.ctx = c; }).catch(() => {});
    });
  }
  #fresh(scope) {
    this.flow = null; this.text = ''; this.scope = scope; this.hi = 0; this.col = 'list'; this.actHi = 0; this.expanded = {}; this.result = null; this.ctx = null; this.#stopNL();
    clearBodySearch(); clearFileSearch();
  }
  /** 手机：手指刚落在主页空白处。先按「现在」把候选算好，面板趁看不见时挂上；没往下拉就 release() */
  arm() {
    if (this.open || this.fed || me.kind === 'none') return;
    this.pageAgent = ''; this.askAgent = this.defaultAgent;
    this.#fresh('all');
    if (!this.receipt?.late) this.receipt = null;   // 上一回看过的回执不再摆出来；收起后才回来的留着
    this.fed = true;
    untrack(() => { loadSessions(); warmRoutines(); });
  }
  /** 收起。正在等的那件事就此叫停 */
  close() { this.#ctl?.abort(); this.#shut(); }
  #shut() { this.#task++; this.#ctl = null; this.open = this.leaving = this.busy = false; if (!this.hold) this.release(); }
  /** 候选、分步填的参数、还没回来的搜索都放掉 */
  release() { this.fed = false; this.leaving = false; this.flow = null; this.#stopNL(); clearBodySearch(); clearFileSearch(); }
  /** 收起，因为要去别的分页；正在做的事照做。stay：面板先停在原样等那一页，那期间不接第二下，这时再 close() 就是不去了 */
  leave() { if (this.hold && this.stay) { this.open = false; this.leaving = true; } else this.#shut(); }
  /** 去别的分页时从哪长出来（给 openPage 的参数） */
  whence() { const el = this.origin?.(); return el?.isConnected ? { from: el, radius: 20 } : {}; }
  toggle(opts) { if (this.open || this.leaving) this.close(); else this.show(opts); }
}

export { screenOf };
