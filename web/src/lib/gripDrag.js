// 拖把手改宽度 / 比例的共用底子：分栏把手、卡片之间的缝、表头列宽都走这里。四个分页都用，dimensio 的前端经相对路径引同一份。
//
// 各处自己挂监听时出过「把手粘在鼠标上、怎么点都松不开」：松手不一定送得到网页（系统截图、别的窗口、远程控制都可能把它截走），
// 移动时又没人看按键还在不在；用户再点一下想松开，指针捕获还在把手上，于是叠上第二套监听，收尾只摘得掉一套。
// 所以这里保证三件事：移动时发现按键已经松了就当场收尾；收尾恰好一次、监听一定摘干净；新的一次起拖先收掉没收尾的那次。

let stopCurrent = null;

/**
 * 在把手的 pointerdown 里调用。只认主指针的左键（触屏、笔尖同样是 button 0），别的键不起拖、返回 false。
 * move(ev)：按着移动的每一下；end()：收尾，一次拖动恰好一次。
 * 返回 true 之后再置「拖动中」的状态：上一次没收尾的会在这里面先跑它的 end()，早置会被它清掉。
 */
export function dragGrip(e, { move, end }) {
  if (e.button !== 0 || e.isPrimary === false) return false;
  stopCurrent?.();
  e.preventDefault();
  const el = e.currentTarget, pid = e.pointerId, opt = { capture: true };
  // 捕获之后，滑进 iframe（文件卡的网页预览）时移动和松手仍然发给把手，不会被那份文档吞掉
  try { el.setPointerCapture(pid); } catch {}
  document.body.style.userSelect = 'none';

  const onMove = (ev) => {
    if (ev.pointerId !== pid) return;
    if (!(ev.buttons & 1)) { stop(); return; }
    move(ev);
  };
  const onUp = (ev) => { if (ev.pointerId === pid) stop(); };
  // 同一只鼠标换到另一根把手时，旧把手的失去捕获也带着同一个 pointerId，不能算到这一次头上。把手被卸载时事件发在 document 上
  const onLost = (ev) => { if (ev.pointerId === pid && (ev.target === el || !el.isConnected)) stop(); };
  function stop() {
    if (stopCurrent !== stop) return;
    stopCurrent = null;
    window.removeEventListener('pointermove', onMove, opt);
    window.removeEventListener('pointerup', onUp, opt);
    window.removeEventListener('pointercancel', onUp, opt);
    window.removeEventListener('lostpointercapture', onLost, opt);
    document.body.style.userSelect = '';
    try { el.releasePointerCapture(pid); } catch {}
    end();
  }
  stopCurrent = stop;
  window.addEventListener('pointermove', onMove, opt);
  window.addEventListener('pointerup', onUp, opt);
  window.addEventListener('pointercancel', onUp, opt);
  window.addEventListener('lostpointercapture', onLost, opt);
  return true;
}
