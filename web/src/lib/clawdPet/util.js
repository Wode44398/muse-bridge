// 桌宠各模块共用的小工具。
export const TICK = 1000 / 12;          // 素材是每秒 12 帧的像素画，一拍 = 一帧
export const rnd = (a, b) => a + Math.random() * (b - a);
export const irnd = (a, b) => Math.floor(rnd(a, b + 1));
export const pick = (a) => a[Math.floor(Math.random() * a.length)];
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
export const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
