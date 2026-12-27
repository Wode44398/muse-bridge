// 没有能用的账号时，输入框上方那一条写什么、给哪几颗按钮。Claude 与 Codex 两页共用（Antigravity 有自己的横幅）。
// b 由服务端随「现在用的是谁」一起给：{ title, message, go, key }。title / message 与硬发一条时报的一样；
// go：'add' 可以登录自己的 | 'fix' 去账号页处理 | '' 只能找管理员；key：能改用自己在模型中心填的 API Key。
import { t, tr } from './i18n.js';

const NAME = { claude: 'Claude', codex: 'Codex' };

/**
 * @param {((to: string) => void) | null} open 打开设置的某一页；null = 这个窗口没有设置页（拖出去的独立窗口）：不给按钮，说明里写着去哪
 * @returns {{ title: string, message: string, acts: { label: string, run: () => void }[] }}
 */
export function noAccountView(agent, b, open) {
  const acts = [];
  if (open && b.go) acts.push({ label: b.go === 'add' ? t('登录账号') : t('账号设置'), run: () => open(`agents/${agent}/accounts`) });
  if (open && b.key) acts.push({ label: t('模型中心'), run: () => open('model-hub') });
  if (open && b.go === 'add') return { title: t('尚未登录 {name} 账号', { name: NAME[agent] }), message: '', acts };
  return { title: tr(b.title), message: tr(b.message), acts };
}
