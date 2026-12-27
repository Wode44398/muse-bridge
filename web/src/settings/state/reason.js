// 请求没成，换成给人看的一句：先看是没连上、超时还是回答不像样，再用服务器说的原话。
import { errorKind, errorText } from '../../lib/adminUserChange.js';
import { copyText } from '../../lib/clipboard.js';
import { t, tr } from '../../lib/i18n.js';

/** 地址、路径写在第二行的那几行：没有值可带，复制自己来。没复制成要说 @param {string} s */
export async function copyOr(s) { if (!(await copyText(s))) throw Object.assign(new Error(t('复制失败')), { rejected: true }); }
/** @param {unknown} e @param {string} [otherwise] 什么都没说时写什么 */
export function reasonOf(e, otherwise = '') {
  const kind = errorKind(e);
  return kind === 'network' ? t('无法连接服务器') : kind === 'timeout' ? t('请求超时') : kind === 'invalid' ? t('服务器响应无效') : tr(errorText(e)) || otherwise || t('操作失败');
}
