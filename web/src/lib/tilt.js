// 视差的输入：电脑跟鼠标指针，手机跟陀螺仪。空间壁纸（SpatialLayer）和明暗通用壁纸（lib/dualWallpaper.js）共用。
// watchTilt(set)：有新的偏移就调 set(x, y)，两个量都在 -1..1（0 = 正中）；返回停止监听的函数。怎么用这个偏移由调用方定。
// x / y 的含义两条路一样：看的人的眼睛在屏幕的哪一边（x 负 = 左、y 负 = 上）。鼠标就是指针的位置；
// 手机把「机身转了多少」换算成眼睛相对屏幕挪到了哪——像隔着一扇窗户看：手机往右转（右边沿往后、左边沿朝自己），
// 眼睛就到了屏幕的左边，等于指针在左；上沿朝自己翻过来，眼睛到了屏幕上方，等于指针在上。
//
// —— 手机：陀螺仪角速度积分 + 缓慢回中（同 iOS 视差壁纸）——
//   ① 主路：devicemotion.rotationRate 积分成偏移。左右 = 绕屏幕竖轴转，上下 = 绕屏幕横轴翻；在屏幕平面里转（像拧方向盘）不算。
//   ② 偏移按 RECENTER 时间常数缓慢漏回 0：停住后画面慢慢回正，任何握姿都从中间开始；
//   ③ 没有陀螺仪的机器退回重力向量，中心同样缓慢跟随当前姿势（重力量不出绕竖直方向的转动，竖拿时左右只能靠陀螺仪）。
//
// 坐标与命名（2026-12-04 修过一次，别再踩）：机身坐标系 X 朝屏幕右、Y 朝屏幕上、Z 垂直屏幕朝外，跟着机身走、不随屏幕横竖变。
//   devicemotion.rotationRate：alpha = 绕 X、beta = 绕 Y、gamma = 绕 Z（度/秒；W3C 规范和 Chrome、Safari、Firefox 一致）。
//   deviceorientation 的 alpha / beta / gamma 是另一套：alpha 绕 Z、beta 绕 X、gamma 绕 Y。两套名字一样、意思不同——
//   旧版把 rotationRate.gamma 当成「左右转」、beta 当成「前后翻」，结果左右转手机壁纸上下动，上下翻手机反而没反应（维护者 12-04 真机报的）。
//   转速的正负按右手定则：绕 Y 为正 = 屏幕朝向往右转（右边沿往后）；绕 X 为正 = 上沿朝自己翻过来。
//
// 上下反过来（维护者 12-06：「手机端陀螺仪的上下是反的」）：上沿朝自己翻过来时 y 为正（等于指针在下），
// 不再按上面「眼睛到了屏幕上方」那套推。左右同日也反过来（维护者 12-06：「反转一下水平方向」）：往右转时 x 为正（等于指针在右）。
// 只改手机这两条路（陀螺仪、重力兜底都经 setTarget），电脑鼠标不受影响。
const GYRO_RANGE = 11;   // 满偏移所需转角(度)：越小越灵敏
const RECENTER = 2.6;    // 回中时间常数(秒)：越大停住后保持偏移越久、慢转也有视差；越小越快回正
const DEG = 180 / Math.PI;

// 屏幕的横轴（朝右）、竖轴（朝上）在机身坐标系里是哪个方向。angle = screen.orientation.angle：
// 90 = 机身逆时针转了 90°（顶边朝左），屏幕朝右 = 机身 -Y、朝上 = 机身 +X；270 / -90 反过来
export function screenAxes(angle) {
  const a = ((Math.round((angle || 0) / 90) % 4) + 4) % 4;
  if (a === 1) return { right: [0, -1, 0], up: [1, 0, 0] };
  if (a === 2) return { right: [-1, 0, 0], up: [0, -1, 0] };
  if (a === 3) return { right: [0, 1, 0], up: [-1, 0, 0] };
  return { right: [1, 0, 0], up: [0, 1, 0] };
}
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export function watchTilt(set) {
  let usingGyro = false;
  function onPointer(e){
    if (usingGyro || e.pointerType === 'touch') return;   // 触摸设备只用陀螺仪，指针仅电脑鼠标
    set((e.clientX / window.innerWidth  - 0.5) * 2, (e.clientY / window.innerHeight - 0.5) * 2);
  }
  function onLeave(){ if (!usingGyro) set(0, 0); }

  const axes = () => screenAxes((screen.orientation && screen.orientation.angle) || window.orientation || 0);
  // turnDeg：绕屏幕竖轴转了多少度（正 = 往右转）；tipDeg：绕屏幕横轴（正 = 上沿朝自己）。
  // 左右、上下都按维护者 12-06 的手感反过来，都不取负（往右转 = x 正，上沿朝自己 = y 正）
  function setTarget(turnDeg, tipDeg){
    // 软限幅（tanh）：大幅转动时平滑地逼近满偏，不在 ±1 处硬顶出一道「撞墙」
    set(Math.tanh(turnDeg / GYRO_RANGE), Math.tanh(tipDeg / GYRO_RANGE));
  }

  let rateLive = false, turn = 0, tip = 0, lastRateT = 0, lastOriT = 0;
  function onMotion(e){
    const r = e.rotationRate;
    if (!r || r.alpha == null || r.beta == null) return;
    if (!rateLive && !r.alpha && !r.beta && !r.gamma) return;   // 有的机器没陀螺仪也发事件、恒 0：别抢走重力路
    rateLive = usingGyro = true;
    const now = performance.now();
    const dt = lastRateT ? Math.min(0.1, (now - lastRateT) / 1000) : 0; lastRateT = now;
    if (!dt) return;
    const w = [r.alpha, r.beta, r.gamma || 0];          // 绕机身 X / Y / Z 的角速度（度/秒）
    const ax = axes();
    const leak = Math.exp(-dt / RECENTER), lim = GYRO_RANGE * 2.5;   // 限住积分，防持续转动后回中要等很久
    const dz = (v) => (Math.abs(v) < 0.5 ? 0 : v);   // 陀螺仪静止噪声 ~0.1–0.5°/s：死区滤掉，拿稳不抖、也不白画
    turn = Math.max(-lim, Math.min(lim, (turn + dz(dot(w, ax.up)) * dt) * leak));
    tip  = Math.max(-lim, Math.min(lim, (tip  + dz(dot(w, ax.right)) * dt) * leak));
    if (Math.abs(turn) < 0.03) turn = 0; if (Math.abs(tip) < 0.03) tip = 0;
    setTarget(turn, tip);
  }
  // 兜底：重力「上」向量（机身系）u = (-cosβ·sinγ, sinβ, cosβ·cosγ)（这里的 β / γ 是 deviceorientation 的，绕 X / 绕 Y），与 alpha 无关、处处连续。
  // 中心 n 缓慢追 u；机身从 n 那个姿势转到现在，转动向量 ≈ u × n（弧度，机身坐标系）。投到屏幕竖轴、横轴上，和陀螺仪那路同一个含义
  let nUp = null;
  function onOrient(e){
    if (rateLive || e.beta == null || e.gamma == null) return;
    usingGyro = true;
    const R = Math.PI / 180, b = e.beta * R, g = e.gamma * R;
    const u = [-Math.cos(b) * Math.sin(g), Math.sin(b), Math.cos(b) * Math.cos(g)];
    const now = performance.now();
    const dt = lastOriT ? Math.min(0.1, (now - lastOriT) / 1000) : 0; lastOriT = now;
    if (!nUp) nUp = u.slice();
    else {
      const k = 1 - Math.exp(-dt / RECENTER);
      for (let i = 0; i < 3; i++) nUp[i] += (u[i] - nUp[i]) * k;
      const l = Math.hypot(nUp[0], nUp[1], nUp[2]) || 1; for (let i = 0; i < 3; i++) nUp[i] /= l;
    }
    const rot = cross(u, nUp), ax = axes();
    setTarget(dot(rot, ax.up) * DEG, dot(rot, ax.right) * DEG);
  }

  const DOE = window.DeviceOrientationEvent, DME = window.DeviceMotionEvent;
  // 先直接监听：Android 无需授权就有数据。新版 Chrome / 安卓 WebView 也带了 requestPermission——旧版见到它就只走
  // 「等首次触摸再申请」的 iOS 分支，安卓上不点一下屏幕视差根本不启动。重复 addEventListener 同一函数是空操作。
  const listen = () => {
    if (DME) window.addEventListener('devicemotion', onMotion);
    if (DOE) window.addEventListener('deviceorientation', onOrient);   // 陀螺仪不发数时的兜底
  };
  // iOS：需用户手势授权，绑一次「首次触摸」再申请（两类事件各自授权）
  const ask = async () => {
    try { await DME?.requestPermission?.(); } catch {}
    try { await DOE?.requestPermission?.(); } catch {}
    listen();
  };
  const needAsk = (DME && typeof DME.requestPermission === 'function') || (DOE && typeof DOE.requestPermission === 'function');

  window.addEventListener('pointermove', onPointer);
  document.addEventListener('mouseleave', onLeave);
  listen();
  if (needAsk) window.addEventListener('pointerdown', ask, { once: true });

  return () => {
    window.removeEventListener('pointermove', onPointer);
    document.removeEventListener('mouseleave', onLeave);
    window.removeEventListener('deviceorientation', onOrient);
    window.removeEventListener('devicemotion', onMotion);
    window.removeEventListener('pointerdown', ask);
  };
}
