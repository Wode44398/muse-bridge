// 手机回包 → 给模型看的文字：元素清单、窗口、截图提示、动作附注（落点改走、等条件、批量逐步结果）、就绪自检。

// —— 画面格式化 ——
const WIN_TYPE = { 1: '应用', 2: '输入法', 3: '系统', 4: '无障碍浮层', 5: '分屏分隔条', 6: '放大镜' };
function winDesc(w) {
  const t = WIN_TYPE[w.type] || w.typeName || '窗口';
  const who = w.title || w.pkg || '';
  return t + (who ? ' ' + who : '') + (w.active ? '（活动）' : '') + (w.bounds ? ' @' + w.bounds.join(',') : '');
}
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? String(Math.round(v * 100) / 100) : String(v));
// 行列从 0 起编，给人和模型看换成第几行第几列
function cellOf(e) {
  const r = Number.isInteger(e.row) && e.row >= 0 ? '第' + (e.row + 1) + '行' : '';
  const c = Number.isInteger(e.col) && e.col >= 0 ? '第' + (e.col + 1) + '列' : '';
  return r + c;
}
// 一行一个元素：[编号] w窗口 「文字」 能力 状态 @左,上,右,下
export function fmtEl(e, showWin) {
  const label = e.label || e.text || e.desc || '';
  const flags = [
    e.enabled === false && '置灰',
    e.editable && '输入框', e.clickable && '可点', e.longClickable && !e.clickable && '可长按',
    e.scrollable && '可滚', e.checkable && (e.checked ? '已勾选' : '未勾选'), !e.checkable && e.checked && '已勾选',
    e.selected && '已选中', e.focused && '聚焦', e.password && '密码框',
  ].filter(Boolean).join('/');
  const extra = [
    e.state ? '状态「' + String(e.state).slice(0, 30) + '」' : '',
    e.range && typeof e.range === 'object' && e.range.cur != null ? '数值 ' + num(e.range.cur) + (e.range.min != null && e.range.max != null ? '（' + num(e.range.min) + '–' + num(e.range.max) + '）' : '') : '',
    cellOf(e),
    Array.isArray(e.actions) && e.actions.length ? '可用动作 ' + e.actions.slice(0, 4).map(String).join('、') : '',
  ].filter(Boolean).join(' ');
  const name = label ? '「' + label + '」' : (e.hint ? '（提示「' + e.hint + '」）' : (e.cls || '') + (e.id ? ' #' + e.id : ''));
  return '[' + e.i + ']' + (showWin && e.w != null ? ' w' + e.w : '') + ' ' + name + (flags ? ' ' + flags : '') + (extra ? ' ' + extra : '') + ' @' + (e.bounds || []).join(',');
}
/** 观察结果 → 文本（v2 apk 带 windows/ime/changed；旧 apk 只有 elements+package，同样能排）。 */
export function fmtObservation(r, tag) {
  const els = Array.isArray(r?.elements) ? r.elements : [];
  const wins = Array.isArray(r?.windows) ? r.windows : [];
  const head = [tag, '前台 ' + (r?.package || '?'), '屏幕 ' + (r?.screenW || '?') + '×' + (r?.screenH || '?')].filter(Boolean);
  if (r?.ime && r.ime.visible) head.push('键盘已弹出' + (r.ime.bounds ? '（占 @' + r.ime.bounds.join(',') + '）' : ''));
  // changed 只比较元素清单（网页 / 画布 / 视频的内容不在清单里）：带了截图就让模型以截图为准，别把「清单没变」说成「画面没变」
  if (r?.changed === false) head.push(r.screenshot ? '⚠ 元素清单和动作前一样，可能没生效（网页、画布、视频的内容不在清单里，以截图为准）' : '⚠ 画面和动作前一样，这一下可能没生效（要确认请看截图）');
  else if (r?.changed === true && r.changedBy === 'pixels') head.push('元素清单没变，但截图内容变了（网页/画布类内容）');
  if (r?.settle && r.settle.quiet === false) head.push('（画面还在动，可能没加载完）');
  const lines = [head.join(' · ')];
  // 用户自己碰过屏幕：画面可能被他改过，下一步按编号点之前要知道
  if (r?.userTouch && Number.isFinite(Number(r.userTouch.agoMs))) lines.push('⚠ 用户 ' + Math.max(0, Math.round(Number(r.userTouch.agoMs) / 1000)) + ' 秒前自己碰过屏幕');
  if (wins.length > 1) lines.push('窗口（上层在前）：' + wins.map((w) => 'w' + w.i + ' ' + winDesc(w)).join('；'));
  if (els.length) {
    for (const e of els) lines.push(fmtEl(e, wins.length > 1));
    if (r?.truncated) lines.push('（元素太多，只列了前 ' + els.length + ' 个）');
  } else if (Array.isArray(r?.elements)) {
    lines.push('（没读到元素——这个界面不开放无障碍信息，只能看截图按坐标操作）');
  }
  // 按需附图时没附：说清怎么要图；附了图的原因不用解释
  if (r?.shot === 'skipped' && !r.screenshot) lines.push('（元素读得全，没附截图；要看图传 observe:\'both\'）');
  if (r?.note) lines.push('注：' + r.note);
  return lines.join('\n');
}
function shotHint(r) {
  if (r?.som) return '截图上的彩色编号框 = 清单里同编号的元素，点它用 phone_tap by:index。清单里没有的目标（纯图标、自绘区域）看图按四边 0–100 刻度估位置，用 by:coord 传 0~1 比例。';
  return '截图四边标了 0–100 刻度' + (r?.grid !== false ? '、叠了每 10% 一条的网格' : '') + '：按刻度读出目标位置，用 phone_tap by:coord 传 0~1 比例（x≈45、y≈70 就传 x:0.45 y:0.70）。';
}
/** 观察 → MCP content（文本 + 截图图像块）。图像块格式是扁平的 {type:'image',data,mimeType}（SDK MCP 校验要求）。 */
export function obsContent(r, tag, preface) {
  const content = [{ type: 'text', text: (preface ? preface + '\n' : '') + fmtObservation(r, tag) }];
  if (r?.screenshot) {
    content.push({ type: 'text', text: shotHint(r) });
    content.push({ type: 'image', data: r.screenshot, mimeType: 'image/jpeg' });
  } else if (r?.shotError) {
    content.push({ type: 'text', text: '（截图失败：' + r.shotError + '）' });
  }
  return { content };
}
export const hasObservation = (r) => !!r && (Array.isArray(r.elements) || !!r.screenshot);

const secs = (ms) => Math.round((Number(ms) || 0) / 100) / 10;
/** 动作回包里的附注：落点被盖住改走元素动作、expect 等没等到。拼在动作那句话后面。 */
export function actionNotes(r) {
  const out = [];
  if (r && r.via === 'action') out.push('落点被' + (r.covered ? '〈' + r.covered + '〉' : '上层窗口') + '盖住，改走了元素自己的点击');
  if (r && r.expect && typeof r.expect === 'object') {
    out.push(r.expect.met ? '预期条件已出现（等了 ' + secs(r.expect.waitedMs) + ' 秒）' : '⚠ 等了 ' + secs(r.expect.waitedMs) + ' 秒没等到预期条件，看画面判断');
  }
  return out.join('；');
}

const STEP_VERB = {
  tap: '点按', long_press: '长按', swipe: '划动', scroll: '滚动', input: '输入', key: '按键', drag: '拖动',
  pinch: '缩放', element_action: '元素动作', wait_for: '等条件', wait: '等待', open_app: '打开 app',
};
/** batch 的逐步结果：一步一行，失败停在哪一步写明。 */
export function fmtBatchSteps(r, steps) {
  const res = Array.isArray(r?.steps) ? r.steps : [];
  const asked = Array.isArray(steps) ? steps : [];
  const lines = res.map((s, i) => {
    const op = (s && s.op) || (asked[i] && asked[i].op) || '?';
    const bits = [];
    if (s && s.target) bits.push(String(s.target));
    if (s && s.changed === false) bits.push('清单没变');
    if (s && s.met === true) bits.push('条件已出现');
    else if (s && s.met === false) bits.push('没等到条件');
    const mark = s && s.ok === false ? '✗' : '✓';
    return (i + 1) + '. ' + mark + ' ' + (STEP_VERB[op] || op) + (bits.length ? '：' + bits.join('，') : '') + (s && s.error ? '——' + String(s.error).slice(0, 200) : '');
  });
  const stopped = Number.isInteger(r?.stoppedAt);
  const head = stopped
    ? '批量执行在第 ' + (r.stoppedAt + 1) + ' 步停下（共 ' + asked.length + ' 步），后面的没有执行'
    : '批量执行了 ' + res.length + ' 步' + (asked.length && res.length < asked.length ? '（共 ' + asked.length + ' 步）' : '');
  return [head + '：', ...lines].join('\n');
}

// —— 就绪自检格式化（status op 的回包；旧 apk 没有 status 就用长轮询上报的就绪位）——
const yes = (b, ok, bad) => (b === true ? '✓ ' + ok : b === false ? '✗ ' + bad : '? ' + ok + '（未知）');
export function fmtReadiness(s) {
  if (!s) return '  （这台手机的 app 版本较旧，不会自报就绪状态——更新 app 后可见）';
  const parts = [
    s.a11y === false && s.a11ySetting === true
      ? '✗ 无障碍开关开着，但服务没在运行（更新 app 后常见 / 被系统停了）：在 设置 › 无障碍 › Bridge 里关掉再打开一次'
      : yes(s.a11y, '无障碍（读屏/点按）', '无障碍没开：读不了屏也点不了——手机 设置 › 无障碍 › 已安装的应用 › Bridge 打开'),
    yes(s.screenshot, '截图', '截不了图（需安卓 11+ 且无障碍已开）'),
    s.imeEnabled === false ? '✗ Bridge 输入法没在系统里启用：微信等 app 只能靠剪贴板粘贴打字——在 bridge 设置 › 让 agent 操作此手机 › Bridge 输入法 里启用'
      : s.imeEnabled ? '✓ Bridge 输入法已启用' + (s.imeAutoSwitch === false ? '（本机不能自动切换，需手动设为默认）' : '') : '',
    s.screenOn === false ? '✗ 熄屏中（操作前需亮屏）' : s.locked ? '✗ 锁屏中（需要用户解锁后才能操作）' : (s.screenOn ? '✓ 亮屏已解锁' : ''),
    s.overlay === false ? '△ 没有悬浮窗权限（外壳的进度与确认卡用不了，会改在聊天里确认）' : '',
    ...shellLines(s),
  ].filter(Boolean);
  const extra = [s.foreground ? '前台 ' + s.foreground : '', s.screenW ? '屏幕 ' + s.screenW + '×' + s.screenH : '', s.appVersion ? 'app v' + s.appVersion : ''].filter(Boolean).join(' · ');
  const info = fmtDeviceInfo(s);
  return '  ' + parts.join('\n  ') + (extra ? '\n  ' + extra : '') + (info ? '\n  ' + info : '');
}
// 悬浮外壳 / 音量键叫停 / 按应用授权：只有新 apk 的 status 才带这几项，缺字段整行不显示
function shellLines(s) {
  const out = [];
  if (typeof s.shell === 'boolean') out.push(s.shell ? '✓ 悬浮外壳开着（模型的话和确认卡显示在手机上）' : '△ 悬浮外壳没开（确认与授权改在聊天里问）');
  if (typeof s.estopKey === 'boolean') {
    if (!s.estopKey) out.push('△ 音量键叫停已关');
    else if (s.keyFilter === false) out.push('△ 音量键叫停开着，但系统还没把按键交给无障碍服务（要在 设置 › 无障碍 里把 Bridge 关掉再打开一次）');
    else out.push('✓ 音量下键可随时叫停');
  }
  if (s.appScope === 'ask') out.push('△ 按应用授权开着：没放行的 app 要先经用户允许才能操作（会自动弹出询问）');
  else if (s.appScope === 'all') out.push('✓ 可操作的 app 不限');
  return out;
}
// 电量 / 存储 / 网络（新 apk 的 status 才有；旧 apk 缺字段就整行不显示）
const PLUG = { ac: '充电器', usb: 'USB', wireless: '无线充', dock: '底座' };
const NET = { wifi: 'Wi-Fi', cellular: '移动数据', ethernet: '有线网', vpn: 'VPN', none: '没联网', other: '其他网络' };
const gb = (n) => { const v = Number(n) / 1e9; return v >= 10 ? String(Math.round(v)) : String(Math.round(v * 10) / 10); };
export function fmtDeviceInfo(s) {
  const out = [];
  const b = s && s.battery;
  if (b && Number.isFinite(b.level) && b.level >= 0) {
    const how = b.full ? '已充满' : b.charging ? '充电中' + (PLUG[b.plugged] ? '·' + PLUG[b.plugged] : '') : '';
    out.push('电量 ' + b.level + '%' + (how ? '（' + how + '）' : '') + (b.saver ? '（省电模式开着）' : '') + (b.tempC >= 42 ? '（电池 ' + Math.round(b.tempC) + '°C 偏热）' : ''));
  }
  const st = s && s.storage;
  if (st && st.totalBytes > 0 && st.freeBytes >= 0) out.push('存储 剩余 ' + gb(st.freeBytes) + '/' + gb(st.totalBytes) + ' GB');
  const n = s && s.network;
  if (n && n.type) out.push('网络 ' + (NET[n.type] || n.type) + (n.vpn && n.type !== 'vpn' ? '（经 VPN）' : '') + (n.type !== 'none' && n.metered ? '（按流量计费）' : '') + (n.type !== 'none' && n.validated === false ? '（连上了但上不了网）' : ''));
  return out.join(' · ');
}
