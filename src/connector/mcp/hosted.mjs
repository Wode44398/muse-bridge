// 连接器 · 复用 bridge 里 Claude 的进程内工具：设备（用户的电脑）、无头浏览器、共享终端、工作区协同、媒体生成、插件工具。
// 做法同 agy / Codex 的工具中枢：每次调用按这条授权现场实例化那一组的进程内 MCP（src/mcp/*-tools.mjs），经内存传输调用——
// 行为、参数表、浏览器 / 终端的池键都和 Claude 那边一样，不另写一份。清单按（身份, 组）缓存一分钟（参数表是静态的）。
// 每组给出：对外的工具名、哪个授权档能用、这一下要不要在 bridge 里批（risk）。

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { pluginOn } from '../../plugins/state.mjs';
import { scopeOf, poolRef } from '../../runtime/principal.mjs';
import { devicesEnabled, ownDevices } from '../../runtime/devices.mjs';
import { makeBrowserMcp } from '../../mcp/browser-tools.mjs';
import { makeTerminalMcp } from '../../mcp/terminal-tools.mjs';
import { makeWorkspaceMcp } from '../../mcp/workspace-tools.mjs';
import { makeDeviceMcp } from '../../mcp/device-tools.mjs';
import { moduleClaudeMcp } from '../../modules/registry.mjs';
import { pluginClaudeTurn } from '../../plugins/claude-tools.mjs';
import { setGrantDevice } from '../grants.mjs';
import { shadowGen, reword, rewordResult, safeToolName, oneLine, briefArgs } from './common.mjs';
import { isSensitiveRemotePath } from './sensitive.mjs';

const CALL_BUDGET_SEC = 150;
const LIST_TTL_MS = 60_000;

// 设备工具认的「会话连接」：这条授权自己选过的（devices use=…）> 设置里的默认设备 > 设备工具自己的规则
const linkOf = (conn) => conn.grant?.device || conn.settings?.defaultDevice || '';

const READ_BROWSER = new Set(['read_page', 'screenshot', 'console', 'tabs', 'browsers', 'wait_for', 'find', 'network', 'page_text']);
const READ_FILES = new Set(['read', 'list', 'glob', 'grep', 'stat']);
const READ_TERMINAL = new Set(['status', 'read', 'wait']);

// 单次调用的时长夹到约 150 秒：claude.ai 那头整次调用约 4 分钟就断
function fitBudget(group, tool, args) {
  const a = args && typeof args === 'object' ? { ...args } : {};
  const cap = (k, max) => { const n = Number(a[k]); if (Number.isFinite(n) && n > max) a[k] = max; };
  if (group === 'terminal') { cap('waitSec', CALL_BUDGET_SEC); cap('quietSec', CALL_BUDGET_SEC); }
  if (group === 'device' && tool === 'shell') cap('timeoutMs', CALL_BUDGET_SEC * 1000);
  return a;
}

function deviceRisk(tool, a) {
  const on = a.device ? `（${a.device}）` : '';
  if (tool === 'devices' || tool === 'inspect') return null;
  if (tool === 'act') {
    if (a.action === 'wait') return null;
    const what = a.action === 'type' ? `输入「${oneLine(a.text, 80)}」` : a.action === 'key' ? `按键 ${a.keys || a.key || ''}` : a.action === 'launch' ? `打开 ${a.target || a.app || a.path || ''}` : a.action === 'batch' ? `连续 ${Array.isArray(a.actions) ? a.actions.length : ''} 步操作` : `${a.action}${a.window ? ' · ' + a.window : ''}${a.x != null ? ` (${a.x},${a.y})` : ''}${a.text ? ' · ' + oneLine(a.text, 60) : ''}`;
    return { title: '操作电脑桌面' + on, summary: what, key: 'device_act' };
  }
  if (tool === 'shell') return { title: '在电脑上执行命令' + on, summary: oneLine(a.command, 400), key: 'device_shell' };
  if (tool === 'files') {
    if (READ_FILES.has(a.action) && !isSensitiveRemotePath(a.path)) return null;
    if (READ_FILES.has(a.action)) return { title: '读取电脑上的敏感文件' + on, summary: `${a.action} ${a.path}`, key: 'device_files_sensitive' };
    return { title: '修改电脑上的文件' + on, summary: `${a.action} ${a.path || a.from || ''}${a.to ? ' → ' + a.to : ''}`, key: 'device_files' };
  }
  if (tool === 'ports') {
    if (a.action === 'list') return null;
    return { title: '转发电脑上的端口' + on, summary: `${a.action} ${a.port || a.id || ''}`, key: 'device_ports' };
  }
  if (tool === 'browser') {
    if (READ_BROWSER.has(a.action)) return null;
    if (a.action === 'batch' && Array.isArray(a.actions) && a.actions.every((s) => READ_BROWSER.has(s?.action))) return null;
    return { title: '使用电脑上已登录的浏览器' + on, summary: `${a.action}${a.url ? ' ' + a.url : ''}${a.text ? ' · ' + oneLine(a.text, 80) : ''}${a.js ? ' · ' + oneLine(a.js, 120) : ''}`, key: 'device_browser' };
  }
  return { title: tool, summary: briefArgs(a), key: 'device_' + tool };
}

export const HOSTED_GROUPS = Object.freeze([
  {
    key: 'device', scope: 'full',
    available: (conn) => devicesEnabled() && conn.ctx.kind === 'admin' && ownDevices(conn.ctx).length > 0,
    servers: (conn) => ({
      device: makeDeviceMcp({
        ctx: conn.ctx, by: 'connector',
        getLink: () => linkOf(conn),
        setLink: (v) => { if (conn.grant?.id && !String(conn.grant.id).startsWith('key:')) { setGrantDevice(conn.grant.id, v === 'none' ? '' : v); conn.grant.device = v === 'none' ? '' : v; } },
        getSession: () => shadowGen(conn).sessionId,
        getTitle: () => `${conn.client || '连接器'}（bridge 连接器）`,
        getOrigin: () => null,
      }),
    }),
    nameOf: (server, tool) => (tool === 'devices' ? 'devices' : 'device_' + tool),
    risk: (tool, a) => deviceRisk(tool, a),
    readOnly: (tool) => tool === 'devices' || tool === 'inspect',
  },
  {
    key: 'browser', scope: 'full',
    available: () => pluginOn('browser'),
    servers: (conn) => ({ browser: makeBrowserMcp({ getGen: () => shadowGen(conn), ws: conn.ctx.cwd, owner: scopeOf(conn.ctx), getSession: () => shadowGen(conn).sessionId, roots: null }) }),
    nameOf: () => 'browser',
    // 原说明讲的是右侧栏的浏览器面板：经连接器开的这一个用户在 bridge 里看不到
    note: '（经连接器打开的这个浏览器属于这条授权，用户在 bridge 的浏览器面板里看不到它：要给用户看就截图，或把链接发给他。）',
    // 无头浏览器是 bridge 自己的、不带用户的登录态：一般不批（要批的是用户电脑上那个已登录的，见 device_browser）；
    // 只有 upload 会把服务器上的文件交给网页，要批
    risk: (tool, a) => (a.action === 'upload' || (a.action === 'batch' && Array.isArray(a.actions) && a.actions.some((x) => x?.action === 'upload'))
      ? { title: '把服务器上的文件上传到网页', summary: `${a.path || a.files || ''} → ${a.url || '当前页面'}`, key: 'browser_upload' } : null),
    readOnly: () => false,
  },
  {
    key: 'terminal', scope: 'full',
    available: (conn) => pluginOn('terminal') && !!conn.ctx.shell,
    servers: (conn) => ({ terminal: makeTerminalMcp({ getGen: () => shadowGen(conn), ws: poolRef(conn.ctx, conn.ctx.cwd) }) }),
    nameOf: () => 'terminal',
    note: '（这是用户 bridge 右侧栏里的共享终端，用户可能正开着看：在里面跑的命令他都看得见。普通命令用 run_command。）',
    risk: (tool, a) => (READ_TERMINAL.has(a.action) || a.action === 'resize' ? null
      : { title: '在共享终端里操作', summary: `${a.action}${a.command ? '：' + oneLine(a.command, 300) : a.text ? '：' + oneLine(a.text, 200) : a.keys ? '：' + a.keys : ''}`, key: 'terminal' }),
    readOnly: () => false,
  },
  {
    key: 'workspace', scope: 'full',
    available: () => pluginOn('workspace-tools'),
    servers: (conn) => ({ workspace: makeWorkspaceMcp({ getGen: () => shadowGen(conn), ws: conn.ctx.cwd, ctxKey: conn.ctx.key }) }),
    nameOf: () => 'workspace',
    risk: (tool, a) => (a.action === 'move' ? { title: '移动工作空间里的文件', summary: `${a.from} → ${a.to}`, key: 'workspace_move' } : null),
    readOnly: () => false,
  },
  {
    key: 'media', scope: 'bridge',
    available: (conn) => { try { return !!moduleClaudeMcp(conn.ctx, {}).media; } catch { return false; } },
    servers: (conn) => { const m = moduleClaudeMcp(conn.ctx, { getGen: () => shadowGen(conn) }); return m.media ? { media: m.media } : {}; },
    nameOf: (server, tool) => tool,
    // 视频又慢又贵：批一下；图像、语音、音乐不批
    risk: (tool, a) => (tool === 'generate_video' ? { title: '生成视频（费用较高）', summary: oneLine(a.prompt, 300), key: 'generate_video' } : null),
    readOnly: (tool) => /^(list_|media_models|get_)/.test(tool),
  },
  {
    key: 'plugins', scope: 'full',
    available: () => true,
    servers: (conn) => {
      const p = pluginClaudeTurn({ kind: 'chat', agent: 'claude', ctx: conn.ctx, snap: null, sessionId: shadowGen(conn).sessionId, connector: true });
      const out = {};
      for (const [name, cfg] of Object.entries(p.mcpServers || {})) if (cfg && cfg.type === 'sdk' && cfg.instance) out[name] = cfg;
      conn._pluginReadOnly = new Set(p.allowedTools || []);
      return out;
    },
    nameOf: (server, tool) => safeToolName(tool.startsWith(server) ? tool : `${server}_${tool}`),
    risk: (tool, a, conn, server) => (conn._pluginReadOnly && conn._pluginReadOnly.has(`mcp__${server}__${tool}`) ? null
      : { title: `插件工具 ${server} · ${tool}`, summary: briefArgs(a), key: `plugin:${server}:${tool}` }),
    readOnly: (tool, conn, server) => !!(conn._pluginReadOnly && conn._pluginReadOnly.has(`mcp__${server}__${tool}`)),
  },
]);

export async function withClient(sdkServer, fn) {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await sdkServer.instance.connect(serverT);
  const client = new Client({ name: 'bridge-connector', version: '1.0.0' });
  try {
    await client.connect(clientT);
    return await fn(client);
  } finally {
    try { await client.close(); } catch {}
    try { await sdkServer.instance.close(); } catch {}
  }
}

const listCache = new Map();   // `${owner}|${group}` → { at, entries: [{ server, tool }] }
async function listGroup(group, conn) {
  const ck = `${conn.owner}|${group.key}`;
  const hit = listCache.get(ck);
  if (hit && Date.now() - hit.at < LIST_TTL_MS && group.key !== 'plugins') return hit.entries;
  const servers = group.servers(conn);
  const entries = [];
  for (const [server, cfg] of Object.entries(servers)) {
    try {
      const tools = await withClient(cfg, async (c) => (await c.listTools()).tools || []);
      for (const t of tools) entries.push({ server, tool: t });
    } catch (e) { console.warn(`[connector] 列 ${group.key}/${server} 的工具失败：`, e?.message || e); }
  }
  listCache.set(ck, { at: Date.now(), entries });
  return entries;
}

/** 这条连接能用的进程内工具 → 连接器的工具规格（同 catalog.mjs 的形状）。 */
export async function hostedTools(conn) {
  const out = [];
  for (const group of HOSTED_GROUPS) {
    if (group.scope === 'full' && conn.scope !== 'full') continue;
    let ok = false;
    try { ok = !!group.available(conn); } catch {}
    if (!ok) continue;
    for (const { server, tool } of await listGroup(group, conn)) {
      const ro = (() => { try { return !!group.readOnly(tool.name, conn, server); } catch { return false; } })();
      out.push({
        name: group.nameOf(server, tool.name), group: group.key, scope: group.scope, title: tool.title || '',
        description: reword(tool.description || '') + (group.note ? '\n' + group.note : ''),
        inputSchema: tool.inputSchema || { type: 'object', properties: {} },
        annotations: { ...(tool.annotations || {}), readOnlyHint: ro, ...(ro ? {} : { destructiveHint: group.key === 'device' || group.key === 'terminal' }) },
        risk: (c, a) => group.risk(tool.name, a || {}, c, server),
        run: (c, a, extra) => callHosted(group, server, tool.name, c, a, extra),
      });
    }
  }
  return out;
}

async function callHosted(group, server, toolName, conn, args, extra) {
  const servers = group.servers(conn);
  const cfg = servers[server];
  if (!cfg) return { isError: true, content: [{ type: 'text', text: `${group.key} 这组工具现在用不了（功能关了或不在线）` }] };
  const r = await withClient(cfg, (c) => c.callTool(
    { name: toolName, arguments: fitBudget(group.key, toolName, args) },
    undefined,
    { timeout: (CALL_BUDGET_SEC + 30) * 1000, resetTimeoutOnProgress: true, ...(extra?.signal ? { signal: extra.signal } : {}) },
  ));
  return rewordResult(r);
}

export function _clearHostedCacheForTest() { listCache.clear(); }
