// Clawd 桌宠的小音效（和像素帧是同一批原版资源）：名字 → 地址。声音默认关，打开了才会加载这个模块。
const URLS = import.meta.glob('../assets/mascot/sfx/*.mp3', { eager: true, query: '?url', import: 'default' });
export const CLAWD_SFX = Object.fromEntries(Object.entries(URLS).map(([p, url]) => [p.slice(p.lastIndexOf('/') + 1, -4), url]));
