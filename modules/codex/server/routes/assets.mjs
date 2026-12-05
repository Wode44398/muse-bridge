// GET /api/codex/assets/index → { fonts, lottie, pets, sounds }（只列本机 Codex 桌面版里取得到的）
// GET /api/codex/assets/<font|lottie|pet|sound>/<名字> → 字节（woff2 / json / webp / wav），没有 404。
// 素材是 OpenAI 的，运行时从本机桌面版读，不进仓库；内容随桌面版版本固定，所以给客户端缓存一天。

import { assetIndex, readAsset, MIME } from '../assets/index.mjs';
import { codexCtxOf, replyJson } from './common.mjs';

const PREFIX = '/api/codex/assets/';
const CACHE = 'private, max-age=86400';

export function registerCodexAssetRoutes(router, { identify }) {
  const codexCtx = codexCtxOf(identify);

  router.on('GET', PREFIX + 'index', async (req, res) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    replyJson(res, 200, await assetIndex());
  });

  router.prefix('GET', PREFIX, async (req, res, url) => {
    const ctx = codexCtx(req, res); if (!ctx) return;
    const m = /^([a-z]+)\/([A-Za-z0-9_-]{1,64})$/.exec(url.pathname.slice(PREFIX.length));
    const kind = m?.[1];
    const body = m && Object.hasOwn(MIME, kind) ? await readAsset(kind, m[2]) : null;
    if (!body) { replyJson(res, 404, { error: 'not found' }); return; }
    res.writeHead(200, { 'Content-Type': MIME[kind], 'Content-Length': body.length, 'Cache-Control': CACHE, 'X-Content-Type-Options': 'nosniff' });
    res.end(body);
  });
}
