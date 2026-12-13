// GET /api/usage/stats(?force=1) —— 设置 › 用量：各 agent 按「UTC 纪元小时 × (agent, 模型)」的用量行，外加 Media Studio 的生成量。
// 鉴权同 GET /api/claude/code-stats：只给本人的数据（管理员 = 主机上的，成员 = 自己沙箱里的）；公开分享 / 未登录 401，快照访客 403。
// 返回：{ generatedAt, hour0, lanes: [{ agent, model }], rows: [[小时, 车道, 未缓存输入, 缓存读, 缓存写, 输出, 请求数, 会话数]],
//         media: [[小时, 图片, 视频秒, 语音秒, 音乐首]], caps: { cacheWrite: [agent…] }, sources: { <来源>: { ok, files, ms, reason? } } }
// 各家口径与换算见 runtime/usage-stats/ 下各解析器的文件头。
import { contextFor } from '../runtime/identity.mjs';
import { getUsageStats } from '../runtime/usage-stats.mjs';

export function registerUsageStatsRoutes(router, { identify }) {
  router.on('GET', '/api/usage/stats', async (req, res, url) => {
    const who = identify(req);
    const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
    if (who.kind === 'none' || who.kind === 'share') return json(401, { error: 'unauthorized' });
    const ctx = contextFor(who);
    if (ctx.kind !== 'admin' && ctx.kind !== 'user') return json(403, { error: 'forbidden' });
    try { json(200, await getUsageStats(ctx, { force: url.searchParams.get('force') === '1' })); }
    catch (e) { json(500, { error: String((e && e.message) || e) }); }
  });
}
