// Codex 吉祥物引擎的小工具与常数。

export const G = 2300;                 // 重力（px/s²）
export const NAP_MS = 70000;           // 多久没人理就打盹
export const CANCEL = { cancel: true };  // 脚本被别的脚本顶掉时抛的记号

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const easeIO = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
export const easeOut3 = (t) => 1 - Math.pow(1 - t, 3);
