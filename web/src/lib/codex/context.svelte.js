// 上下文占用与自动压缩点（托盘的环、用量卡）。
//   新对话还没发第一条消息时，按眼下的项目、型号与提示词预设取预计占用（POST /api/codex/draft-context）；
//   压缩点是全局一项设置（settings.behavior.compactFrac，占整个窗口的比例，null = 默认，也是最大值），只有管理员能调。
import { ui } from '../state.svelte.js';
import { showToast } from '../toast.svelte.js';
import { t, tr } from '../i18n.js';
import { createDraftContext } from '../draftContext.svelte.js';
import { codexApi } from './api.js';
import { codex, current } from './store/state.svelte.js';
import { codexPresets } from './promptPresets.svelte.js';
import { cxPop } from './ui.svelte.js';
import { adoptCodexSettings } from './settings.svelte.js';

/** 自动压缩点：frac 存着的比例，can 能不能调 */
export const compactPref = $state({ frac: null, can: false });
function adopt(r) { compactPref.frac = r?.compactFrac ?? null; compactPref.can = r?.canTune === true; }

const draft = createDraftContext({
  params: () => (codex.sessionId || ui.offline ? null
    : { projectId: codex.projectId || undefined, codexModel: codex.model || undefined, codexPromptPreset: codexPresets.draftPreset() || undefined,
      peek: cxPop.id !== 'usage' || undefined }),   // 卡没打开时只画托盘的环，要个大概就行；打开才去量全文
  load: async (p) => {
    const r = await codexApi.draftContext(p);
    adopt(r);
    const c = r?.context;
    return { data: c ? { ...c, pct: c.total ? Math.min(100, c.used / c.total * 100) : 0, draft: true } : null, pending: r?.pending };
  },
});
export const refreshDraftContext = (force = false) => draft.refresh(force);
export const draftContext = () => draft.data;

/** 眼前这条对话的占用 { used, total, pct, draft?, compactAt? } | null；还没发消息的是预计值 */
export const shownContext = () => current().ctx || (codex.sessionId ? null : draft.data);

/** 已有对话：只取压缩点那一项 */
export async function loadCompactPref() {
  try { adopt(await codexApi.draftContext({ sessionId: codex.sessionId })); } catch {}
}
export async function saveCompactPref(frac) {
  const old = compactPref.frac;
  compactPref.frac = frac;
  try { adoptCodexSettings(await codexApi.saveSettings({ behavior: { compactFrac: frac } })); }
  catch (e) { compactPref.frac = old; showToast(tr(e?.body?.error || e?.message) || t('保存失败'), 'err'); }
}

// Codex 只用窗口的 95%，默认在窗口的 90% 处压缩：占「共多少」的 90/95。新对话由服务端直接给准数
const LINE = 90 / 95;
/** 压缩点滑块按哪个窗口、哪个默认点算（lib/compactPoint.js） */
export const compactBasisOf = (ctx) => (ctx?.total ? { max: ctx.total, at: ctx.compactAt || Math.round(ctx.total * LINE), on: true } : null);
