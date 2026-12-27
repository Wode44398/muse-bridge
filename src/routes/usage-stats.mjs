// GET /api/usage/stats(?force=1) —— 设置 › 用量：各 agent 按「UTC 纪元小时 × (agent, 模型)」的用量行，外加 Media Studio 的生成量。
// 鉴权同 GET /api/claude/code-stats：只给本人的数据（管理员 = 主机上的，成员 = 自己沙箱里的）；公开分享 / 未登录 401，插件沙箱 403。
// 返回：{ generatedAt, hour0, lanes: [{ agent, model }], rows: [[小时, 车道, 未缓存输入, 缓存读, 缓存写, 输出, 请求数, 会话数]],
//         media: [[小时, 图片, 视频秒, 语音秒, 音乐首]], caps: { cacheWrite: [agent…] }, sources: { <来源>: { ok, files, ms, reason? } } }
// 各家口径与换算见 runtime/usage-stats/ 下各解析器的文件头。
// 成员的 lanes 每条多一个 side（'s' 服主提供的 / 'o' 自己的 / '' 来源未记录），media 每行多最后一项同义；几份相加等于总数。
//
// GET /api/usage/members —— 服主看每个成员用了多少（只有多用户服务器的管理员）。服主提供的逐小时给，来源未记录的单列；
// 成员自己账号的只给几个总数，不给分页、模型、账号、服务（成员添加账号的页面写明了这一点）。
// 返回：{ generatedAt, members: [{ id, name, shared: [[小时, token]], unknown: [[小时, token]], own: { d1, d7, d30, all } }] }
import { contextFor, userIdentity } from '../runtime/identity.mjs';
import { getUsageStats } from '../runtime/usage-stats.mjs';
import { FEATURES } from '../config/index.mjs';
import { listUsers } from '../users.mjs';

/** 一个成员的统计 → 服主看得到的那几样。 */
export function memberShare(stats, now = Date.now()) {
  const out = { shared: new Map(), unknown: new Map(), own: { d1: 0, d7: 0, d30: 0, all: 0 } };
  const hour = Math.floor(now / 3600000);
  for (const r of stats.rows) {
    const side = stats.lanes[r[1]].side, n = r[2] + r[3] + r[4] + r[5];
    if (side === 'o') {
      out.own.all += n;
      for (const [k, d] of [['d1', 1], ['d7', 7], ['d30', 30]]) if (r[0] > hour - d * 24) out.own[k] += n;
    } else { const m = side === 's' ? out.shared : out.unknown; m.set(r[0], (m.get(r[0]) || 0) + n); }
  }
  return { shared: [...out.shared], unknown: [...out.unknown], own: out.own };
}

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

  router.on('GET', '/api/usage/members', async (req, res) => {
    const who = identify(req);
    const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
    if (who.kind !== 'admin') return json(who.kind === 'none' ? 401 : 403, { error: 'forbidden' });
    if (!FEATURES.multiUser) return json(404, { error: 'not found' });
    const members = [];
    // 一个一个来：第一次可能要从头扫某个人的全部记录
    for (const u of listUsers()) {
      const id = userIdentity(u.id || u.name, { allowDisabled: true });
      if (!id) continue;
      try { members.push({ id: u.id, name: u.name, ...memberShare(await getUsageStats(contextFor(id))) }); }
      catch (e) { members.push({ id: u.id, name: u.name, error: true }); console.warn('[usage-stats] 读不出', u.id, e?.message || e); }
    }
    json(200, { generatedAt: Date.now(), members });
  });
}
