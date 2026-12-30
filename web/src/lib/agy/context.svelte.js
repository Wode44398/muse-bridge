// 上下文占用与自动压缩点（开口仪表弹层下半）。
//   新对话还没发第一条消息时，按眼下的目标、型号与提示词预设取预计占用（POST /api/agy/draft-context）；
//   压缩点存在 Antigravity 设置里（compactFrac，占整条压缩线的比例，null = 不提前，也是最大值；线有多长由服务端 compact.mjs 定），只有主机账号能调。
import { ui } from '../state.svelte.js';
import { showToast } from '../toast.svelte.js';
import { t, tr } from '../i18n.js';
import { createDraftContext } from '../draftContext.svelte.js';
import { agyApi } from './api.js';
import { groupModels } from './catalog.js';
import { adoptAgySettings } from './settings.svelte.js';
import { agy, fallbackAgyCaps, newChatTarget } from './store.svelte.js';

export const compactPref = $state({ frac: null, can: false });
function adopt(r) { compactPref.frac = r?.compactFrac ?? null; compactPref.can = r?.canTune === true; }

const draft = createDraftContext({
  params: () => (agy.sessionId || ui.offline ? null
    : { ...newChatTarget(), model: agy.model || groupModels(agy.configOptions, fallbackAgyCaps().models).current || '', thoughtLevel: agy.thoughtLevel || '' }),
  load: async (p) => {
    const r = await agyApi.draftContext(p);
    adopt(r);
    return { data: r?.context ? { ...r.context, draft: true } : null };
  },
});
export const refreshDraftContext = (force = false) => draft.refresh(force);

/** 眼前这条对话的占用 { used, size, draft? } | null。新对话、以及第一条刚发出去还没有数的那几秒是预计值 */
export function shownContext() {
  if (agy.contextUsage?.used > 0) return agy.contextUsage;
  return !agy.sessionId || (agy.busy && agy.messages.length <= 2) ? draft.data : agy.contextUsage;
}

/** 已有对话：只取压缩点那一项 */
export async function loadCompactPref() {
  try { adopt(await agyApi.draftContext({ sessionId: agy.sessionId })); } catch {}
}
export async function saveCompactPref(frac) {
  const old = compactPref.frac;
  compactPref.frac = frac;
  try { adoptAgySettings(await agyApi.saveSettings({ compactFrac: frac })); }
  catch (e) { compactPref.frac = old; showToast(tr(e?.body?.error || e?.message) || t('保存失败'), 'err'); }
}
