// 插件工具给 dimensio（插件接口四期）：一个无状态的 HTTP MCP 端点 /agent/mcp/plugins。
//
// 插件登记的工具 / 提示（ctx.tools.add，或 ctx.claude.tool / prompt 带 agents 含 'dimensio'）在这里以 MCP 工具出现；
// harness 被 bridge 拉起时自带一个「bridge 插件」连接器指向这里（harness/server/extensions.ts），和扩展中心的连接器走同一套
// MCP 客户端：会话建立时拍基线、只读工具（access:'read'）免审批、其余按 dimensio 的权限档。
//
// 鉴权：同机实例凭据（agent-api/instance-auth.mjs instanceCaller：管理员实例 = 主机密钥，成员实例 = 按人铸的令牌），
// 只认本机直连。工具按身份过滤 who（host / members），和 Claude 那边同一套口径；插件沙箱、快照访客不会走到这里。
// 每个请求现建一个 McpServer（无状态），插件开关 / 重载后下一次列工具就是新的。
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { agentContributions, shapeOf, withDefaults, toResult } from './claude-tools.mjs';
import { instanceCaller } from '../agent-api/instance-auth.mjs';
import { readBody } from '../runtime/body.mjs';
import { emitBridgeEvent, ownerOf } from './events.mjs';
import { notePush } from '../runtime/push-notices.mjs';
import { getModule } from '../modules/registry.mjs';
import { noteWrites } from '../collab/memory/index.mjs';

export const AGENT_MCP_PATH = '/agent/mcp/plugins';

const bearer = (req) => { const m = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || '')); return m ? m[1].trim() : ''; };

/** 这个身份在 dimensio 里能用的插件工具与说明：{ tools: [{ owner, spec }], prompt }。 */
export const dimensioContributions = (turn) => agentContributions('dimensio', turn);

// MCP 工具名：<插件>__<工具>（连字符换下划线），dimensio 那边再加连接器前缀
const toolNameOf = (owner, name) => `${owner.replace(/-/g, '_')}__${name}`.slice(0, 60);

// 端点同时给 dimensio（缺省）与 Codex（?agent=codex，经 modules/codex 的 stdio 转发，六期）
const ENDPOINT_AGENTS = new Set(['dimensio', 'codex']);
function buildServer(turn) {
  const { tools, prompts } = agentContributions(turn.agent, turn);
  const server = new McpServer(
    { name: 'bridge-plugins', version: '1.0.0' },
    { capabilities: { tools: {} }, ...(prompts.length ? { instructions: prompts.join('\n\n').slice(0, 20_000) } : {}) },
  );
  const seen = new Set();
  for (const { owner, spec } of tools) {
    const name = toolNameOf(owner, spec.name);
    if (seen.has(name)) continue;
    seen.add(name);
    server.registerTool(name, {
      title: `${owner} · ${spec.name}`,
      description: spec.description || spec.name,
      inputSchema: shapeOf(spec.params),
      annotations: { readOnlyHint: spec.access === 'read', destructiveHint: spec.access === 'danger' },
    }, async (args) => {
      try { return toResult(await spec.handler(withDefaults(spec.params, args), turn)); }
      catch (e) { return { content: [{ type: 'text', text: '发生错误：' + String(e?.message || e) }], isError: true }; }
    });
  }
  return server;
}

export function registerAgentMcpRoute(router) {
  const handle = async (req, res) => {
    const who = instanceCaller(req, bearer(req));
    if (!who) {
      res.writeHead(who === null ? 403 : 401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: who === null ? 'forbidden' : 'unauthorized' }));
      return;
    }
    let agent = 'dimensio';
    try { const a = new URL(req.url, 'http://x').searchParams.get('agent'); if (a && ENDPOINT_AGENTS.has(a)) agent = a; } catch {}
    const sid = req.headers['x-dimensio-session'] || req.headers['x-bridge-session'] || '';
    const turn = { kind: 'chat', agent, ctx: who.ctx, snap: null, sessionId: String(sid) || null, instance: who.instance };
    let body;
    if (req.method === 'POST') {
      try { body = JSON.parse((await readBody(req, 4 * 1024 * 1024)) || 'null'); }
      catch { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'bad json' })); return; }
    }
    const server = buildServer(turn);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (e) {
      if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: String(e?.message || e) })); }
    }
  };
  // dimensio 回报回合（harness/server/bridge-events.ts）→ 插件订阅的 turn.start / turn.end（agent: 'dimensio'）
  const events = async (req, res) => {
    const who = instanceCaller(req, bearer(req));
    const reply = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (!who) return reply(who === null ? 403 : 401, { error: 'unauthorized' });
    let b;
    try { b = JSON.parse((await readBody(req, 64 * 1024)) || '{}'); } catch { return reply(400, { error: 'bad json' }); }
    if (!DIMENSIO_EVENTS.has(b?.event)) return reply(400, { error: 'unknown event' });
    const p = b.payload && typeof b.payload === 'object' ? b.payload : {};
    // dimensio 要提醒人（在等批准 / 回答 / 审计划、一轮做完，按它自己的通知偏好）：落到这个实例主人名下的推送
    //（手机 App 后台服务轮询的 pushes + 插件登记的通知渠道）。会话 id 是 dimensio 的，不当 Claude 会话 id 传
    if (b.event === 'notify') {
      const message = String(p.message || '').slice(0, 300);
      if (!message.trim() || !who.ctx?.key) return reply(400, { error: 'empty notice' });
      const item = notePush(who.ctx.key, { sessionId: null, message, title: String(p.title || 'dimensio').slice(0, 120), level: p.level === 'warn' ? 'warn' : 'info' });
      return reply(200, { ok: Boolean(item) });
    }
    // 会话状态（开工 / 收工 / 等人 / 标题 / 最近一步）：给跨 agent 协作的在跑表，按这个实例主人的账号缓存（dimensio 扩展
    // runtime/collab-live.mjs）。不进插件事件——插件订阅的还是 turn.start / turn.end 那一对。
    if (b.event === 'session.state') {
      if (who.instance !== 'dimensio') return reply(403, { error: 'only dimensio' });
      if (!who.ctx?.key) return reply(400, { error: 'no owner' });
      let ok = false;
      try { const fn = getModule('dimensio')?.noteHarnessState; ok = typeof fn === 'function' ? fn(who.ctx.key, p) === true : false; }
      catch (e) { console.warn('[collab] dimensio 会话状态没记上：', e?.message || e); }
      return reply(200, { ok });
    }
    // 共用记忆的写入回执（协作第 5 期 M1；复核三起分两种，只含落在协作记忆目录里的）：
    //   · 即时回执（live: true，harness 在每个改文件的工具完成那一刻报，collab-memory.ts collabMemoryLive）：files 是 [{ path, at }]，
    //     at = 工具完成的时刻（毫秒）→ noteWrites(via 'tool')，每一项的 at 原样带过去（内核收下时当场算内容哈希；送达比 at 晚太多的只当参考）。
    //     at 不是合理的毫秒时刻（不是有限整数、早于 2020 年、比现在还晚 1 分钟以上）就丢掉这个字段，路径照收——但这一项降为参考
    //     （via 'event'）：只有带合理时刻的才当即时回执。
    //   · 轮末回执（不带 live；老 harness 只会发这种）：files 是路径字符串 → via 'event'，只作参考、永远不确定。
    // 老 bridge 收到即时回执：只收字符串，对象形状的 files 全被滤掉 → 400 no files → harness 算没送到、轮末照旧补报（退回不确定）。
    // 只认 dimensio 实例（同 session.state）；记到这个实例主人的账号下。不进插件事件。
    if (b.event === 'memory.write') {
      if (who.instance !== 'dimensio') return reply(403, { error: 'only dimensio' });
      if (!who.ctx?.dataDir) return reply(400, { error: 'no owner' });
      const sid = typeof p.sessionId === 'string' && MEMORY_SID_RE.test(p.sessionId) ? p.sessionId : '';
      const { live, files } = memoryWriteFiles(p, Date.now());
      if (!files.length) return reply(400, { error: 'no files' });
      let noted = 0;
      // 这一轮的来源（harness 带的 origin：user / session / auto；不认识的、老 harness 没带的当没给）
      const origin = MEMORY_ORIGINS.has(p.origin) ? p.origin : undefined;
      // 即时回执里没带合理时刻的那几项降为参考（via 'event'）：没有事件时刻内核就按「收下的这一刻」算，反而成了最可信的（收尾复核）
      const timed = live ? files.filter((f) => f && typeof f === 'object' && Number.isFinite(f.at)) : [];
      const loose = live ? files.filter((f) => !(f && typeof f === 'object' && Number.isFinite(f.at))) : files;
      const base = { agent: 'dimensio', sid: sid || null, ...(origin ? { origin } : {}) };
      try {
        if (timed.length) noted += noteWrites(who.ctx, { ...base, files: timed, via: 'tool' }) || 0;
        if (loose.length) noted += noteWrites(who.ctx, { ...base, files: loose, via: 'event' }) || 0;
      } catch (e) { console.warn('[collab] dimensio 的记忆回执没记上：', e?.message || e); }
      return reply(200, { ok: true, noted, ...(live ? { live: true } : {}) });
    }
    emitBridgeEvent(b.event, { ...p, agent: 'dimensio', kind: typeof p.kind === 'string' ? p.kind : 'chat', owner: ownerOf(who.ctx) });
    reply(200, { ok: true });
  };
  // 路由按路径精确匹配（查询串 ?agent= 不影响）
  return [router.on('POST', AGENT_MCP_PATH, handle), router.on('GET', AGENT_MCP_PATH, handle), router.on('DELETE', AGENT_MCP_PATH, handle),
    router.on('POST', '/agent/events', events)];
}
const DIMENSIO_EVENTS = new Set(['turn.start', 'turn.end', 'notify', 'session.state', 'memory.write']);
// memory.write 的上限：一次最多 200 个路径、每个最长 1024 字（请求体本身另有 64KB 上限）
const MEMORY_FILES_MAX = 200;
const MEMORY_PATH_MAX = 1024;
const MEMORY_SID_RE = /^[A-Za-z0-9_-]{8,100}$/;
const MEMORY_ORIGINS = new Set(['user', 'session', 'auto']);
// 即时回执每一项的 at（工具完成的时刻，毫秒）：有限整数、不早于 2020-01-01、不晚于收下时刻 1 分钟以上（两边同机，留一点时钟余量）。
// 早得离谱的不在这里拦——送达太晚的由内核判（只当参考）
const MEMORY_AT_MIN = Date.UTC(2020, 0, 1);
const MEMORY_AT_FUTURE_MS = 60_000;
const memoryAtOk = (at, now) => Number.isSafeInteger(at) && at >= MEMORY_AT_MIN && at <= now + MEMORY_AT_FUTURE_MS;
const memoryPathOk = (x) => typeof x === 'string' && x.length > 0 && x.length <= MEMORY_PATH_MAX;
/**
 * memory.write 的 payload → { live, files }（白名单与上限：最多 200 项、路径 1..1024 字）。轮末回执只收路径字符串；即时回执（live: true）
 * 另认 { path, at } 对象——只取这两个字段，at 不合理就丢掉这个字段（路径照收）。导出给测试。
 */
export function memoryWriteFiles(p, now) {
  const live = p?.live === true;
  const files = (Array.isArray(p?.files) ? p.files : []).slice(0, MEMORY_FILES_MAX).flatMap((f) => {
    if (memoryPathOk(f)) return [f];
    if (!live || !f || typeof f !== 'object' || !memoryPathOk(f.path)) return [];
    return [{ path: f.path, ...(memoryAtOk(f.at, now) ? { at: f.at } : {}) }];
  });
  return { live, files };
}
