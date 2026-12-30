// 打开着的那份子智能体转录：接实时流、断了重连、往上翻更早的轮。面板关上就断开。
// 没在跑的子智能体，服务端发完快照就结束这条流（idle）；之后它又被叫起来，由面板再调一次 connect。

import { readDockSse } from '../../dock/sse.js';
import { t, tr } from '../../i18n.js';
import { codexApi } from '../api.js';
import { applyFeed, applySnapshot, pageTurns } from './feed.js';

const RETRY_MAX_MS = 15_000;
// 服务端每 10 秒一次心跳；这么久没收到任何字节，就当连接已经断了（手机切后台常见）
const SILENT_MS = 25_000;

export function openTranscript(sid, agentId) {
  const tr0 = $state({ turns: [], cursor: null, ready: false, live: false, error: '', older: '' });
  let stop = null;
  let timer = 0;
  let tries = 0;
  let beat = 0;
  let closed = false;
  let watchdog = 0;

  function drop() {
    stop?.();
    stop = null;
    clearTimeout(timer);
    clearInterval(watchdog);
  }
  function retry() {
    drop();
    if (closed) return;
    timer = setTimeout(connect, Math.min(RETRY_MAX_MS, 1000 * 2 ** tries++));
  }

  function onEvent(ev) {
    if (ev.type === 'snapshot') {
      const older = tr0.turns.length > 0 && ev.turns?.length && tr0.turns.some((x) => x.id === ev.turns.at(-1).id);
      tr0.turns = applySnapshot(tr0.turns, ev);
      // 已经翻出更早的轮时，翻页位置照旧
      if (!older) tr0.cursor = ev.nextCursor || null;
      Object.assign(tr0, { ready: true, live: !!ev.running, error: '' });
      tries = 0;
      return;
    }
    if (ev.type === 'idle') { tr0.live = false; drop(); return; }
    applyFeed(tr0.turns, ev);
    if (ev.type === 'turn') tr0.live = true;
    else if (ev.type === 'turn-end') tr0.live = false;
  }

  function connect() {
    if (closed || stop) return;
    clearTimeout(timer);
    beat = Date.now();
    stop = readDockSse(codexApi.agentStreamPath(sid, agentId), onEvent, {
      onBeat: () => { beat = Date.now(); },
      onClose: retry,
      onDead: (status, body) => {
        drop();
        if (status === 404 || status === 403 || status === 409) tr0.error = tr(body?.error || '') || t('无法读取此子智能体');
        else retry();
      },
    });
    watchdog = setInterval(() => { if (!document.hidden && Date.now() - beat > SILENT_MS) retry(); }, 5000);
  }

  async function loadOlder() {
    if (!tr0.cursor || tr0.older === 'busy') return;
    tr0.older = 'busy';
    try {
      const r = await codexApi.agentTurns(sid, agentId, tr0.cursor);
      tr0.turns = [...pageTurns(r?.turns), ...tr0.turns];
      tr0.cursor = r?.nextCursor || null;
      tr0.older = '';
    } catch { tr0.older = 'failed'; }
  }

  return {
    state: tr0,
    connect,
    loadOlder,
    close() { closed = true; drop(); },
  };
}
