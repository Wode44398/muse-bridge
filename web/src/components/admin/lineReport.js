// 公网线路几个组件共用的说法：改动有了结果怎么告诉用户、失败的原因怎么说。
import { saToast } from '../../lib/serverAdmin.svelte.js';
import { errorKind, errorText } from '../../lib/adminUserChange.js';
import { t, tr } from '../../lib/i18n.js';

export const reasonOf = ({ kind, text } = {}) => (kind === 'network' ? t('无法连接服务器') : kind === 'timeout' ? t('请求超时') : kind === 'invalid' ? t('服务器响应无效') : tr(text));
export const reason = (e) => reasonOf({ kind: errorKind(e), text: errorText(e) });

/** 改动有了结果。失败原因已经在页面上说明的（检查没通过、会断开当前连接）由调用方先处理，不走这里。 */
export function reportChange(res, okMsg) {
  if (!res) return;
  if (res.outcome === 'saved') saToast(okMsg);
  else if (res.outcome === 'rejected') saToast(reason(res.error) || t('保存失败'), true);
  else if (res.outcome === 'reverted') saToast(t('更改未生效，已显示服务器上的当前设置'), true);
  else if (res.outcome === 'waiting') saToast(t('服务器尚未响应，正在确认更改是否生效'), true);
  else saToast(t('无法确认更改是否生效，已标记为「尚未核实」'), true);
}
