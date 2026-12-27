// 首页的服务器摘要：运行多久、版本、当前线路、成员数。每样取不到就不写，不猜。
import { me, ui } from '../../lib/state.svelte.js';
import { t } from '../../lib/i18n.js';
import { lineState, onLinesChange, raceLines } from '../../lib/server.js';
import { loadUsers, sa } from '../../lib/serverAdmin.svelte.js';
import { fmtUptime } from '../../lib/settings/common.js';
import { info } from './server.svelte.js';

const S = $state({ lines: lineState() });
/** 首页在场时：跟着线路变，测一次耗时。回收尾函数 @param {{ members: boolean }} o members：这个身份看得见成员名单 */
export function watchBrief({ members }) {
  if (me.kind !== 'none') info.read();
  if (members && !sa.usersLoading) loadUsers();   // 左栏的人数也读它，正读着就等那一次
  S.lines = lineState();
  const off = onLinesChange(() => { S.lines = lineState(); });
  raceLines();
  return off;
}
/** 页名下面那一行：运行中、多久、版本。断线时只剩版本 */
export function statusWords() {
  const v = info.value, up = v?.server?.uptimeSec;
  return [ui.offline ? { text: t('已断开'), tone: 'err' } : v ? t('运行中') : '', !ui.offline && up ? fmtUptime(up + (Date.now() - info.at) / 1000) : '', v?.server?.version || v?.app?.name || ''].filter(Boolean);
}
/** 当前线路：主机名、耗时（毫秒，没测过是 0）、几条线路各自的耗时，画小月门用 */
export function lineBrief() {
  const cur = S.lines.lines.find((l) => l.active), host = String(S.lines.current || '').replace(/^https?:\/\//, '');
  return host ? { host, ms: cur?.ok ? cur.ms : 0, all: S.lines.lines.filter((l) => l.ok && !l.active).map((l) => l.ms) } : null;
}
export const memberCount = () => sa.users?.length || 0;
