// 一段会话：读历史、代发、代答、停止接收。界面在 panels/Thread.svelte。
// 对象用不变的账号 id 认，发给接口的也是它：名单没刷新时登录名可能已经换了人。每开一页建一份，离开时 leave()。
import { invalidResponse } from '../../lib/adminUserChange.js';
import { api, authHeaders } from '../../lib/api.js';
import { apiUrl } from '../../lib/server.js';
import { genRunning, pumpSSE } from '../../lib/serverAdmin.svelte.js';
import { t, tr } from '../../lib/i18n.js';
import { whoKey } from '../who.js';
import { createDrafts } from './proxyDrafts.js';
import { reasonOf } from './reason.js';
import { active } from './server.svelte.js';

const drafts = createDrafts();
const NONE = [401, 403, 404];

/** @param {string} who 'admin' 是管理员自己，其余是账号 id @param {string} first 从哪一段会话开始，空的是新会话 */
export function createChat(who, first) {
  const self = who === 'admin', me = whoKey() + '|' + who, gen = self ? 'admin' : 'u:' + who;
  let sid = $state(first || ''), msgs = $state(/** @type {{ role: 'user' | 'asst', text: string }[]} */ ([]));
  let load = $state(/** @type {'loading' | 'ready' | 'failed'} */ (first ? 'loading' : 'ready')), why = $state('');
  let text = $state(drafts.take(me, first)), busy = $state(false), fail = $state('');
  let question = $state(/** @type {any} */ (null)), answering = $state(false);
  let run = /** @type {{ ctrl: AbortController } | null} */ (null), seq = 0, gone = false;
  let at = 0, going = /** @type {Promise<boolean> | null} */ (null);
  let stale = $state(false);   // 一轮刚收完，本机那份名单还是几秒前的：等重读回来再说它跑没跑，免得误写成「正在运行」

  /** 每读一次都会记进对方的访问记录：正在读的合成一次，刚读过的不重读 @returns {Promise<boolean>} */
  function read(force = false) {
    if (!sid || busy) return Promise.resolve(true);
    if (going) return going;
    if (!force && at && Date.now() - at < 3000) return Promise.resolve(true);
    const p = fetchOnce().finally(() => { if (going === p) going = null; });
    return (going = p);
  }
  async function fetchOnce() {
    const n = ++seq, id = sid;
    if (!msgs.length) load = 'loading';
    try {
      const d = await api.get(self ? '/api/session?id=' + encodeURIComponent(id) : '/api/admin/user/session?name=' + encodeURIComponent(who) + '&id=' + encodeURIComponent(id));
      if (n !== seq || gone || busy) return true;
      at = Date.now();
      msgs = (d?.messages || []).map((m) => ({ role: m.role === 'user' ? 'user' : 'asst', text: m.text || '' }));
      load = 'ready'; why = '';
      return true;
    } catch (e) {
      if (n !== seq || gone || busy) return true;
      // 成员没允许看内容不是读取失败：写原因，不给重试
      why = NONE.includes(e?.status) ? (e?.body?.code === 'consent' ? tr(e.body.error) : t('未找到该会话')) : reasonOf(e);
      load = NONE.includes(e?.status) ? 'ready' : 'failed';
      return load === 'ready';
    }
  }
  /** 只是不再接收：服务器上的这一轮照常完成，结果留在原会话里 */
  function detach() { const r = run; run = null; busy = false; try { r?.ctrl.abort(); } catch {} }

  async function send() {
    const body = text.trim();
    if (!body || busy || gone) return;
    text = ''; fail = ''; why = ''; question = null; busy = true; seq++; going = null;
    msgs.push({ role: 'user', text: body }, { role: 'asst', text: '' });
    const last = msgs[msgs.length - 1], mine = { ctrl: new AbortController() };
    run = mine;
    let got = false, no = '';
    try {
      const r = await fetch(apiUrl(self ? '/api/chat' : '/api/admin/user/chat'), { method: 'POST', credentials: 'same-origin', signal: mine.ctrl.signal, headers: authHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ message: body, sessionId: sid || undefined, ...(self ? {} : { name: who }) }) });
      if (!r.ok) { let m = 'HTTP ' + r.status; try { m = (await r.json()).error || m; } catch {} throw Object.assign(new Error(m), { refused: r.status < 500 }); }
      await pumpSSE(r, (ev) => {
        if (run !== mine) return;   // 停止接收之前已经读到的一段仍会送达
        // 第一条就是报错：额度用完、会话正在后台工作、上一轮没停干净，服务器都没有收下
        if (!got && (ev.type === 'error' || (no && ev.type === 'done'))) { no ||= tr(ev.message || '') || t('发生错误'); return; }
        got = true;
        if (ev.type === 'session' && ev.sessionId) sid = ev.sessionId;
        else if (ev.type === 'text') last.text += ev.text || '';
        else if (ev.type === 'question') question = { qid: ev.qid, questions: ev.questions || [], picks: (ev.questions || []).map(() => null) };
        // 「新会话还是在这里处理」：不答要等 30 分钟超时
        else if (ev.type === 'offer' && ev.qid) question = { qid: ev.qid, offer: true, title: ev.title || '', questions: [], picks: [] };
        else if (ev.type === 'error') fail = tr(ev.message || '') || t('发生错误');
        else if (ev.type === 'done' && !last.text && ev.result) last.text = ev.result;
      });
      if (!got && !no && run === mine) throw invalidResponse();   // 200，但一条消息都没有：是代理的登录页一类，没发到
      if (no && run === mine) { if (got) fail ||= no; else giveBack(body, no); }
    } catch (e) {
      if (run !== mine) return;
      if (got) fail = t('连接中断：{reason}', { reason: reasonOf(e) });
      else if (e?.refused || no) giveBack(body, no || tr(e.message));
      // 一个字都没回来就断了，不等于没发到：服务器收下后要等 agent 起来才有第一个字，这几秒里断开，那一轮照样在跑。
      // 分不清是哪一种，字当场还回去，写明可能已经发出：直接再点一次，可能以成员的名义发两遍
      else giveBack(body, t('连接中断，消息可能已经发出。请先查看会话，再决定是否重新发送'));
    } finally {
      if (run === mine) { run = null; busy = false; question = null; if (msgs.at(-1)?.role === 'asst' && !msgs.at(-1)?.text) msgs.pop(); stale = true; }
      active.read(true).finally(() => { stale = false; });
    }
  }

  // 把字还回输入框，等的时候又写了的接在后面。连上以后会整段重读，留在正文里就没了
  function giveBack(body, why) { msgs.splice(-2); text = [body, text].filter((x) => x.trim()).join('\n'); fail = why; }

  /** @param {boolean} cancelled @param {string} [choice] */
  async function answer(cancelled, choice) {
    const q = question;
    if (!q || answering) return;
    answering = true; fail = '';
    try {
      await api.post(self ? '/api/answer' : '/api/admin/user/answer', { qid: q.qid, cancelled, answers: cancelled ? [] : q.questions.map((_, i) => ({ selected: q.picks[i] != null ? [q.picks[i]] : [] })), ...(choice ? { choice } : {}), ...(self ? {} : { name: who }) });
      if (question === q) question = null;
    } catch (e) {
      if (e?.status === 404 && question === q) question = null;   // 已经超时或在别处答过，再提交也没有用
      fail = t('提交回答失败：{reason}', { reason: reasonOf(e) });
    }
    answering = false;
  }

  return {
    get sid() { return sid; }, get msgs() { return msgs; }, get load() { return load; }, get why() { return why; }, get busy() { return busy; }, get fail() { return fail; },
    get question() { return question; }, get answering() { return answering; },
    get text() { return text; }, set text(v) { text = v; },
    /** 停止接收、换设备以后，服务器上那一轮还在跑 */
    get running() { return !busy && !stale && genRunning(active.value?.gens, gen, sid); },
    /** 此刻服务器上有没有在跑的一轮：再发一条会把它顶掉，发之前现查 */
    async checkRunning() { if (!sid) return false; await active.read(true); return genRunning(active.value?.gens, gen, sid); },
    read, send, answer,
    /** 提问留着：服务器上那一轮还在等，不答要等到超时 */
    stop() { detach(); active.read(true); },
    /** 服务器上那一轮结束了，等着的提问也就不用答了 */
    over() { question = null; },
    leave() { gone = true; drafts.put(me, sid, text); detach(); },
  };
}
