// 安卓系统返回手势的排除区：屏幕左右两缘本来整条都归系统的侧滑返回，贴着边缘放的可拖控件
// （Claude 页的侧栏把手）一按就被系统抢走。手机 App 的壳提供 setGestureExclusion，把控件所在那一小块
// 报给系统（View.setSystemGestureExclusionRects），这一块里起手的滑动就交还给页面。
//
// 系统对排除区有上限（每条边累计 200dp 高，超出的部分不认），所以只报控件本身那一块，
// 控件不在场（换了页、被浮层盖住）必须清掉——留着的话别的页面在这个高度上就滑不出返回了。
// 浏览器和旧版 App 没有这个接口：什么都不做，由调用方自己兜住「同一下滑动两边都接了」的情况。

let last = '';

/** @param {{ left: number, top: number, right: number, bottom: number } | null} rect 视口坐标（CSS 像素）；null = 清掉 */
export function setBackExclusion(rect) {
  const api = typeof window !== 'undefined' ? window.AndroidStore : null;
  if (!api?.setGestureExclusion) return;
  const k = window.devicePixelRatio || 1;
  const v = rect && rect.right > rect.left && rect.bottom > rect.top
    ? [Math.floor(rect.left * k), Math.floor(rect.top * k), Math.ceil(rect.right * k), Math.ceil(rect.bottom * k)]
    : [0, 0, 0, 0];
  const key = v.join(',');
  if (key === last) return;
  last = key;
  try { api.setGestureExclusion(v[0], v[1], v[2], v[3]); } catch {}
}
