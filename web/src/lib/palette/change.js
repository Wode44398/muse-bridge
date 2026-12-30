// 在面板里改一项设置：等到有结果才给回执；要确认的先多走一步。
// 回车、「切换为…」、一句话改设置、撤销都经这里，没有哪条路绕得过确认。
import { t } from '../i18n.js';

/** @param {any} d 见 settings/palette.js @param {any} v @param {boolean} [sure] 已经答应了 */
export async function changeSetting(d, v, sure = false) {
  const prev = d.get(), said = () => t('{name} · {v}', { name: d.label, v: d.text() });
  if (prev === v) return { receipt: { text: said() } };
  const q = sure ? null : d.ask(v);
  if (q) return { flow: { id: 'settings.confirm:' + d.id, label: d.label, icon: 'warn', danger: true, setting: d,
    params: [{ id: 'ok', label: q.title, note: q.body || '', options: () => [{ id: 'yes', label: q.yes, danger: true }, { id: 'no', label: t('取消') }] }],
    run: (_m, a) => (a.ok === 'yes' ? changeSetting(d, v, true) : null) } };
  await d.set(v);
  if (d.get() === prev) return null;   // 有没保存的改动，选了继续编辑：没改，也不算出错
  // 改回去也要确认的不给撤销：撤销没有地方问
  return { receipt: { text: said(), undo: d.ask(prev) ? null : () => d.set(prev) } };
}
