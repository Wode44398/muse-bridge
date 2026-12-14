// 工具中枢 · 手机：手机文件（bridge_phone.*，经发起这一轮的手机 App 读写已授权的文件夹）与手机操控（bridge_phoneControl.*，
// 经手机上常驻的操控服务真实点按输入）。两组都用核心的实现（mcp/phone-tools.mjs、mcp/phone-control-tools.mjs），开关同 Claude 页
// （agents/claude/plan.mjs 的 phoneFsAvail / phoneCtlAvail）。
//
// 和 Claude 页的差别只在「清单冻结」：Claude 每轮按发起端决定挂不挂，Codex 的清单建会话时就定了，所以这里只要开关开着就列，
// 每次调用再现判——手机文件只有从手机 App 发起的这一轮才用得了（命令走这一轮的事件流、由发起的那台手机执行）。
// 手机操控的设备锁定要跨调用留着（中枢每次调用都现建工具服务）：按「身份 + 会话」缓存一份工具定义（锁定状态在闭包里）。

import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { pluginOr, pluginConfig } from '@bridge/core/plugins/state.mjs';
import { PHONE_FS, PHONE_CONTROL } from '@bridge/core/config/index.mjs';
import { makePhoneMcp } from '@bridge/core/mcp/phone-tools.mjs';
import { buildPhoneControlTools } from '@bridge/core/mcp/phone-control-tools.mjs';

const loggedIn = (ctx) => ctx?.kind === 'admin' || ctx?.kind === 'user';
const fromPhone = (gen) => gen?.turnOrigin?.kind === 'phone';

export const PHONE_FILES_GROUP = Object.freeze({
  key: 'phone',
  description: '用户手机上经系统选择器授权过的文件夹与媒体库：列目录、读写、找大文件、删除、拉到服务器。只有从手机 App 发起的那一轮能用。',
  available: (ctx) => loggedIn(ctx) && !!pluginOr('phone-files', PHONE_FS),
  callable: (_ctx, gen) => (fromPhone(gen) ? '' : '这一轮不是从手机 App 发起的：手机文件工具要由发起这条消息的那台手机执行，请用户改在手机 App 里发这条消息'),
  build: ({ ctx, getGen }) => makePhoneMcp({ genKey: ctx.key, getGen }),
});

const CACHE_MAX = 40;
const cache = new Map();   // `${ctx.key}|${sid}` → { holder, defs }
function controlTools(ctx, sid) {
  const k = `${ctx.key}|${sid || '-'}`;
  let hit = cache.get(k);
  if (hit) { cache.delete(k); cache.set(k, hit); return hit; }
  const holder = { gen: null };
  // 默认操作「这条消息发自」的那台手机；没有确认替身 = 走核心那套（手机悬浮窗 ✕/√，不行就在对话里弹 question 卡）
  const defs = buildPhoneControlTools(ctx.key, () => holder.gen,
    () => (fromPhone(holder.gen) ? holder.gen.turnOrigin.id : undefined),
    () => holder.gen?.sessionId || sid || undefined, { agent: 'codex' });
  hit = { holder, defs };
  cache.set(k, hit);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  return hit;
}

export const PHONE_CONTROL_GROUP = Object.freeze({
  key: 'phoneControl',
  description: '操作用户的安卓手机（经手机 App 里常驻的操控服务）：开 app、看画面、点按、输入、滚动、按键，以及剪贴板、通知、短信、拨号。',
  // 同 Claude 的口径：手机操控插件开着、且插件配置里「给 agent 工具」没关；在不在线由工具现查
  available: (ctx) => loggedIn(ctx) && !!pluginOr('phone-control', PHONE_CONTROL) && (pluginConfig('phone-control')?.tools ?? PHONE_CONTROL) !== false,
  build: ({ ctx, getGen }) => {
    const gen = getGen && getGen();
    const { holder, defs } = controlTools(ctx, gen?.sessionId || '');
    if (gen) holder.gen = gen;
    return createSdkMcpServer({ name: 'phoneControl', version: '2.0.0', tools: defs.map((t) => tool(t.name, t.description, t.schema, t.handler)) });
  },
});

export function _resetPhoneCacheForTest() { cache.clear(); }
