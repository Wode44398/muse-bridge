// 适配层 · Claude Code 页里只存本机的几项（bridge-prefs），未登录也能改。
import { prefs, savePrefs } from '../../lib/state.svelte.js';
import { MARKS } from '../../lib/settings/common.js';
import { MARK_ART } from '../panels/agent/marks.js';
import { ready } from './cell.js';

/** 「切换到手动模式前确认」里勾过「不再询问」的记号，删掉它就重新开始问（claude/PermissionModePicker.svelte） */
const NOASK = 'bridge-perm-manual-noask';
const asked = () => { try { return !localStorage.getItem(NOASK); } catch { return true; } };
let manual = $state(asked());
/** 这一次打开设置里刚恢复的：行留着、开关是开的，不会点一下就整行消失 */
let restored = $state(false);

const BOOL = { worktree: () => prefs.worktree, tokRate: () => prefs.tokRate, clawd: () => prefs.clawd.on };

/** @type {import('../manifest/types').Adapter} */
export default {
  id: 'claudeLocal', local: true, standalone: true,
  async load() { manual = asked(); return true; },
  open() { restored = false; },
  cell(key) {
    if (Object.hasOwn(BOOL, key)) return ready(!!BOOL[key]());
    if (key === 'mark') return ready(prefs.claudeMark, { options: MARKS.map((m) => ({ value: m.value, label: m.label(), art: MARK_ART[m.value] })) });
    if (key === 'manualAsk') return ready(manual);
    if (key === 'manualShow') return ready(!manual || restored);
    return undefined;
  },
  async send(key, v) {
    if (key === 'manualAsk') { if (v) { localStorage.removeItem(NOASK); restored = true; } else localStorage.setItem(NOASK, '1'); manual = asked(); return {}; }
    if (key === 'mark') prefs.claudeMark = v;
    else if (key === 'clawd') prefs.clawd.on = !!v;
    else prefs[key] = !!v;
    savePrefs();
    return {};
  },
};
