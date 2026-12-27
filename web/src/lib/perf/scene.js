// 性能监控 · 此刻是哪一种画面。名字只由固定的几个词拼成，不带会话名、文件名。
//   claude            分页
//   claude+run+dock:files   Claude 正在回复、工作台开着文件
//   home+settings     设置盖在主页上
/** @param {{ screen?: string, settingsOpen?: boolean, serverAdminOpen?: boolean, agentsOpen?: boolean, loginOpen?: boolean, drawerOpen?: boolean, routinesOpen?: boolean }} ui
 *  @param {boolean} busy 屏上这个 Claude 对话在生成
 *  @param {{ dock?: any, preview?: any }} view lib/uiReport.js 的视图 */
export function sceneOf(ui, busy, view = {}) {
  const s = ui.screen || 'home', out = [/^[a-z]+$/.test(s) ? s : s.split(/[:/]/)[0] || 'page'];
  if (s === 'claude') {
    if (busy) out.push('run');
    if (ui.drawerOpen) out.push('drawer');
    if (ui.routinesOpen) out.push('routines');
  }
  if (view.dock?.open && s !== 'home') out.push('dock:' + (String(view.dock.view || '').split('+')[0] || 'open'));
  if (view.preview?.open) out.push('preview:' + (view.preview.kind || 'file'));
  if (ui.settingsOpen) out.push('settings');
  if (ui.serverAdminOpen || ui.agentsOpen) out.push('admin');
  if (ui.loginOpen && s === 'home') out.push('account');
  return out.join('+').slice(0, 120);
}
