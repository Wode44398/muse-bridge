import crypto from 'node:crypto';

const caps = new Map();

export function mintBrowserCap(ws) {
  const token = crypto.randomBytes(24).toString('base64url');
  caps.set(token, { ws, touched: Date.now() });
  return token;
}

export function resolveBrowserCap(token) {
  const rec = caps.get(String(token || ''));
  if (!rec) return null;
  rec.touched = Date.now();
  return rec;
}

// 线程 id 出来后把令牌绑到这个会话：浏览器按会话各开一份（新线程的令牌要先铸、线程建好才知道 id）
export function bindBrowserCap(token, session) {
  const rec = caps.get(String(token || ''));
  if (rec) rec.session = String(session || '');
}

export function revokeBrowserCap(token) { if (token) caps.delete(token); }
