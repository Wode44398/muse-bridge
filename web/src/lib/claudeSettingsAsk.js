// 设置里往放宽那边拨之前要先确认的几项（注册表 src/config/claude-settings.mjs 写了 confirm 的）：问什么。
// 新设置页、旧的两套外壳用同一份，免得有一处拨了就写。
import { t, tc } from './i18n.js';

/** 把这一项改成 next 之前要不要先问：要就回 { title, body, yes, danger? }，不用问回 null。 */
export function csAsk(key, next) {
  if (key === 'allowBypass' && next) {
    return { title: t('允许绕过权限模式？'), danger: true, yes: t('允许'), body: t('跳过所有权限检查，使 Claude 不间断地工作，适用于修复 lint 错误、生成样板代码等任务。允许 Claude 执行任意命令存在风险，可能导致数据丢失、系统损坏或数据泄露（例如提示注入攻击）。') };
  }
  if (key === 'userOnlyCards' && next === false) {
    return { title: t('关闭「敏感操作须本人批准」？'), yes: tc('confirm', '关闭'), body: t('包括插件标明须由本人批准的操作，以及删除会话、放宽权限。关闭后，助手可以代为批准。') };
  }
  return null;
}
