// 更新日志的「没看过的」：每台设备记着上次看过的那一版（按服务器分开记——几台服务器的版本线不一样）。
// 设置根页「关于」/ 电脑侧栏「连接与更新」后的小点、「更新日志」那一行的「新 N 版」都读 clSeen.newer。
// 打开更新日志就记成看过（中途被杀也算看过），但界面上的标记留到离开那一页才收：返回时眼看着它收掉，才知道刚才那几版就是新的。
import { api } from '../api.js';
import { getServerBase } from '../server.js';

const KEY = 'bridge.changelog.seen';
const keyOf = () => KEY + ':' + (getServerBase() || (typeof location !== 'undefined' ? location.origin : ''));
const readSeen = () => { try { return Number(localStorage.getItem(keyOf())) || 0; } catch { return 0; } };
const writeSeen = (code) => { try { localStorage.setItem(keyOf(), String(code)); } catch { /* 隐私模式存不了：每次都算全看过 */ } };

export const clSeen = $state({ newer: 0, latest: 0, visiting: false });

let inflight = null, checkedAt = 0, checkedKey = '';
// 进设置时查一次（一分钟内不重复查；换了服务器另算）。没登录查不到，标记就不出
export function refreshChangelogSeen() {
  const key = keyOf();
  if (inflight || (key === checkedKey && Date.now() - checkedAt < 60_000)) return inflight;
  const since = readSeen();
  inflight = api.get('/api/app/changelog?limit=0' + (since ? '&since=' + since : '')).then((r) => {
    checkedAt = Date.now(); checkedKey = key;
    const latest = Number(r?.latest?.code) || 0;
    clSeen.latest = latest;
    // 第一次在这台设备上看（或换了一台版本号更小的服务器）：从现在起算，不把几百版都标成新的
    if (!since || since > latest) { writeSeen(latest); if (!clSeen.visiting) clSeen.newer = 0; return; }
    if (!clSeen.visiting) clSeen.newer = Number(r?.newer) || 0;
  }).catch(() => {}).finally(() => { inflight = null; });
  return inflight;
}

// 进更新日志：返回上次看到哪一版（分隔线画在它前面；没有记录时为 0 = 不画）
export function enterChangelog() {
  clSeen.visiting = true;
  const since = readSeen();
  if (clSeen.latest) writeSeen(clSeen.latest);
  return since;
}
// 列表拿到了最新一版（进页时还没查过的情况）：记成看过
export function sawLatest(code) {
  code = Number(code) || 0;
  if (!code) return;
  clSeen.latest = Math.max(clSeen.latest, code);
  if (readSeen() < code) writeSeen(code);
}
export function leaveChangelog() {
  clSeen.visiting = false;
  clSeen.newer = 0;
}
