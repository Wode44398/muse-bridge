// 老会话的 bridge 工具：两个 stdio MCP（bridge_browser、bridge_local_pc）。
// 新会话的工具走工具中枢（动态工具，清单在建会话时冻结）；在那之前建的线程没有动态工具，resume 时仍按这里挂，
// 老对话照旧能开浏览器、操作电脑。MCP 配置随 thread/resume 每次下发，所以这里不用管冻结。

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { PORT } from '@bridge/core/config/index.mjs';
import { devicesEnabled } from '@bridge/core/runtime/devices.mjs';
import { ensureHostSecret } from '@bridge/core/runtime/host-secret.mjs';
import { CORE_REGISTER_URL } from '@bridge/core/modules/core-resolve.mjs';
import { mintBrowserCap, bindBrowserCap, revokeBrowserCap } from '../runtime/codex-browser-caps.mjs';

const MCP_DIR = fileURLToPath(new URL('../mcp/', import.meta.url));
const CODEX_BROWSER_SERVER = path.join(MCP_DIR, 'codex-browser-server.mjs');
const CODEX_LOCAL_PC_SERVER = path.join(MCP_DIR, 'codex-local-pc-server.mjs');
const CODEX_PLUGINS_SERVER = path.join(MCP_DIR, 'codex-plugins-server.mjs');

const BROWSER_INSTRUCTIONS = 'This Bridge client provides an MCP server named bridge_browser with a browser tool. For browser navigation, page inspection, screenshots, and interactive web testing, use bridge_browser/browser directly. It shares one live browser instance with the user-visible Browser workspace panel.';
const LOCAL_PC_INSTRUCTIONS = 'The bridge_local_pc MCP tools operate the user\'s registered computers (devices: PCs running the Bridge desktop client). Your shell and file tools run on the Bridge server, not on those computers, unless status marks a device as the same machine as Bridge. Call status first to see which devices are online and their permission level (observe = look only, control = may operate); pass device=<id or name> when more than one is online. Prefer inspect(uia_tree) and its refs (act uia_action, or click with ref); use screenshots and pixel coordinates only as a fallback. The browser tool drives a browser on that computer: without the browser parameter it is the Bridge desktop client\'s built-in browser (no user logins); to use the user\'s own logged-in Edge / Chrome (Web Bridge extension), first call browser(action:"browsers") or status to see which browsers are connected, then pass browser=<id, name or e-mail> on every call. Each device enforces its permission level on every call. This is the user\'s real computer: do only what was asked, and before sending messages, deleting, purchasing, changing security settings, or closing unsaved work, ask the user to confirm. The user can emergency-stop at any time (banner, tray, or Ctrl+Alt+Shift+F11); calls then fail with a disconnected error.';

/**
 * @param {{ workDir:string, browserEnabled:boolean, admin:boolean }} o
 * @returns {{ instructions:string[], mcpServers:object, bind:(server:any, threadId:string)=>void, release:()=>void }}
 *   bind：线程起好后把浏览器令牌绑到线程上、登记成线程资源（进程退出 / 删线程时吊销）；release：没用上时吊销。
 */
export async function legacyBridgeMcp({ workDir, browserEnabled, admin }) {
  const instructions = [];
  const mcpServers = {};
  let browserCap = null;
  if (browserEnabled) {
    browserCap = mintBrowserCap(workDir);
    instructions.push(BROWSER_INSTRUCTIONS);
    mcpServers.bridge_browser = {
      command: process.execPath,
      args: ['--import', CORE_REGISTER_URL, CODEX_BROWSER_SERVER],
      env: {
        BRIDGE_BROWSER_URL: `http://127.0.0.1:${PORT}/api/internal/codex-browser`,
        BRIDGE_BROWSER_CAP: browserCap,
      },
    };
  }
  // 用户登记的电脑：经 bridge 内部接口（主机密钥 + 本机直连）操作【管理员名下】的设备，所以只挂给管理员会话，
  // 主机密钥也不进别人的会话。设备通道开着就挂，在线与权限每次调用由 bridge 与设备现查硬拦。
  if (admin && devicesEnabled()) {
    instructions.push(LOCAL_PC_INSTRUCTIONS);
    mcpServers.bridge_local_pc = {
      command: process.execPath,
      args: ['--import', CORE_REGISTER_URL, CODEX_LOCAL_PC_SERVER],
      env: { BRIDGE_DEVICE_API: `http://127.0.0.1:${PORT}`, BRIDGE_DEVICE_SECRET: ensureHostSecret() },
    };
  }
  // bridge 插件给 agent 的工具（ctx.tools.add）：stdio 转发到 bridge 的插件工具端点（?agent=codex），只挂给管理员会话
  //（同 local_pc，主机密钥不进别人的会话）；插件写给 Codex 的说明并进开发者说明。新会话的插件工具由工具中枢的插件组给
  if (admin) {
    try {
      const { agentContributions } = await import('@bridge/core/plugins/claude-tools.mjs');
      const { contextFor } = await import('@bridge/core/runtime/identity.mjs');
      const c = agentContributions('codex', { kind: 'chat', agent: 'codex', ctx: contextFor({ kind: 'admin', user: null }), snap: null, sessionId: null });
      if (c.tools.length) {
        mcpServers.bridge_plugins = {
          command: process.execPath,
          args: [CODEX_PLUGINS_SERVER],
          env: { BRIDGE_PLUGINS_MCP: `http://127.0.0.1:${PORT}/agent/mcp/plugins?agent=codex`, BRIDGE_DEVICE_SECRET: ensureHostSecret() },
        };
      }
      if (c.prompts.length) instructions.push(c.prompts.join('\n\n').slice(0, 8000));
    } catch (error) {
      console.warn('[codex] 插件工具注入失败（跳过）：', error?.message || error);
    }
  }
  return {
    instructions,
    mcpServers,
    bind: (server, threadId) => {
      if (!browserCap) return;
      bindBrowserCap(browserCap, threadId);
      const cap = browserCap;
      server?.addThreadCleanup?.(threadId, () => revokeBrowserCap(cap));
      browserCap = null;
    },
    release: () => { if (browserCap) { revokeBrowserCap(browserCap); browserCap = null; } },
  };
}
