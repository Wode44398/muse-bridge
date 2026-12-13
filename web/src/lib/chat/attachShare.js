// 同会话 /api/attach 跨窗口共享（仿照 lib/bus.js 的 Web Locks + BroadcastChannel）：
// 同一浏览器上下文（同源多窗口 / 分屏 iframe）同时看同一个会话的直播时，只由持有
// Web Lock（bridge-attach:<scope>:<sid>）的领头实例真正连一条 /api/attach，收到的事件
// 经 BroadcastChannel 转发给其余跟随实例；领头放锁或关窗后由队列里的下一个自动接班。
// 新加入的跟随实例通过 ask/snap 拿到完整一轮缓冲（首帧带 {type:'attach', ...}，
// events.js 会先清掉半截气泡再按序重建，不会重复渲染）。
// 无 Web Locks 或 BroadcastChannel 时退回直接连 /api/attach。

const isTerminalEv = (ev) => Boolean(ev && (ev.type === 'done' || ev.type === 'interrupted' || ev.type === 'error'));

function isPlainDelta(ev) {
  if (!ev || (ev.type !== 'text' && ev.type !== 'thinking') || typeof ev.text !== 'string') return false;
  const keys = Object.keys(ev);
  return keys.length === 2 && keys.includes('type') && keys.includes('text');
}

/**
 * 领头本地事件缓冲：相邻的纯 text / thinking 增量原地合并，
 * 既避免长回复堆出数万个对象，也让晚加入的跟随窗口重放更快。
 */
export function coalesceBufferedEvent(buf, ev) {
  if (!ev || typeof ev !== 'object') return buf;
  if (isPlainDelta(ev) && buf.length > 0) {
    const prev = buf[buf.length - 1];
    if (isPlainDelta(prev) && prev.type === ev.type) {
      prev.text += ev.text;
      return buf;
    }
  }
  buf.push(isPlainDelta(ev) ? { type: ev.type, text: ev.text } : ev);
  return buf;
}

/** 构造发给跟随实例的重放快照：重锚首帧 attach.elapsedMs，避免晚加入窗口的计时器落后。 */
export function buildReplaySnapshot(buf, attachAt, nowFn = () => Date.now()) {
  if (!Array.isArray(buf) || !buf.length) return [];
  const out = buf.slice();
  const first = out[0];
  if (first && first.type === 'attach' && typeof first.elapsedMs === 'number' && attachAt > 0) {
    out[0] = { ...first, elapsedMs: Math.max(0, first.elapsedMs + Math.max(0, nowFn() - attachAt)) };
  }
  return out;
}

/** 判定当前环境是否具备跨窗口合并能力（必须同时有 sid、Web Locks 与 BroadcastChannel）。 */
export function canShareAttach(sid, locks, createChannel) {
  return Boolean(sid && locks && typeof locks.request === 'function' && typeof createChannel === 'function');
}

function defaultLocks() {
  return typeof navigator !== 'undefined' && navigator.locks ? navigator.locks : null;
}

function defaultCreateChannel() {
  if (typeof BroadcastChannel === 'undefined') return null;
  return (name) => new BroadcastChannel(name);
}

/**
 * 打开（或加入）一个跨窗口共享的 /api/attach 会话流。
 *
 * 返回：
 *   { status: 'attached', role: 'leader' | 'follower' | 'direct', start(onEvent, onDone) }
 *   | { status: 'empty' | 'auth' | 'unreachable' | 'aborted', error? }
 */
export async function openSharedAttach(sid, parentCtrl, {
  scope = 'claude',
  openFetch,
  pumpFn,
  watchFn,
  trackConn = () => () => {},
  locks = defaultLocks(),
  createChannel = defaultCreateChannel(),
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
  handshakeTimeoutMs = 8_000,
  silentLeaderTimeoutMs = 2_000,
  askRetryMs = 250,
  beatIntervalMs = 5_000,
  skipShare = false,
} = {}) {
  const signal = parentCtrl.signal;
  if (signal.aborted) return { status: 'aborted' };

  const classifyError = (e) => {
    if (signal.aborted) return { status: 'aborted' };
    if (e && (e.status === 401 || e.status === 403)) return { status: 'auth', error: e };
    return { status: 'unreachable', error: e };
  };

  async function openDirectAttach() {
    if (signal.aborted) return { status: 'aborted' };
    let res;
    try { res = await openFetch(sid, parentCtrl); }
    catch (e) { return classifyError(e); }
    if (signal.aborted) { try { res?.__attemptAbort?.(); } catch {} return { status: 'aborted' }; }
    if (!res) return { status: 'empty' };
    return {
      status: 'attached',
      role: 'direct',
      start(onEvent, onDone) {
        let wdKilled = false;
        let sawTerminal = false;
        const doneConn = trackConn('attach', sid || '');
        const w = watchFn(() => {
          wdKilled = true;
          if (res.__attemptAbort) res.__attemptAbort();
          else { try { parentCtrl.abort(); } catch {} }
        });
        w.touch();
        (async () => {
          let how = 'ended';
          try {
            how = await pumpFn(res, (ev) => {
              if (isTerminalEv(ev)) sawTerminal = true;
              onEvent(ev);
            }, signal, w.touch);
          } catch { how = 'ended'; }
          finally {
            w.release();
            doneConn(wdKilled ? 'watchdog' : how);
          }
          onDone({ terminal: sawTerminal, wdKilled, aborted: signal.aborted, role: 'direct' });
        })();
      },
    };
  }

  // 无 Web Locks / BroadcastChannel、无 sid，或调用方因上一次跟随看门狗判死请求本次直连绕开卡死领头：直接拉 /api/attach
  if (skipShare || !canShareAttach(sid, locks, createChannel)) {
    return await openDirectAttach();
  }

  const key = `bridge-attach:${scope}:${sid}`;
  const peerId = Math.random().toString(36).slice(2, 10) + '-' + now();
  const chan = createChannel(key);
  const lockWait = new AbortController();

  let closed = false;
  let role = 'pending'; // 'pending' | 'leader' | 'follower'
  let lockRelease = null;

  const post = (msg) => {
    if (closed) return;
    try { chan.postMessage(msg); } catch { /* 通道已关 */ }
  };

  const cleanupTransport = () => {
    if (closed) return;
    closed = true;
    try { lockWait.abort(); } catch {}
    const rel = lockRelease;
    lockRelease = null;
    try { rel?.(); } catch {}
    try { chan.close(); } catch {}
  };

  // —— 领头态缓冲（在拿锁瞬间就绪，免得 openFetch 期间来的 ask 丢掉）——
  let leaderRunId = peerId;
  let leaderSeq = 0;
  let leaderBuf = [];
  let leaderAttachAt = 0;
  let leaderEnded = false;
  let leaderTerminal = false;
  const waitingPeers = new Set();

  function sendSnapTo(targetPeer) {
    if (role !== 'leader' || !leaderBuf.length) return false;
    post({
      __att: 'snap',
      to: targetPeer,
      runId: leaderRunId,
      seq: leaderSeq,
      events: buildReplaySnapshot(leaderBuf, leaderAttachAt, now),
      ended: leaderEnded,
      terminal: leaderTerminal,
    });
    return true;
  }

  function flushWaitingPeers() {
    if (!waitingPeers.size || !leaderBuf.length) return;
    for (const p of [...waitingPeers]) {
      waitingPeers.delete(p);
      sendSnapTo(p);
    }
  }

  // —— 跟随态运行期回调（start() 调用后挂上）——
  let activeOnEvent = null;
  let activeOnDone = null;
  let activeFollowerWatch = null;
  let activeFollowerAbort = null;
  let followerDone = false;
  let followerSynced = false;
  let followerRunId = null;
  let followerLastSeq = 0;
  let followerTerminal = false;
  let followerEarlyQueue = [];
  let handoverAskTimer = null;

  const finishFollower = ({ terminal = false, wdKilled = false, aborted = false } = {}) => {
    if (followerDone) return;
    followerDone = true;
    if (activeFollowerAbort) {
      signal.removeEventListener('abort', activeFollowerAbort);
      activeFollowerAbort = null;
    }
    if (handoverAskTimer) { clearTimer(handoverAskTimer); handoverAskTimer = null; }
    try { activeFollowerWatch?.release?.(); } catch {}
    activeFollowerWatch = null;
    cleanupTransport();
    activeOnDone?.({ terminal, wdKilled, aborted, role: 'follower' });
  };

  function applyFollowerSnap(d) {
    if (followerDone || !activeOnEvent) return;
    followerSynced = true;
    followerRunId = d.runId;
    followerLastSeq = Number(d.seq) || 0;
    activeFollowerWatch?.touch?.();
    const events = Array.isArray(d.events) ? d.events : [];
    for (const ev of events) {
      if (signal.aborted || followerDone) return;
      if (isTerminalEv(ev)) followerTerminal = true;
      activeOnEvent(ev);
    }
    if (d.terminal) followerTerminal = true;
    // 排空在 snap 到达前先落到频道的后续事件，按 seq 严格去重
    if (followerEarlyQueue.length) {
      const queued = followerEarlyQueue.splice(0, followerEarlyQueue.length);
      queued.sort((a, b) => a.seq - b.seq);
      for (const item of queued) {
        if (signal.aborted || followerDone) return;
        if (item.runId !== followerRunId || item.seq <= followerLastSeq) continue;
        followerLastSeq = item.seq;
        if (isTerminalEv(item.ev)) followerTerminal = true;
        activeOnEvent(item.ev);
      }
    }
    if (d.ended) {
      finishFollower({ terminal: followerTerminal || !!d.terminal, wdKilled: false, aborted: false });
    }
  }

  function applyFollowerEvent(d) {
    if (followerDone || !activeOnEvent || !d.ev) return;
    activeFollowerWatch?.touch?.();
    if (!followerSynced) {
      followerEarlyQueue.push({ runId: d.runId, seq: Number(d.seq) || 0, ev: d.ev });
      return;
    }
    // 新领头接班发来全新一轮 attach（seq=1）：直接无缝切到新 runId（events.js 会清屏重画，不重复）
    if (d.runId !== followerRunId) {
      if (d.ev.type === 'attach' && Number(d.seq) === 1) {
        followerRunId = d.runId;
        followerLastSeq = 1;
        if (isTerminalEv(d.ev)) followerTerminal = true;
        activeOnEvent(d.ev);
      } else {
        // 漏了首帧：主动向新领头要完整快照自愈
        followerSynced = false;
        followerEarlyQueue = [{ runId: d.runId, seq: Number(d.seq) || 0, ev: d.ev }];
        post({ __att: 'ask', peerId });
      }
      return;
    }
    const seq = Number(d.seq) || 0;
    if (seq <= followerLastSeq) return;
    if (seq > followerLastSeq + 1) {
      // 序号跳洞：要一次整轮快照补齐，events.js 按 attach 帧干净重建
      followerSynced = false;
      followerEarlyQueue = [{ runId: d.runId, seq, ev: d.ev }];
      post({ __att: 'ask', peerId });
      return;
    }
    followerLastSeq = seq;
    if (isTerminalEv(d.ev)) followerTerminal = true;
    activeOnEvent(d.ev);
  }

  // —— 领头泵循环（首次当选领头，以及跟随者接班晋升领头共用）——
  function runLeaderPump(res, onEvent, onDone) {
    leaderRunId = peerId + '-' + now();
    leaderSeq = 0;
    leaderBuf = [];
    leaderAttachAt = now();
    leaderEnded = false;
    leaderTerminal = false;
    let wdKilled = false;
    let lastBeatBroadcast = 0;
    const doneConn = trackConn('attach', sid);
    const w = watchFn(() => {
      wdKilled = true;
      if (res.__attemptAbort) res.__attemptAbort();
      else { try { parentCtrl.abort(); } catch {} }
    });
    w.touch();

    const onByte = () => {
      w.touch();
      const t = now();
      if (t - lastBeatBroadcast >= beatIntervalMs) {
        lastBeatBroadcast = t;
        post({ __att: 'beat', runId: leaderRunId });
      }
    };

    (async () => {
      let how = 'ended';
      try {
        how = await pumpFn(res, (ev) => {
          if (!ev) return;
          if (ev.type === 'attach') {
            leaderAttachAt = now();
            leaderBuf = [];
          }
          coalesceBufferedEvent(leaderBuf, ev);
          leaderSeq += 1;
          if (isTerminalEv(ev)) leaderTerminal = true;
          post({ __att: 'ev', runId: leaderRunId, seq: leaderSeq, ev });
          flushWaitingPeers();
          onEvent(ev);
        }, signal, onByte);
      } catch {
        how = 'ended';
      } finally {
        leaderEnded = true;
        w.release();
        doneConn(wdKilled ? 'watchdog' : how);
        const endHow = (signal.aborted && !wdKilled) ? 'handover' : how;
        post({ __att: 'end', runId: leaderRunId, how: endHow, terminal: leaderTerminal });
        cleanupTransport();
      }
      onDone({ terminal: leaderTerminal, wdKilled, aborted: signal.aborted, role: 'leader' });
    })();
  }

  // —— 跟随者接班晋升领头 ——
  async function promoteFollowerToLeader(release) {
    if (followerDone || signal.aborted || followerTerminal) {
      try { release(); } catch {}
      return;
    }
    role = 'leader';
    lockRelease = release;
    if (activeFollowerAbort) {
      signal.removeEventListener('abort', activeFollowerAbort);
      activeFollowerAbort = null;
    }
    if (handoverAskTimer) { clearTimer(handoverAskTimer); handoverAskTimer = null; }
    try { activeFollowerWatch?.release?.(); } catch {}
    activeFollowerWatch = null;

    let res;
    try {
      res = await openFetch(sid, parentCtrl);
    } catch (e) {
      const cls = classifyError(e);
      if (cls.status !== 'aborted') post({ __att: 'fail', reason: cls.status });
      followerDone = true;
      cleanupTransport();
      activeOnDone?.({ terminal: false, wdKilled: false, aborted: signal.aborted });
      return;
    }
    if (signal.aborted || followerDone) {
      try { res?.__attemptAbort?.(); } catch {}
      followerDone = true;
      cleanupTransport();
      return;
    }
    if (!res) {
      post({ __att: 'fail', reason: 'empty' });
      followerDone = true;
      cleanupTransport();
      activeOnDone?.({ terminal: false, wdKilled: false, aborted: false });
      return;
    }
    // 拿回新 /api/attach 流（首帧 attach 会让 events.js 干净重放，不重复渲染），继续为其余跟随窗口转发
    followerDone = true;
    runLeaderPump(res, activeOnEvent, activeOnDone);
  }

  // —— 握手阶段：争锁当领头，或作为跟随者等领头回 snap ——
  return await new Promise((resolve) => {
    let settled = false;
    let askTimer = null;
    let silentTimer = null;
    let timeoutTimer = null;
    let sawLeaderAlive = false;
    let pendingSnap = null;
    let pendingEarly = [];
    let pendingEnd = null;
    let pendingFail = false;
    let started = false;
    let leaderRes = null;

    const clearHandshakeTimers = () => {
      if (askTimer) { clearTimer(askTimer); askTimer = null; }
      if (silentTimer) { clearTimer(silentTimer); silentTimer = null; }
      if (timeoutTimer) { clearTimer(timeoutTimer); timeoutTimer = null; }
    };

    const fallbackToDirect = () => {
      if (settled || role !== 'pending') return;
      role = 'direct';
      clearHandshakeTimers();
      cleanupTransport();
      signal.removeEventListener('abort', onPreStartAbort);
      openDirectAttach().then((res) => {
        if (!settled) { settled = true; resolve(res); }
      });
    };

    const onPreStartAbort = () => {
      if (started) return;
      try { leaderRes?.__attemptAbort?.(); } catch {}
      leaderRes = null;
      cleanupTransport();
      if (!settled) settle({ status: 'aborted' });
    };

    const settle = (result) => {
      if (settled) return;
      settled = true;
      clearHandshakeTimers();
      // 非 attached 结束时立刻撤监听；attached 则保留到 start() 接手，防止调用方在 start() 前 abort 漏放锁
      if (result?.status !== 'attached') signal.removeEventListener('abort', onPreStartAbort);
      resolve(result);
    };

    signal.addEventListener('abort', onPreStartAbort, { once: true });

    chan.onmessage = (m) => {
      const d = m && m.data;
      if (!d || !d.__att || closed) return;

      if (role === 'leader') {
        if (d.__att === 'ask' && d.peerId && d.peerId !== peerId) {
          if (!sendSnapTo(d.peerId)) {
            waitingPeers.add(d.peerId);
            // 告知跟随窗「领头活着、正在等首帧」，避免跟随窗误判领头卡死过早退回直连
            post({ __att: 'wait', to: d.peerId });
          }
        }
        return;
      }

      // 还在握手阶段（尚未晋升领头）
      if (!settled) {
        if (d.__att === 'wait' && d.to === peerId) {
          sawLeaderAlive = true;
          if (silentTimer) { clearTimer(silentTimer); silentTimer = null; }
          return;
        }
        if (d.__att === 'snap' && d.to === peerId) {
          sawLeaderAlive = true;
          role = 'follower';
          pendingSnap = d;
          settle({
            status: 'attached',
            role: 'follower',
            start(onEvent, onDone) {
              started = true;
              signal.removeEventListener('abort', onPreStartAbort);
              activeOnEvent = onEvent;
              activeOnDone = onDone;
              followerEarlyQueue = pendingEarly;
              pendingEarly = [];
              const onAbort = () => finishFollower({ terminal: followerTerminal, wdKilled: false, aborted: true });
              if (signal.aborted) { onAbort(); return; }
              activeFollowerAbort = onAbort;
              signal.addEventListener('abort', onAbort, { once: true });
              activeFollowerWatch = watchFn(() => {
                finishFollower({ terminal: false, wdKilled: true, aborted: false });
              });
              activeFollowerWatch.touch();
              applyFollowerSnap(pendingSnap);
              if (pendingFail && !followerDone) {
                finishFollower({ terminal: false, wdKilled: false, aborted: false });
              } else if (pendingEnd && !followerDone) {
                const endMsg = pendingEnd;
                pendingEnd = null;
                if (!endMsg.runId || !followerRunId || endMsg.runId === followerRunId) {
                  if (endMsg.terminal || followerTerminal) {
                    finishFollower({ terminal: true, wdKilled: false, aborted: false });
                  } else {
                    if (handoverAskTimer) clearTimer(handoverAskTimer);
                    handoverAskTimer = setTimer(() => {
                      handoverAskTimer = null;
                      if (!closed && role === 'follower' && !followerDone) {
                        followerSynced = false;
                        post({ __att: 'ask', peerId });
                      }
                    }, askRetryMs);
                  }
                }
              }
            },
          });
          return;
        }
        if (d.__att === 'ev' && d.ev) {
          sawLeaderAlive = true;
          if (silentTimer) { clearTimer(silentTimer); silentTimer = null; }
          pendingEarly.push({ runId: d.runId, seq: Number(d.seq) || 0, ev: d.ev });
          return;
        }
        if (d.__att === 'beat') {
          sawLeaderAlive = true;
          if (silentTimer) { clearTimer(silentTimer); silentTimer = null; }
          return;
        }
        if (d.__att === 'fail' && d.reason) {
          cleanupTransport();
          settle({ status: d.reason });
          return;
        }
        return;
      }

      // 已进入跟随态
      if (role === 'follower') {
        // openSharedAttach 已 resolve、调用方尚未进入 start() 的微任务空档内，把事件暂存进 pending 队列绝不丢帧
        if (!started) {
          if (d.__att === 'snap' && d.to === peerId) pendingSnap = d;
          else if (d.__att === 'ev' && d.ev) pendingEarly.push({ runId: d.runId, seq: Number(d.seq) || 0, ev: d.ev });
          else if (d.__att === 'end') pendingEnd = d;
          else if (d.__att === 'fail') pendingFail = true;
          return;
        }
        if (d.__att === 'snap' && d.to === peerId) {
          applyFollowerSnap(d);
        } else if (d.__att === 'ev') {
          applyFollowerEvent(d);
        } else if (d.__att === 'beat') {
          if (!followerRunId || d.runId === followerRunId) activeFollowerWatch?.touch?.();
        } else if (d.__att === 'end') {
          if (d.runId && followerRunId && d.runId !== followerRunId) return;
          if (d.terminal || followerTerminal) {
            finishFollower({ terminal: true, wdKilled: false, aborted: false });
          } else {
            // 领头放锁或中途断流：保持排队等 Web Locks 唤醒接班；若别的窗口先抢到锁，稍后发 ask 同步新领头
            if (handoverAskTimer) clearTimer(handoverAskTimer);
            handoverAskTimer = setTimer(() => {
              handoverAskTimer = null;
              if (!closed && role === 'follower' && !followerDone) {
                followerSynced = false;
                post({ __att: 'ask', peerId });
              }
            }, askRetryMs);
          }
        } else if (d.__att === 'fail') {
          finishFollower({ terminal: false, wdKilled: false, aborted: false });
        }
      }
    };

    // 广播问一声：已有领头则直接回 snap/wait 走跟随；没有则下面的 locks.request 立刻授予锁成领头
    post({ __att: 'ask', peerId });
    askTimer = setTimer(() => {
      askTimer = null;
      if (!settled && role === 'pending' && !closed) post({ __att: 'ask', peerId });
    }, askRetryMs);
    // 领头窗口若被后台节流/卡死而长期不回应任何消息：迅速退回直连 /api/attach，绝不把镜像窗拖死或误报 noteNetFail
    const silentMs = Math.min(handshakeTimeoutMs, Math.max(50, Number(silentLeaderTimeoutMs) || 2_000));
    silentTimer = setTimer(() => {
      silentTimer = null;
      if (!settled && role === 'pending' && !sawLeaderAlive) fallbackToDirect();
    }, silentMs);
    timeoutTimer = setTimer(() => {
      timeoutTimer = null;
      if (!settled && role === 'pending') fallbackToDirect();
    }, handshakeTimeoutMs);

    locks.request(key, { signal: lockWait.signal }, () => new Promise((release) => {
      if (closed || signal.aborted) { release(); return; }
      // 场景 1：跟随途中领头放锁 / 关窗 → 原地晋升领头续拉 /api/attach
      if (settled && role === 'follower') {
        promoteFollowerToLeader(release);
        return;
      }
      // 场景 2：握手阶段拿到锁 → 成为领头，发起唯一的真实 /api/attach
      role = 'leader';
      lockRelease = release;
      clearHandshakeTimers();
      (async () => {
        let res;
        try {
          res = await openFetch(sid, parentCtrl);
        } catch (e) {
          const cls = classifyError(e);
          if (cls.status !== 'aborted') post({ __att: 'fail', reason: cls.status });
          cleanupTransport();
          settle(cls);
          return;
        }
        if (signal.aborted || closed) {
          try { res?.__attemptAbort?.(); } catch {}
          cleanupTransport();
          settle({ status: 'aborted' });
          return;
        }
        if (!res) {
          post({ __att: 'fail', reason: 'empty' });
          cleanupTransport();
          settle({ status: 'empty' });
          return;
        }
        leaderRes = res;
        settle({
          status: 'attached',
          role: 'leader',
          start(onEvent, onDone) {
            started = true;
            signal.removeEventListener('abort', onPreStartAbort);
            const r = leaderRes;
            leaderRes = null;
            if (!r || signal.aborted) {
              try { r?.__attemptAbort?.(); } catch {}
              cleanupTransport();
              onDone({ terminal: false, wdKilled: false, aborted: true });
              return;
            }
            runLeaderPump(r, onEvent, onDone);
          },
        });
      })();
    })).catch(() => { /* 排队等锁期间被 abort 撤队 */ });
  });
}
