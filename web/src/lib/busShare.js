// 账号级事件总线（lib/bus.js）跨窗口共享与保活纯逻辑（零框架依赖，可单测）：
//   · 领头维护完整 hello 快照（保留服务端下发的 library / archiveRev / peerHolds / claudeSettings / ext 等全部字段，
//     并随增量事件持续续写），避免晚挂载页面（Claude / Agy / Studio 等）收不到首帧对账状态；
//   · 领头按节流周期经 BroadcastChannel 转发存活心跳（beat），对带 from 的 ask 定向回复（to），避免多窗广播风暴；
//   · 跟随者持续监测领头存活：超过 probeMs 未见任何消息主动 ask 探活；超过 staleMs 仍无回应则将 peerUp 翻回 false，
//     让 busConnected() 诚实落回 false，4s 兜底轮询得以立即接管，绝不因领头被后台节流或异常挂起而永久失步。

export const BUS_BEAT_INTERVAL_MS = 10_000;
export const BUS_PEER_PROBE_MS = 22_000;
export const BUS_PEER_STALE_MS = 35_000;
export const BUS_FOLLOWER_TICK_MS = 5_000;
export const BUS_ASK_BACKOFF_MS = Object.freeze([500, 2_000, 5_000, 10_000]);

/**
 * 领头与跟随者共用的 hello 快照续写：
 * 保留服务端 hello 全部字段，并在后续增量事件到来时原地同步最新状态。
 */
export function updateHelloSnapshot(prev, ev) {
  if (!ev || !ev.type) return prev;
  if (ev.type === 'hello') {
    const next = {
      ...ev,
      type: 'hello',
      runs: Array.isArray(ev.runs) ? ev.runs.map((r) => (r && typeof r === 'object' ? { ...r } : r)) : [],
      pending: Array.isArray(ev.pending) ? [...ev.pending] : [],
    };
    if (ev.suggestions && typeof ev.suggestions === 'object') next.suggestions = { ...ev.suggestions };
    if (Array.isArray(ev.claudeModels)) next.claudeModels = [...ev.claudeModels];
    if (Array.isArray(ev.noticeAgents)) next.noticeAgents = [...ev.noticeAgents];
    if (Array.isArray(ev.ext)) {
      next.ext = ev.ext.map((x) => (x && typeof x === 'object'
        ? { ...x, runs: Array.isArray(x.runs) ? x.runs.map((r) => ({ ...r })) : [] }
        : x));
    }
    if (ev.peerHolds && typeof ev.peerHolds === 'object') next.peerHolds = { ...ev.peerHolds };
    if (ev.library && typeof ev.library === 'object') next.library = { ...ev.library };
    if (ev.claudeSettings && typeof ev.claudeSettings === 'object') next.claudeSettings = { ...ev.claudeSettings };
    return next;
  }
  if (!prev) return prev;

  if (ev.type === 'claude.providers') {
    if (Array.isArray(ev.models)) prev.claudeModels = [...ev.models];
    return prev;
  }
  if (ev.type === 'library' && ev.library && typeof ev.library === 'object') {
    prev.library = { ...ev.library };
    return prev;
  }
  if (ev.type === 'claude.settings' && ev.claudeSettings && typeof ev.claudeSettings === 'object') {
    prev.claudeSettings = { ...ev.claudeSettings };
    return prev;
  }
  if (ev.type === 'archive' && typeof ev.rev === 'number') {
    prev.archiveRev = ev.rev;
    return prev;
  }
  if (ev.type === 'peer_hold' && ev.sessionId) {
    if (!prev.peerHolds || typeof prev.peerHolds !== 'object') prev.peerHolds = {};
    prev.peerHolds[ev.sessionId] = Array.isArray(ev.items) ? [...ev.items] : [];
    return prev;
  }
  if (!ev.sessionId) return prev;

  if (ev.type === 'suggestion') {
    if (prev.suggestions) prev.suggestions[ev.sessionId] = { text: ev.text, at: ev.at };
  } else if (ev.type === 'run.start') {
    if (prev.suggestions) delete prev.suggestions[ev.sessionId];
    prev.runs = (prev.runs || []).filter((r) => r.sessionId !== ev.sessionId);
    prev.runs.push({ sessionId: ev.sessionId, userText: ev.userText, startedAt: ev.startedAt, source: ev.source });
  } else if (ev.type === 'run.end') {
    prev.runs = (prev.runs || []).filter((r) => r.sessionId !== ev.sessionId);
    prev.pending = (prev.pending || []).filter((id) => id !== ev.sessionId);
    if (ev.pending) prev.pending.push(ev.sessionId);
  } else if (ev.type === 'question') {
    prev.pending = (prev.pending || []).filter((id) => id !== ev.sessionId);
    if (ev.pending) prev.pending.push(ev.sessionId);
  } else if (ev.type === 'agy.run') {
    const ext = Array.isArray(prev.ext) ? prev.ext : (prev.ext = []);
    let e = ext.find((x) => x && x.agent === 'agy');
    if (!e) { e = { agent: 'agy', label: 'Antigravity', runs: [], asks: [] }; ext.push(e); }
    e.runs = (e.runs || []).filter((r) => r.sessionId !== ev.sessionId);
    if (ev.live) e.runs.push({ sessionId: ev.sessionId, userText: ev.userText, startedAt: ev.startedAt, pending: ev.pending || '' });
  }
  return prev;
}

/**
 * 创建单窗口的跨窗总线共享控制器（管理领头/跟随角色切换、心跳转发与失联降级）。
 */
export function createBusShareController({
  peerId = '',
  post = () => {},
  onEvent = () => {},
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
  setIntervalFn = (fn, ms) => setInterval(fn, ms),
  clearIntervalFn = (id) => clearInterval(id),
  beatIntervalMs = BUS_BEAT_INTERVAL_MS,
  peerProbeMs = BUS_PEER_PROBE_MS,
  peerStaleMs = BUS_PEER_STALE_MS,
  tickMs = BUS_FOLLOWER_TICK_MS,
  askBackoffMs = BUS_ASK_BACKOFF_MS,
} = {}) {
  const id = peerId || ('bus-' + Math.random().toString(36).slice(2, 10) + '-' + now());
  let active = false;
  let leader = false;
  let leaderConnected = false;
  let peerUp = false;
  let peerLastSeenAt = 0;
  let lastBeatSentAt = 0;
  let lastHello = null;
  let askAttempt = 0;
  let askTimer = null;
  let watchTimer = null;
  let probedAt = 0;

  function clearAskTimer() {
    if (askTimer != null) {
      clearTimer(askTimer);
      askTimer = null;
    }
  }

  function clearWatchTimer() {
    if (watchTimer != null) {
      clearIntervalFn(watchTimer);
      watchTimer = null;
    }
  }

  function sendAsk() {
    if (!active || leader) return;
    post({ __bus: 'ask', from: id });
  }

  function scheduleAskRetry() {
    clearAskTimer();
    if (!active || leader || peerUp) return;
    const list = Array.isArray(askBackoffMs) && askBackoffMs.length ? askBackoffMs : BUS_ASK_BACKOFF_MS;
    const ms = list[Math.min(askAttempt, list.length - 1)];
    askAttempt += 1;
    askTimer = setTimer(() => {
      askTimer = null;
      if (!active || leader || peerUp) return;
      sendAsk();
      scheduleAskRetry();
    }, ms);
  }

  function checkFollowerHealth() {
    if (!active || leader || !peerUp) return;
    const age = now() - peerLastSeenAt;
    if (age >= peerStaleMs) {
      peerUp = false;
      probedAt = 0;
      askAttempt = 0;
      sendAsk();
      scheduleAskRetry();
      return;
    }
    if (age >= peerProbeMs && (!probedAt || now() - probedAt >= tickMs)) {
      probedAt = now();
      sendAsk();
    }
  }

  function ensureFollowerWatch() {
    if (watchTimer != null || !active || leader) return;
    watchTimer = setIntervalFn(checkFollowerHealth, tickMs);
  }

  function startFollower() {
    active = true;
    leader = false;
    peerUp = false;
    peerLastSeenAt = 0;
    probedAt = 0;
    askAttempt = 0;
    sendAsk();
    scheduleAskRetry();
    ensureFollowerWatch();
  }

  function promoteToLeader() {
    active = true;
    leader = true;
    peerUp = false;
    probedAt = 0;
    clearAskTimer();
    clearWatchTimer();
  }

  function setLeaderConnected(v) {
    leaderConnected = Boolean(v);
    if (!leader || !active) return;
    const t = now();
    if (leaderConnected) lastBeatSentAt = t;
    post({ __bus: 'state', connected: leaderConnected, at: t });
  }

  function noteLeaderByte() {
    if (!leader || !active || !leaderConnected) return;
    const t = now();
    if (t - lastBeatSentAt < beatIntervalMs) return;
    lastBeatSentAt = t;
    post({ __bus: 'beat', at: t });
  }

  function noteLeaderEvent(ev) {
    if (!ev || !ev.type) return;
    lastHello = updateHelloSnapshot(lastHello, ev);
    if (leader && active) {
      lastBeatSentAt = now();
      post({ __bus: 'ev', ev });
    }
  }

  function handleMessage(d) {
    if (!active || !d || !d.__bus) return;
    if (d.__bus === 'ask') {
      if (!leader) return;
      const to = typeof d.from === 'string' && d.from ? d.from : '';
      const t = now();
      if (leaderConnected && lastHello) {
        post(to ? { __bus: 'ev', to, ev: lastHello } : { __bus: 'ev', ev: lastHello });
      }
      post(to ? { __bus: 'state', to, connected: leaderConnected, at: t } : { __bus: 'state', connected: leaderConnected, at: t });
      return;
    }
    if (leader) return;
    // 定向给其它跟随者的消息不重复消费（兼容无 to 的广播消息）
    if (d.to && d.to !== id) return;

    if (d.__bus === 'state') {
      peerUp = Boolean(d.connected);
      if (peerUp) {
        peerLastSeenAt = now();
        probedAt = 0;
        askAttempt = 0;
        clearAskTimer();
      } else {
        probedAt = 0;
        scheduleAskRetry();
      }
      return;
    }
    if (d.__bus === 'beat') {
      peerUp = true;
      peerLastSeenAt = now();
      probedAt = 0;
      askAttempt = 0;
      clearAskTimer();
      return;
    }
    if (d.__bus === 'ev' && d.ev) {
      peerUp = true;
      peerLastSeenAt = now();
      probedAt = 0;
      askAttempt = 0;
      clearAskTimer();
      lastHello = updateHelloSnapshot(lastHello, d.ev);
      onEvent(d.ev);
    }
  }

  function resyncOnVisible() {
    if (!active || leader) return;
    sendAsk();
    if (!peerUp) scheduleAskRetry();
  }

  function stop() {
    if (leader && active) {
      post({ __bus: 'state', connected: false, at: now() });
    }
    active = false;
    leader = false;
    leaderConnected = false;
    peerUp = false;
    peerLastSeenAt = 0;
    lastBeatSentAt = 0;
    probedAt = 0;
    askAttempt = 0;
    lastHello = null;
    clearAskTimer();
    clearWatchTimer();
  }

  return {
    id,
    startFollower,
    promoteToLeader,
    setLeaderConnected,
    noteLeaderByte,
    noteLeaderEvent,
    handleMessage,
    resyncOnVisible,
    checkFollowerHealth,
    stop,
    isLeader: () => leader,
    isPeerUp: () => peerUp,
    isConnected: () => (leader ? leaderConnected : peerUp),
    getLastHello: () => lastHello,
  };
}
