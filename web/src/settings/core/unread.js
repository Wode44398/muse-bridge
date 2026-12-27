// @ts-check
// 一项的值读到了没有。没读到的不能照着空值画：开关会画成「关闭」，数字会画成「不限」。
/** 'loading' 还在读或还没去读；'failed' 读取失败又没有旧数据；'' 读到了（包括旧数据） @param {import('../manifest/types').Cell | null | undefined} cell @returns {'' | 'loading' | 'failed'} */
export function unread(cell) {
  if (!cell || cell.value !== undefined || cell.load === 'ready' || cell.load === 'stale') return '';
  return cell.load === 'failed' ? 'failed' : 'loading';
}
