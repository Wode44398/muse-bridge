// 列表里的行自己的动静：新出现的淡进来；操作做完，相邻的行弹簧补位（越过别的行的那一条不飞，在新位置淡入）。
// 这里只算每一行此刻该淡多少、挪多少，样式由面板的驱动一起写——一行上只许有一个人写 opacity / transform。
const JUMP = 76;   // 一次挪动超过这么多像素就算「越过了别的行」

/** drive：面板的驱动；rows()：此刻的行与小标题；busy()：面板正在开合（由整体的进场管，不另起） */
export function createRowFx(drive, { rows, busy }) {
  const fades = new Map(), flips = new Map();
  let keep = null;
  const fadeIn = (el, ms) => { const tw = drive.tween(); tw.start(ms); fades.set(el, tw); };
  return {
    /** 这一行此刻还在动：{ o 不透明度, y 往下挪多少 }；没在动回 null */
    of(el) { const f = fades.get(el), s = flips.get(el); return f || s ? { o: f ? f.p : 1, y: s ? s.x : 0 } : null; },
    /** 逐个过一遍正在动的行，动完的拿掉。每帧调一次，返回这一帧要写样式的行（刚动完的也在里面，写回原样） */
    sweep() {
      const touched = new Set();
      for (const [el, tw] of fades) { touched.add(el); if (!tw.live || !el.isConnected) { fades.delete(el); drive.drop(tw); } }
      for (const [el, sp] of flips) { touched.add(el); if (sp.idle || !el.isConnected) { flips.delete(el); drive.drop(sp); } }
      return touched;
    },
    clear() { for (const x of [...fades.values(), ...flips.values()]) drive.drop(x); fades.clear(); flips.clear(); },
    /** Svelte action：挂在每一行上。key：这一行的键 */
    enter(node, key) {
      if (busy() || keep?.has(key)) return;
      node.style.opacity = '0';
      fadeIn(node, 120);
      drive.wake();
    },
    /** 会改数据的操作都经这里：记下每行原来在哪，改完后补位 */
    async mutate(fn, settled) {
      const before = new Map();
      for (const el of rows()) { const b = el.getBoundingClientRect(); before.set(el.dataset.k, [b.left, b.top]); }
      keep = new Set(before.keys());
      await fn();
      await settled();
      keep = null;
      for (const el of rows()) {
        const was = before.get(el.dataset.k);
        if (was == null) continue;
        const b = el.getBoundingClientRect(), d = was[1] - b.top, side = Math.abs(was[0] - b.left) > 40;   // side：换到另一列去了
        if (!side && Math.abs(d) < 1) continue;
        if (side || Math.abs(d) > JUMP) { el.style.opacity = '0'; fadeIn(el, 180); continue; }
        const sp = drive.spring(d, 360, 0.9, 0.3);
        sp.to = 0;
        flips.set(el, sp);
        el.style.transform = `translate3d(0, ${d.toFixed(2)}px, 0)`;
      }
      drive.wake(1);
    },
  };
}
