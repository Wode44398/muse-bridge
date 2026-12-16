// Claude 分页对话列的「跟底」：人停在最底时，流式增长的内容怎么把视口带下去。
//
// 每帧（rAF）和每次对话列尺寸变化（ResizeObserver：排版之后、绘制之前）按顺序做三件事：
//
// 1) 锚定补偿。锚点是最后一轮里「正在写的那一段」（最后一个正文 / 工具段，不算状态行这类尾巴）。
//    它之上的东西变高变矮——展开着的思考块（整轮的思考都拼在回答顶上，后面每一步的思考都追加到
//    这里）、前面的工具卡、晚到的图片——锚点在内容里的位置跟着变，当场给 scrollTop 补同样的量，
//    屏幕上看得见的内容纹丝不动。不补的话每来一批思考就把下面整页往下推一截、跟底再拉回来，
//    出字一快就是整页来回抖。浏览器自带的滚动锚定在这里靠不住：它拿视口顶上第一个元素当锚，展开的
//    思考块正好在顶上时选中的就是它自己，往它底部追加不算移动。所以跟底期间关掉原生锚定
//    （overflow-anchor 由页面按 atBottom 切），只认这里一套，免得两套叠加补两遍。
//
// 2) 底部余量。锚点之下变矮（状态行从两行缩回一行、写头修补扣住半行）而人在最底，浏览器会把
//    scrollTop 夹小，整页往下一跳。这时在对话列末尾垫一段等高的空白，位置原样放回；余量先停一会儿
//    （短时间里又长回来就直接抵掉，来回抖动完全不动），再平滑收回。锚点之下变高时先吃余量。
//
// 3) 跟随。目标是最底，用临界阻尼弹簧（带速度）去追：新内容一批批到，速度连续变化，不再每批
//    「猛起步再减速」（一阶缓动每来一批速度就跳一下，100ms 一批时一秒里顿十下）。稳态落后 2v/ω，
//    每秒长 350px 时约两行；正文显形本来就比排版晚 0.1–0.6s，落后的这截多半还是隐形字。
//    落差特别大（一次到一大段）或系统要求减弱动态效果时直接到底。
//
// 人往上滚（scrollTop 比上次写的小、又不是被夹到底）由调用方的 onScroll / 这里的 step 识别放手；
// 人刚在对话里点过、按过键（展开了某块）的一小段时间里不做补偿——那是他自己展开的，内容该往下让。

const OMEGA = 14;          // 弹簧固有频率（1/s），临界阻尼
const JUMP = 1600;         // 落差超过这么多 px 直接到底
const SLACK_HOLD = 240;    // ms：余量垫上后先停这么久
const SLACK_TAU = 260;     // ms：余量收回的时间常数
const QUIET = 700;         // ms：人在对话里操作后这么久之内不补偿
const MAX_DT = 0.064;      // s：帧间隔封顶（后台回来、卡了一下）
const TRAIL = ['turn-foot', 'actions', 'a-atts', 'err-box'];   // 一轮末尾不算「正在写」的部分

const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

// 锚点：最后一轮里最后一个内容段。最后一个子节点不是回答（刚发出的用户消息）就用它本身。
export function pickAnchor(thread) {
  const last = thread && thread.lastElementChild;
  if (!last) return null;
  if (!last.classList.contains('turn-assistant')) return last;
  for (let c = last.lastElementChild; c; c = c.previousElementSibling) {
    if (!TRAIL.some((k) => c.classList.contains(k))) return c;
  }
  return last;
}

// 临界阻尼弹簧的解析解（这一步内目标不变）：任何帧间隔下都稳定，不随帧率变软变硬。
export function springStep(x, v, target, dt, w = OMEGA) {
  const c1 = x - target, c2 = v + w * c1, e = Math.exp(-w * dt);
  return [target + (c1 + c2 * dt) * e, (c2 - w * (c1 + c2 * dt)) * e];
}

/**
 * @param {{
 *   el: () => HTMLElement | null | undefined,       // 滚动容器
 *   thread: () => HTMLElement | null | undefined,   // 对话列（.thread）
 *   slack?: () => HTMLElement | null | undefined,   // 对话列后面的余量垫片
 *   can: () => boolean,                             // 此刻是否在跟底（人在底部、手指没按着）
 *   release?: () => void,                           // 识别到人往上滚：放手
 *   reduced?: () => boolean,                        // 减弱动态效果
 *   actAt?: () => number,                           // 人最近一次在对话里点 / 按键的时刻（performance.now）
 *   raf?: (cb: FrameRequestCallback) => number,  // 以下三项给单测换掉时钟与帧
 *   caf?: (id: number) => void,
 *   now?: () => number,
 * }} o
 */
export function createFollower(o) {
  const raf = o.raf || ((cb) => requestAnimationFrame(cb));
  const caf = o.caf || ((id) => cancelAnimationFrame(id));
  const clock = o.now || nowMs;
  let frame = 0, lastT = 0;
  let pos = 0, vel = 0;          // 弹簧状态（scrollTop 单位，浮点）
  let lastTop = 0;               // 上一次写入后读回的 scrollTop（判断「人挪过 / 被夹过」的基准）
  let anchor = null, anchorY = 0, threadH = -1;
  let slack = 0, slackAt = 0;

  const following = () => { const el = o.el(); return !!(el && el.clientHeight && o.can()); };
  const quiet = () => clock() - (o.actAt ? o.actAt() || 0 : 0) > QUIET;
  const heightOf = (th) => th.getBoundingClientRect().height;
  // 锚点在内容里的纵坐标：与滚动位置无关，只随它之上的内容变高变矮而变。
  const contentY = (a, el) => a.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;

  function setSlack(v) {
    v = v < 0.5 ? 0 : v;
    if (v === slack) return;
    slack = v;
    const s = o.slack && o.slack();
    if (s) s.style.height = slack ? slack.toFixed(2) + 'px' : '';
  }

  // 只取锚点与列高的基准，不碰 lastTop：放手判定要靠它看出「人往上滚了」，这里改了就会把那一下吞掉。
  function baseline(el, th) {
    anchor = th ? pickAnchor(th) : null;
    anchorY = anchor ? contentY(anchor, el) : 0;
    threadH = th ? heightOf(th) : -1;
  }

  // 锚定补偿 + 底部余量。排版之后、绘制之前调（ResizeObserver 回调，或每帧跟随之前）。
  function settle() {
    const el = o.el(), th = o.thread();
    if (!el || !th) return;
    if (!following() || !quiet()) { baseline(el, th); return; }
    const top = el.scrollTop;
    let base = top;
    if (top < lastTop - 0.5) {
      if (el.scrollHeight - el.clientHeight - top > 1) return;   // 人往上滚了：不动、也不改基准，留给放手判定
      base = lastTop;                                          // 贴底时下面变矮被夹小：按原位置算
    } else if (top > lastTop + 0.5) pos = top;                   // 别处挪过（人往下滚、直接到底）：从实际位置接着追
    const a = pickAnchor(th);
    const H = heightOf(th);
    // 量「之上变了多少」用上一帧的锚点：这一帧后面新挂了一段（锚点换人）时，旧锚点之上的变化照样补。
    const ref = anchor && anchor.isConnected ? anchor : null;
    const gAbove = ref ? contentY(ref, el) - anchorY : 0;
    const gBelow = threadH >= 0 ? H - threadH - gAbove : 0;
    if (gBelow < -0.5) slackAt = clock();
    if (gBelow < -0.5 || (slack > 0 && gBelow > 0.5)) setSlack(Math.max(0, slack - gBelow));
    const want = base + gAbove;
    if (Math.abs(want - top) >= 0.25) el.scrollTop = want;
    pos += gAbove;
    lastTop = el.scrollTop;
    anchor = a;
    anchorY = a ? contentY(a, el) : 0;
    threadH = H;
  }

  function step(t) {
    frame = 0;
    const el = o.el();
    if (!el) return;
    const dt = Math.min(MAX_DT, Math.max(0.001, (t - lastT) / 1000));
    lastT = t;
    if (!following()) return;   // 余量留到下次跟底再收：人在中间读时不动排版
    const top0 = el.scrollTop;
    if (top0 < lastTop - 0.5 && el.scrollHeight - el.clientHeight - top0 > 2) { vel = 0; if (o.release) o.release(); return; }
    settle();
    decaySlack(t, dt);
    const target = el.scrollHeight - el.clientHeight;
    if (target - pos > JUMP || (o.reduced && o.reduced())) { pos = target; vel = 0; }
    else [pos, vel] = springStep(pos, vel, target, dt);
    if (pos > target) { pos = target; if (vel > 0) vel = 0; }
    el.scrollTop = pos;
    lastTop = el.scrollTop;
    if (Math.abs(target - pos) < 0.5 && Math.abs(vel) < 6 && !slack) { pos = target; vel = 0; return; }
    frame = raf(step);
  }
  function decaySlack(t, dt) {
    if (slack > 0 && t - slackAt > SLACK_HOLD) setSlack(slack * Math.exp((-dt * 1000) / SLACK_TAU));
  }

  return {
    settle,
    // 内容变了、想跟过去：没在跑就从当前位置起跑（停着时弹簧本来就是静止的）。
    // lastTop 不在这里改：人刚往上滚、scroll 事件还没到时改了它，放手判定就看不出来了。
    kick() {
      if (frame || !following()) return;
      pos = o.el().scrollTop; vel = 0;
      lastT = clock();
      frame = raf(step);
    },
    stop() { if (frame) { caf(frame); frame = 0; } vel = 0; },
    // 别处直接改了位置（到底、手指松开、滚轮）：重新取基准，弹簧从这里静止起步。
    // clear：换了一轮（新消息、切会话），上一轮留下的余量直接撤掉。
    sync(clear = false) {
      const el = o.el();
      if (!el) return;
      if (clear) setSlack(0);
      baseline(el, o.thread());
      pos = lastTop = el.scrollTop; vel = 0;
    },
    get running() { return !!frame; },
    get lastTop() { return lastTop; },
    set lastTop(v) { lastTop = v; },
    get slack() { return slack; },
  };
}
