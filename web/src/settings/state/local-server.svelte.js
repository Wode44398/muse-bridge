// 装在这台电脑上的服务器：运行状态、退出前确认、插电时保持在线。没有界面，新旧设置外壳共用。
import { t } from '../../lib/i18n.js';

// ctl：客户端的 serverProcess 桥，没有就传空；near()：要不要取数；active()：那一页开着，开着才跟着轮询。
export function createLocalServer({ ctl, near, active }) {
  // ═══ 服务进程（壳原生，掉线也在）═══
  // 状态与「启停/重启/日志」都在壳的控制台窗口里，这里只做入口 + 一句实时状态。
  let spState = $state(null);
  function refreshSp() { ctl?.status().then((s) => { if (s) spState = s; }).catch(() => {}); }
  $effect(() => {
    if (!ctl || !near()) return;
    refreshSp();
    if (!active()) return;   // 搜索只要知道此刻在不在跑，不用跟着轮询
    // 壳侧状态要跑 admin.ps1 status（冷起 PowerShell + WMI，几秒）：15 秒一次、窗口在后台不拉；掉线 / 恢复有 onHealth 即时推
    const timer = setInterval(() => { if (!document.hidden) refreshSp(); }, 15000);
    const off = ctl.onHealth ? ctl.onHealth(() => refreshSp()) : null;
    return () => { clearInterval(timer); try { off && off(); } catch {} };
  });
  const spLine = $derived(!spState ? t('正在读取…')
    : spState.health === 'up' ? (spState.server?.pid ? t('运行中 · PID {pid}', { pid: spState.server.pid }) : t('运行中'))
    : spState.health === 'unresponsive' ? t('进程运行中，但无响应')
    : t('已停止 · 点击启动'));
  // 退出 App 会连带停掉本机服务端（壳托管的 managed 形态）：点「退出」先问一句，默认隐藏到托盘、服务端照常在线。
  // 插电时保持在线：这台电脑当服务器，插着电就不闲置睡眠。真相都在主进程（client.json），老壳没有这些字段 → 行不出现。
  let spPrefs = $state(null);
  $effect(() => {
    if (!ctl?.prefs || !near()) return;
    ctl.prefs().then((p) => { if (p) spPrefs = p; }).catch(() => {});
  });
  async function onConfirmQuit(v) {
    try { const r = await ctl.setPrefs({ confirmQuit: v }); if (r) spPrefs = { ...spPrefs, ...r }; } catch { /* 保持原状 */ }
  }
  async function onKeepOnline(v) {
    try { const r = await ctl.setPrefs({ keepOnline: v }); if (r) spPrefs = { ...spPrefs, ...r }; } catch { /* 保持原状 */ }
  }
  // 只在开着却用电池供电时给一句状态；关着时不解释睡眠行为
  const keepOnlineSub = $derived(spPrefs?.keepOnline && spPrefs.onBattery
    ? t('当前使用电池供电，将照常睡眠；接通电源后恢复保持在线。') : '');
  return {
    get spState() { return spState; }, get spLine() { return spLine; }, get spPrefs() { return spPrefs; },
    onConfirmQuit, onKeepOnline, get keepOnlineSub() { return keepOnlineSub; },
  };
}
