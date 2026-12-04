// 外接模型变了（模型中心勾上 / 取消 Antigravity、改了窗口或档位）就让 agy 进程重新拉模型目录。
//
// agy 只在进程启动时拉一次 fetchAvailableModels（实测：一个进程从头到尾只拉一次，--process-per-session 也一样），
// 别的办法都换不了它手里的目录，只能重启进程。走 requestIdleRestart：有轮在跑就等最后一轮收尾，不打断对话，
// 挂着的会话重启后照原样挂回去。
//
// 只比对拉过目录的范围：进程起来时外接模型就已经是最新的，不用多重启一次（开机时模型中心比 agy 晚登记的那种才需要）。
import { onModelServicesChange } from '@bridge/core/runtime/model-services.mjs';
import { byokSignature, SCOPES } from './catalog.mjs';

const DEBOUNCE_MS = 1500;
const served = new Map();   // 范围 → agy 上次拉目录时外接模型的指纹
let clientsOfScope = () => [];
let timer = null;
let off = null;

/** 上游代理把目录交给 agy 时记一笔（这一刻 agy 手里的外接模型就是这份）。 */
export function noteCatalogServed(scope) {
  served.set(scope, byokSignature(scope));
}

function check() {
  timer = null;
  for (const scope of SCOPES) {
    if (!served.has(scope)) continue;
    const now = byokSignature(scope);
    if (served.get(scope) === now) continue;
    served.set(scope, now);
    for (const c of clientsOfScope(scope)) {
      if (!c || (!c.proc && !c.starting)) continue;   // 没起着的下次起来自然拉到新的
      console.log(`[agy-byok] 外接模型有变化，空闲时重启 agy 进程（${c.label || scope}）重新拉模型目录`);
      c.requestIdleRestart({ remountIdle: true }).catch(() => {});
    }
  }
}

/** clientsOf(scope) → 这个范围此刻起着的 AcpClient（主机：常驻 + 桌面版存储；成员：各人的进程）。 */
export function startByokWatch({ clientsOf }) {
  clientsOfScope = typeof clientsOf === 'function' ? clientsOf : () => [];
  if (off) return off;
  const unsub = onModelServicesChange(() => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(check, DEBOUNCE_MS);
    timer.unref?.();
  });
  off = () => { unsub(); if (timer) clearTimeout(timer); timer = null; off = null; };
  return off;
}

export function _resetByokWatchForTest() { if (off) off(); served.clear(); clientsOfScope = () => []; }
export const _checkByokWatchForTest = check;
