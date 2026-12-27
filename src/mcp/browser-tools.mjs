// In-process MCP：给 Claude 分页的 agent 一双「浏览器手眼」。驱动 claude-browser.mjs
// 里按工作空间隔离的 headless CDP 实例——与右侧栏浏览器面板同一实例，agent 操作时
// 面板 screencast 实时同屏，用户也能随手接管。单工具 action 枚举（少占提示词）。
// 只给 ctx.shell 身份（admin/Pro）。
// claude.mjs 里按 run 闭包 getGen 路由事件。

import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { getCurrentGen, genEmit } from '../runtime/gen.mjs';

import { runBrowserAction, browserParams, BROWSER_DESCRIPTION } from '../runtime/browser-actions.mjs';
import { poolRef, cleanSessionId } from '../runtime/principal.mjs';
import { SAVE_TO_DESC, resolveSaveTo, saveTarget, saveShots } from './save-shot.mjs';

// roots：upload 允许取文件的目录（沙箱身份=其私有目录/媒体目录；admin 传 null 不限）。
// owner：浏览器池的属主（principal.scopeOf(ctx)）；池按（属主, 工作空间, 会话）键控，与右侧面板同一把键。
// getSession：这一轮所属对话的 id（gen.sessionId，新对话在 SDK init 后才有；拿不到就退回工作空间共用那份）。
// 动作本身全在 runtime/browser-actions.mjs（与 Codex / 远程客户端共用一套）；这里只管
// 参数表与事件路由。
export const makeBrowserMcp = ({ getGen, ws, owner = '', roots = null, getSession = null } = {}) => createSdkMcpServer({
  name: 'browser',
  version: '1.0.0',
  tools: [
    tool('browser', BROWSER_DESCRIPTION, { ...browserParams(z), save_to: z.string().optional().describe(SAVE_TO_DESC) }, async ({ save_to, ...args }) => {
      const gen = (getGen && getGen()) || getCurrentGen();
      const onActivity = ({ action, url }) => { if (gen) genEmit(gen, { type: 'browser', url: url || '', action }); };
      // save_to 先定落点再动手：路径不合法就别白做一遍动作；落盘前 saveShots 再按同一规则复核一次
      let saveTo = null;
      const place = (p) => resolveSaveTo(p, ws, roots);
      if (save_to != null) {
        saveTo = saveTarget(save_to, place);
        if (saveTo.error) return { content: [{ type: 'text', text: saveTo.error }], isError: true };
      }
      // caller：同工作空间的对话共用这个浏览器，靠它说清「视口 / 页面是别的对话动的」（见 browser-actions viewportNote）
      const caller = gen?.sessionId || '';
      const sid = cleanSessionId(caller || (getSession && getSession()) || '');
      const r = await runBrowserAction(poolRef(owner, ws, sid), args, onActivity, { roots, caller });
      return saveTo ? saveShots(r, saveTo, roots ? place : null) : r;
    }),
  ],
});
