// 视差的输入：电脑跟鼠标指针，手机跟陀螺仪。空间壁纸（SpatialLayer）和月桥壁纸（lib/dualWallpaper.js）共用。
// watchTilt(set)：有新的偏移就调 set(x, y)，两个量都在 -1..1（0 = 正中）；返回停止监听的函数。怎么用这个偏移由调用方定。
//
// —— 手机：陀螺仪角速度积分 + 缓慢回中（同 iOS 视差壁纸）——
// 旧版拿【第一帧姿势】当中心、按 beta/gamma 欧拉角差算：换个握姿就一直顶在边上；竖拿（beta≈90°）时 gamma
// 万向节翻转乱跳；左右转身（偏航）重力不变、完全没反应——空间感弱且怪。现改为：
//   ① 主路：devicemotion.rotationRate（绕机身 x/y 轴的角速度）积分成偏移，三向转动都有视差，竖拿左右转身也有；
//   ② 偏移按 RECENTER 时间常数缓慢漏回 0：停住后画面慢慢回正，任何握姿都从中间开始；
//   ③ 没有陀螺仪的机器退回重力向量（不走欧拉角，竖拿不翻转），中心同样缓慢跟随当前姿势。
const GYRO_RANGE = 11;   // 满偏移所需转角(度)：越小越灵敏
const RECENTER = 2.6;    // 回中时间常数(秒)：越大停住后保持偏移越久、慢转也有视差；越小越快回正

export function watchTilt(set) {
  let usingGyro = false;
  function onPointer(e){
    if (usingGyro || e.pointerType === 'touch') return;   // 触摸设备只用陀螺仪，指针仅电脑鼠标
    set((e.clientX / window.innerWidth  - 0.5) * 2, (e.clientY / window.innerHeight - 0.5) * 2);
  }
  function onLeave(){ if (!usingGyro) set(0, 0); }

  let rateLive = false, ox = 0, oy = 0, lastRateT = 0, lastOriT = 0;
  function screenMap(dx, dy){   // 机身轴 → 屏幕轴（横屏换轴，与旧版同向）
    const ori = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
    if (ori === 90 || ori === -90 || ori === 270){
      let x = dy, y = dx;
      if (ori === -90 || ori === 270){ x = -x; y = -y; }
      return [x, y];
    }
    return [dx, dy];
  }
  function setTarget(dGamma, dBeta){
    const [dx, dy] = screenMap(dGamma, dBeta);
    // 软限幅（tanh）：大幅转动时平滑地逼近满偏，不在 ±1 处硬顶出一道「撞墙」
    set(Math.tanh(dx / GYRO_RANGE), Math.tanh(dy / GYRO_RANGE));
  }
  function onMotion(e){
    const r = e.rotationRate;
    if (!r || r.beta == null || r.gamma == null) return;
    if (!rateLive && !r.beta && !r.gamma && !r.alpha) return;   // 有的机器没陀螺仪也发事件、恒 0：别抢走重力路
    rateLive = usingGyro = true;
    const now = performance.now();
    const dt = lastRateT ? Math.min(0.1, (now - lastRateT) / 1000) : 0; lastRateT = now;
    if (!dt) return;
    const leak = Math.exp(-dt / RECENTER), lim = GYRO_RANGE * 2.5;   // 限住积分，防持续转动后回中要等很久
    const dz = (v) => (Math.abs(v) < 0.5 ? 0 : v);   // 陀螺仪静止噪声 ~0.1–0.5°/s：死区滤掉，拿稳不抖、也不白画
    ox = Math.max(-lim, Math.min(lim, (ox + dz(r.gamma) * dt) * leak));
    oy = Math.max(-lim, Math.min(lim, (oy + dz(r.beta)  * dt) * leak));
    if (Math.abs(ox) < 0.03) ox = 0; if (Math.abs(oy) < 0.03) oy = 0;
    setTarget(ox, oy);
  }
  // 兜底：重力「上」向量（机身系）u = (-cosβ·sinγ, sinβ, cosβ·cosγ)，与 alpha 无关、处处连续。
  // 中心 n 缓慢追 u；n×u 的 x/y 分量 ≈ 绕机身 x/y 轴的转角（弧度，取负即 dβ/dγ 同向）。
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
    const cx = nUp[1] * u[2] - nUp[2] * u[1], cy = nUp[2] * u[0] - nUp[0] * u[2];
    setTarget(-cy / R, -cx / R);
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
