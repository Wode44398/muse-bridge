// 工作台自己的状态（只在 components/studio/bench/** 里用；和外壳共用的那几样在 store.svelte.js）。
// 换一件作品、关工作台时 resetBench() 回到初始。
import { t } from '../../../lib/i18n.js';

/** 抠图 / 矢量 / 画幅的默认提示词（面板里可改） */
export const defaultPrompt = (tool) => ({
  cutout: t('把主体完整抠出来，背景透明，边缘干净'),
  vector: t('转成分层 SVG，保留构图、配色和文字'),
  reframe: t('把画面扩展到新的画幅，主体和风格保持不变，补出的部分自然衔接'),
}[tool] || '');

const fresh = () => ({
  tool: '',              // 当前工具（'' = 还没定，由 Bench 按能力挑第一个）
  selMode: 'brush',      // 选取的画法：brush 涂抹 · lasso 画圈
  brush: 1,              // 笔刷档（0–3）
  strokes: [],           // 画着的蒙版（原图像素坐标）
  maskFor: '',           // 蒙版画在哪一版上（作品 id）；换版本就清
  undo: [],              // 蒙版的撤销栈（每步是一份笔画快照）
  pct: 100,              // 画面此刻的显示倍率（%），右上胶囊显示
  zoomed: false,         // 放大了（不在「适应」）
  ratio: '',             // 画幅：选中的新比例（画布上预览新画框）
  tier: '',              // 放大：选中的档位
  prompts: { cutout: '', vector: '', reframe: '' },
  cutBg: 'checker',      // 透明的那一版用什么底看：checker 棋盘 · light 白 · dark 墨
  comparing: false,      // 按着对照键：画面上盖着上一版
});

export const bw = $state(fresh());

export function resetBench() {
  Object.assign(bw, fresh());
}

/** 记一步撤销（变动前调；最多 40 步） */
export function snapStrokes() {
  bw.undo = [...bw.undo.slice(-39), bw.strokes.map((s) => ({ ...s, pts: s.pts }))];
}
export function undoStroke() {
  if (!bw.undo.length) return false;
  bw.strokes = bw.undo[bw.undo.length - 1];
  bw.undo = bw.undo.slice(0, -1);
  return true;
}
export function clearStrokes({ record = true } = {}) {
  if (!bw.strokes.length) return;
  if (record) snapStrokes();
  bw.strokes = [];
}

// 画布登记进来的控制柄（缩放 / 适应），右上胶囊和键盘调它；不是响应式状态
export const benchCtl = { zoomBy: null, zoomToggle: null, zoomFit: null, zoomOne: null };
