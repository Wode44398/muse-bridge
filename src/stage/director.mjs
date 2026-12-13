// 导演台：装好的剧本在服务端的那一份状态。认用户发来的消息对应剧本里哪一轮、记提示点（cue）的状态、
// 管放行、给每个会话一个 transcript 写手、记剧本 id → 真实 id 的对照（镜头按 data-stage-key 找卡片用）。

import path from 'node:path';
import { makeWriter } from './writer.mjs';
import { sessionQuestions, pendingQuestions } from '../runtime/questions.mjs';
import { addBusyProbe, hostTimersPending } from './clock.mjs';

// 等宿主替对方起一轮的上限（真实时间）。宿主在一轮收尾后要按真实时间等 1.5 秒才判要不要叫醒父会话
// （session-family/state.mjs 的 WAKE_DELAY_MS），留足余量；超时就当这次不会来了（比如宿主把两条并成一条送了），不再拖住时钟
const EXPECT_MS = 4000;

export function makeDirector(scene, { key, vault }) {
  const writers = new Map();     // sid -> writer
  const cursor = new Map();      // 会话 id -> 下一轮现场的序号
  const cues = new Map();        // name -> { name, state, block, at, meta }
  let changed = [];
  const holds = new Map();       // name -> resolve
  const map = Object.create(null);
  const warnings = [];
  const projDir = new Map(scene.projects.map((p) => [p.id, path.join(vault, p.dir)]));
  const spawns = [];             // 演员刚经 start_session 开出、宿主还没起它那一轮的子会话（剧本里的会话对象）
  const spawnByTool = new Map(); // 开子会话那次工具调用的 id -> 子会话（宿主要会话 id 时按它认）
  const spawnUntil = new Map();  // 子会话 -> 时钟替它等到的真实时刻
  const started = new Set();     // 已经开演过的会话 id
  const expecting = new Map();   // 会话 id -> 截止的真实时刻：宿主马上会替它起一轮
  const realNow = () => performance.timeOrigin + performance.now();
  addBusyProbe(() => {
    const now = realNow();
    // 宿主还有挂在演出时钟上的计时器（比如一轮收尾后 1.5 秒再判要不要叫醒父会话）：要送的东西得等演出时间到点才发，
    // 这时干等只会白白拖住时钟——把截止时刻往后顺延，等计时器到点、宿主真去送了再等
    const spawning = spawns.some((x) => (spawnUntil.get(x) || 0) > now);
    if (hostTimersPending() > 0) { for (const k of expecting.keys()) expecting.set(k, now + EXPECT_MS); return spawning; }
    for (const [k, until] of expecting) if (until < now) expecting.delete(k);
    return spawning || expecting.size > 0;
  });

  // 预先登记所有提示点（pending）：导演一装好就知道有哪些点
  const noteCue = (name, block) => { if (name && !cues.has(name)) cues.set(name, { name, state: 'pending', block, at: null }); };
  for (const s of scene.sessions) {
    map[s.id] = s.sid;
    for (const t of s.live) for (const b of t.blocks) {
      noteCue(b.kind === 'cue' ? b.cue : b.cue, b.id);
      if (b.hold || b.approve || b.kind === 'ask') noteCue(b.cue || b.id, b.id);
    }
  }

  const d = {
    scene, key, map, warnings,
    cwdOf: (s) => (s.project ? projDir.get(s.project) : vault),
    sessionBySid: (sid) => scene.sessions.find((s) => s.sid === sid) || null,
    /**
     * cwd = 宿主这一轮实际用的工作目录（query 的 options.cwd）。transcript 必须落在它对应的会话目录里，宿主才找得到；
     * 和剧本里写的项目对不上（导演在别的项目里发了这句话）时照宿主的来，并记一条提醒。
     */
    writerFor(s, cwd) {
      let w = writers.get(s.sid);
      if (!w) {
        const want = d.cwdOf(s);
        const use = cwd || want;
        if (cwd && path.resolve(cwd).toLowerCase() !== path.resolve(want).toLowerCase()) warnings.push(`会话 ${s.id} 在 ${cwd} 里开演，剧本写的是 ${want}`);
        w = makeWriter({ seed: scene.seed, key, sid: s.sid, cwd: use });
        writers.set(s.sid, w);
      }
      return w;
    },
    /**
     * 认消息：cur = 这个假 CLI 已经绑定的会话（续聊 / 停放复用 / 子会话时有），否则在「没开演过、没有既往、不是子会话」的会话里找。
     *   send: type —— 正文去掉首尾空白后全文相等，或宿主拼进去的提示词里包含这段原文；
     *   send: auto —— 宿主替别的会话开的轮（会话间消息、子会话汇报、开子会话），只认绑定会话队首的那一轮，不看正文。
     */
    match(text, cur) {
      const norm = String(text || '').trim();
      const fits = (t) => (t.send === 'auto' ? !!cur : t.send === 'type' && (norm === t.user.trim() || norm.includes(t.user.trim())));
      const pool = cur ? [cur] : scene.sessions.filter((s) => !s.past.length && !started.has(s.id) && !s.parent);
      for (const s of pool) {
        const i = cursor.get(s.id) || 0;
        const t = s.live[i];
        if (t && fits(t)) { cursor.set(s.id, i + 1); started.add(s.id); expecting.delete(s.id); return { session: s, turn: t }; }
      }
      return null;
    },
    /**
     * 演员要经 start_session 开子会话了：宿主开会话时向这里要会话 id（childIdFor），给它剧本编译时就定好的那个——
     * 子会话的 id 在画面上看得见（侧栏行、完成通知头像的颜色），同一份剧本每次录都得一样；map 也就天然对得上。
     * 宿主随后为它起一轮，那个新进程按会话 id 认领它（takeSpawn）。
     */
    expectSpawn(s, toolUseId) { spawns.push(s); spawnUntil.set(s, realNow() + EXPECT_MS); if (toolUseId) spawnByTool.set(toolUseId, s); },
    /** 宿主没开成（工具报错）：撤掉，别让时钟白等。 */
    dropSpawn(s) { const k = spawns.indexOf(s); if (k >= 0) spawns.splice(k, 1); spawnUntil.delete(s); for (const [t, x] of spawnByTool) if (x === s) spawnByTool.delete(t); },
    childIdFor({ toolUseId } = {}) {
      const s = (toolUseId && spawnByTool.get(toolUseId)) || spawns[0];
      return s ? s.sid : null;
    },
    /** 宿主马上会替这个会话起一轮（发给它的消息、子会话停下后的汇报）——只在它的下一轮现场是 send: auto 时才等。 */
    expectTurn(id) {
      const s = d.sessionById(id);
      const t = s && s.live[cursor.get(s.id) || 0];
      if (t && t.send === 'auto') expecting.set(id, realNow() + EXPECT_MS);
    },
    /** 宿主替这个会话送来的消息已经到了演员的收件箱：不必再替它干等。 */
    delivered(id) { expecting.delete(id); },
    /** 这个会话下一轮现场（没有就 null）。 */
    peekNext: (s) => s.live[cursor.get(s.id) || 0] || null,
    /** 一个会话的现场全演完了没有。 */
    done: (s) => (cursor.get(s.id) || 0) >= s.live.length,
    /**
     * 新进程（没有 resume）认领子会话。宿主给子会话预先定了会话 id（options.sessionId），剧本里的会话改用它——
     * transcript、家族表、前端都按宿主的 id 走。
     */
    takeSpawn(sessionId) {
      // 先按会话 id 认（正常情况：宿主用的就是 childIdFor 给的 id）；对不上才退回按先后顺序认，并以宿主的 id 为准
      let k = sessionId ? spawns.findIndex((x) => x.sid === sessionId) : -1;
      if (k < 0) k = spawns.length ? 0 : -1;
      if (k < 0) return null;
      const [s] = spawns.splice(k, 1);
      spawnUntil.delete(s);
      for (const [t, x] of spawnByTool) if (x === s) spawnByTool.delete(t);
      if (sessionId && sessionId !== s.sid) { warnings.push(`子会话 ${s.id} 用了宿主随机的会话 id（${sessionId}），画面上与它相关的颜色每次录会不一样`); s.sid = sessionId; map[s.id] = sessionId; }
      return s;
    },
    sessionById: (id) => scene.sessions.find((s) => s.id === id) || null,
    cue(name, state, block, meta) {
      if (!name) return;
      const c = cues.get(name) || { name, state: 'pending', block, at: null };
      if (c.state === state) return;
      c.state = state; c.block = block || c.block; c.at = Date.now() - scene.at;
      if (meta) c.meta = meta;
      cues.set(name, c);
      changed.push({ name, state, at: c.at, block: c.block });
    },
    hold(name, block) {
      d.cue(name, 'waiting', block);
      return new Promise((resolve) => holds.set(name, resolve));
    },
    /** 放行：hold 点直接放；审批 / 提问点替人作答（answer 不给时审批按「允许一次」）。 */
    release(name, answer) {
      const r = holds.get(name);
      if (r) { holds.delete(name); r(); return { ok: true, kind: 'hold' }; }
      const c = cues.get(name);
      if (c && c.state === 'waiting' && c.meta && c.meta.sid) {
        const ans = answer && typeof answer === 'object' ? answer : {};
        const payload = c.meta.kind === 'question' ? { answers: ans.answers || [] } : { decision: ans.decision || (ans.allow === false ? 'deny' : 'once') };
        if (d.answerPending(c.meta.sid, payload)) return { ok: true, kind: c.meta.kind };
      }
      return { ok: false, error: c ? `提示点 ${name} 眼下是 ${c.state}，没有在等放行` : `没有提示点 ${name}` };
    },
    /** 替人回答这个会话眼下挂着的那张卡（审批 / 提问）。 */
    answerPending(sid, payload) {
      const e = sessionQuestions.get(sid);
      const p = e && pendingQuestions.get(e.qid);
      if (!p) { warnings.push(`会话 ${sid.slice(0, 8)} 没有挂着的卡可答`); return false; }
      p.settle(payload);
      return true;
    },
    mapId(scriptId, realId) { if (scriptId) map[scriptId] = realId; },
    warn(msg) { warnings.push(msg); },
    drainCues() { const out = changed; changed = []; return out; },
    cueList: () => [...cues.values()].map((c) => ({ name: c.name, state: c.state, at: c.at, block: c.block })),
  };
  return d;
}
