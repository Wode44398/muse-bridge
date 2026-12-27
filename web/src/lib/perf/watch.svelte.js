// 性能监控 · 入口：开关、状态，以及开着时把网页侧采集挂上。
// 记录、存盘、上传都在安卓 App 里（PerfWatch.java）；网页版、桌面客户端、旧 App 没有这项能力。
import { session, ui } from '../state.svelte.js';
import { onUiView, uiView } from '../uiReport.js';
import { sceneOf } from './scene.js';
import { t } from '../i18n.js';

const A = () => { try { return window.AndroidStore || null; } catch { return null; } };
/** 样稿、插件页的 iframe 里也注入了原生接口，只认最外层这一个页面 */
export const perfSupported = () => { try { return window.top === window && typeof A()?.perfState === 'function'; } catch { return false; } };
const read = () => { try { return JSON.parse(A().perfState()) || {}; } catch { return {}; } };

/** @type {{ on?: boolean, since?: number, fgMs?: number, sentAt?: number, err?: string }} */
let s = $state.raw(perfSupported() ? read() : {});
export const perf = {
  get on() { return !!s.on; }, get fgMs() { return s.fgMs || 0; }, get sentAt() { return s.sentAt || 0; }, get err() { return s.err || ''; },
};
export const refreshPerf = () => { if (perfSupported()) s = read(); };

/** 已记录多久前台使用 */
export function perfSpan() {
  const m = Math.floor(perf.fgMs / 60_000), h = Math.floor(m / 60);
  return h ? t('{h} 小时 {m} 分钟', { h, m: m % 60 }) : t('{n} 分钟', { n: m });
}
/** 上传的情况：失败压过成功；还没传过的不说 */
export function perfSent() {
  if (perf.err) return t('上传失败，将自动重试');
  if (!perf.sentAt) return '';
  const d = new Date(perf.sentAt), p = (n) => String(n).padStart(2, '0');
  return t('上次上传 {at}', { at: `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}` });
}

let stop = null, want = false;
async function run() {
  if (stop || !want) return;
  const { createCollector } = await import('./collect.js');
  if (stop || !want) return;
  const c = createCollector();
  let view = $state.raw(uiView());
  const off = onUiView(() => { view = uiView(); });
  c.start();
  const end = $effect.root(() => {
    $effect(() => {
      const scene = sceneOf(ui, session.busy, view), web = c.enter(scene);
      if (web) try { A().perfScene(scene, JSON.stringify(web)); } catch { /* App 换代中 */ }
    });
  });
  stop = () => { end(); off(); c.stop(); stop = null; };
}

/** 界面起来以后调一次：上次开着的接着记 */
export function bootPerf() { if (perfSupported() && read().on) { want = true; run().catch(() => {}); } }

export function setPerf(v) {
  if (!perfSupported()) return;
  try { A().perfSet(!!v); } catch { /* 下面按 App 说的为准 */ }
  refreshPerf();
  want = perf.on;
  if (want) run().catch(() => {}); else stop?.();
}
