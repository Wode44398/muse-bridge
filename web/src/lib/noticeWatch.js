// 总线上的这条事件，要不要让手机 App 拉起原生后台跟踪（通知栏会常驻一条「处理中」）。
// 后台会话开跑不拉：它本来就不打扰用户；停在等人处理的卡上才拉，否则切到后台就收不到那条提醒。
const shown = (r) => !!r && (!r.background || !!r.pending);

/** live = 服务端会推 notice；agyLive = Antigravity 的 notice 也由服务端推 */
export function wantsWatch(ev, { live = false, agyLive = false } = {}) {
  if (!live) return false;
  if (ev.type === 'hello') {
    const waiting = new Set(Array.isArray(ev.pending) ? ev.pending : []);
    return (Array.isArray(ev.runs) ? ev.runs : []).some((r) => shown(r) || waiting.has(r?.sessionId))
      || (Array.isArray(ev.ext) ? ev.ext : []).some((e) => Array.isArray(e?.runs) && e.runs.some(shown));
  }
  if (ev.type === 'run.start') return !ev.background;
  if (ev.type === 'question') return !!ev.pending;
  if (ev.type === 'agy.run') return !!ev.live && agyLive && shown(ev);
  return false;
}
