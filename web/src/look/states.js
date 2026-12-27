// 哪种状态画成什么。纯数据与纯函数；字是函数，因为界面语言在启动时才定。
import { t } from '../lib/i18n.js';

// ── 一孔拱的十二种状态 ── 名字与平台 fleet/data/view.js 的 stateOf() 相同。
// 会变的只有这几样：石头实不实（solid）、按时间码到哪（laid）、轮廓虚不虚（dash）、淡不淡（pale）、龙门石什么颜色（key）在不在位（lift）、读不到（lost）
export const STATE = {
  running: { text: () => t('运行中'), solid: 1 },
  starting: { text: () => t('正在启动'), laid: 1 },
  busy: { text: () => t('处理中'), key: 'ink', lift: 1 },
  error: { text: () => t('异常'), key: 'err', lift: 1 },
  waiting: { text: () => t('等待名额'), key: 'warn', lift: 1 },
  asleep: { text: () => t('已休眠') },
  stopped: { text: () => t('已停止') },
  invited: { text: () => t('待激活'), dash: 1 },
  suspended: { text: () => t('已暂停'), pale: 1 },
  expired: { text: () => t('已到期'), key: 'warn' },
  archived: { text: () => t('已归档'), pale: 1 },
  unknown: { text: () => t('状态未知'), lost: 1 },
};
export const stateText = (st) => STATE[st]?.text() ?? '';
/** 待处理的事有多要紧 → 记号的颜色。写 tone（err、warn、ink）或平台给的 sev（critical、warning、info）都认 */
export const toneOf = (n) => ({ critical: 'err', err: 'err', ink: 'ink' })[n?.tone ?? n?.sev] ?? 'warn';

/** 一种状态 → Arch 的属性。不带动画时直接摊进去：<Arch {...drawn('error', { phone })} /> */
export function drawn(st, { phone = false, stale = false, laid = .5 } = {}) {
  const S = STATE[st] ?? {};
  return {
    solid: S.solid && !stale ? 1 : 0, line: S.pale ? .4 : .82, dash: S.dash ? (phone ? 2 : 3.2) : 0, laid: S.laid && !stale ? laid : null,
    tone: S.key ?? '', keyA: S.key ? 1 : 0, lift: S.lift ?? 0, seams: !S.lost, up: phone ? 4.5 : 9,
  };
}

// ── 写操作的结果 ── 名字与 lib/adminUserChange.js 的 runUserChange() 相同，多出来的四种在后面。
// 空心是还没落实，虚线是不确定，实心是已落实，和石头是同一套。delay：半秒内办完的不出字，免得闪一下
const WRITE = {
  saving: { text: () => t('正在保存…'), hollow: true, delay: 400 },
  waiting: { text: () => t('仍在处理…'), hollow: true },
  rejected: { text: (why) => (why ? t('保存失败，已还原：{why}', { why }) : t('保存失败，已还原')), tone: 'err', act: 'retry' },
  reverted: { text: () => t('未生效，已还原'), tone: 'err', act: 'retry' },
  unverified: { text: () => t('尚未核实'), tone: 'warn', dashed: true, act: 'recheck' },
  restart: { text: () => t('重启后生效'), tone: 'warn' },
  invalid: { text: (why) => why, tone: 'err' },
  // 断线时写了一半的字：留着，不当作提交
  unsaved: { text: () => t('尚未保存'), tone: 'warn', act: 'save' },
  // 单独一行没有节、没有页（搜索结果）时，读得怎么样只能写在行上
  unread: { text: () => t('读取失败'), tone: 'err', act: 'retry' },
  outdated: { text: () => t('旧数据'), tone: '', act: 'recheck' },
  // 动作本身没做成（没有旧值可以还原）
  broken: { text: (why) => why || t('操作失败'), tone: 'err', act: 'retry' },
};
WRITE.failed = WRITE.rejected;
export const WRITES = Object.keys(WRITE);
/** state 为空、'ok'、'saved' 时回 null。error 是平台或服务器给的原因 */
export function outcome(state, error = '') {
  const w = WRITE[state]; if (!w) return null;
  return { state, text: w.text(error), tone: w.tone ?? '', hollow: !!w.hollow, dashed: !!w.dashed, delay: w.delay ?? 0, act: w.act ?? '', actText: w.act === 'retry' ? t('重试') : w.act === 'recheck' ? t('重新读取') : w.act === 'save' ? t('保存') : '' };
}
/** 'conflict'：两个值并排让人选。回的是 Ask 用的 ask；onpick(true) = 用自己的值盖掉 */
export const conflictAsk = ({ label, mine, theirs, onpick }) => ({
  q: t('「{label}」已被其他人修改', { label }), t: t('选择要保留的值。'),
  opts: [{ t: t('保留当前值'), d: String(theirs), yes: t('保留') }, { t: t('改为你的值'), d: String(mine), yes: t('覆盖') }], fn: (i) => onpick?.(i === 1),
});
