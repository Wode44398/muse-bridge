// In-process MCP「bridge」：bridge 自己的 Claude 会话用的「项目手册 + 操作」两件工具（取代旧的全局助手）。
// 与外部 agent 走 HTTP 的 /agent/v1/<操作> 是同一张操作表（src/agent-api/registry.mjs），这里只是换个入口：
// 身份就是这一轮的身份（不需要密钥），参数与返回完全一样。
//
// 审批（runtime/permissions.mjs）：manual 与只读操作免审批；会改东西的操作在手动模式下照常弹卡。
// 设备组与媒体生成不从这里给：会话里已经有专用的 mcp__device__ / mcp__media__ 工具（截图等大块二进制也不适合走文本）。
// 媒体的设置（media.settings*）与 studio.* 的查询 / 管理照常给（2026-11-18：Claude 要能像人一样操作 Media Studio）。

import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { PUBLIC_ORIGIN } from '../config/index.mjs';
import { contextFor } from '../runtime/identity.mjs';
import { callOp, allOps, OpError } from '../agent-api/registry.mjs';
import { identityOfCtx } from '../agent-api/internal.mjs';
import { manualToc, manualChapter, manualSearch, tocMarkdown, searchMarkdown } from '../agent-api/manual.mjs';
import { askFirstForChatSend } from '../agent-api/ops/chat-collab.mjs';
import '../agent-api/ops/index.mjs';   // 登记操作（服务端里 http.mjs 也会 import，模块只求值一次）

// studio.generate 也不给：从这里调会按「外部 agent」放行，绕过 设置 › Media Studio 里对 Claude 的开关；Claude 用 mcp__media__generate_*
const EXCLUDED = (name) => name === 'devices.run' || /^media\.(image|video|speech|music)$/.test(name) || name === 'studio.generate';
const MAX_TEXT = 60_000;

function opList() {
  return allOps().filter((op) => !EXCLUDED(op.name)).map((op) => `${op.name}（${op.title}${op.access === 'danger' ? '，⚠' : op.access === 'write' ? '，改动' : ''}）`).join('；');
}

// instance：别的 agent 分页（agy 的工具中枢）复用这套工具时传它的名字——操作据此按「同机 agent 实例」对待：
// 媒体生成按 设置 › Media Studio 对这一家的放行，反馈也写明是谁报的；12-13 起服务与设置的管理不再拒实例。
// 不传 = Claude 自己（进程内，照旧）。
export function makeBridgeMcp({ ctx, getGen, instance = '' }) {
  const text = (t) => ({ content: [{ type: 'text', text: t.length > MAX_TEXT ? t.slice(0, MAX_TEXT) + '\n…（太长，已截断）' : t }] });
  const err = (t) => ({ content: [{ type: 'text', text: t }], isError: true });
  // 项目会话里 ctx.cwd 是项目目录；操作一律按身份的家目录算（与外部 agent 拿同一把密钥时看到的一致）
  const identity = identityOfCtx(ctx);
  const opCtx = identity ? contextFor(identity) : null;
  if (opCtx && instance) opCtx.agentCaller = instance;

  const compact = instance === 'codex';
  return createSdkMcpServer({
    name: 'bridge',
    version: '1.0.0',
    tools: [
      tool(
        'manual',
        `查 bridge（用户正在用的这个 app 本身）的项目手册：界面在哪、功能怎么用、有没有某功能、各操作的参数。
不带参数 = 目录；topic = 整章（如 claude、workspace、settings、routines、api）；q = 关键词检索，返回最相关的几个小节。
查某个操作的参数：q=<操作名>（如 q=routines.create），排第一的就是它的参数表。
用户问「这个 app 怎么 / 在哪 / 能不能……」先查这里；手册里没有的功能就当没有，别编。${compact ? ' topic=ops 列出 call 的完整操作名、用途和风险标记。' : ''}`,
        {
          topic: z.string().max(40).optional().describe('章 id；填操作名则只回该操作的参数表'),
          q: z.string().max(200).optional().describe('关键词，空格分隔；可以直接写操作名'),
          limit: z.number().int().min(1).max(10).optional().describe('检索返回几个小节，默认 4'),
        },
        async (args) => {
          const origin = PUBLIC_ORIGIN || '';
          if (compact && args.topic === 'ops') return text(opList());
          if (args.topic) {
            const c = manualChapter(args.topic, opCtx, origin);
            return c ? text(c.markdown) : err('没有这一章，也没有这个操作：' + args.topic + '。目录：' + manualToc(opCtx, origin).map((x) => x.id).join('、'));
          }
          if (args.q) return text(searchMarkdown(args.q, manualSearch(args.q, opCtx, origin, { limit: args.limit || 4 })));
          return text(tocMarkdown(opCtx, origin));
        },
      ),
      tool(
        'call',
        compact ? '操作 bridge 的会话、额度、任务、界面、文件、插件、设备、媒体设置与反馈等。manual 搜关键词或 topic=ops 查目录，再以 topic=<操作名> 查参数与风险。并行会话、电脑操控、媒体生成走各自专用工具。' : `替用户操作 bridge 本身：调 bridge 的一个操作（和外部 agent 经 HTTP 调的同一套）。各操作的参数：manual q=<操作名>（直接返回该操作的参数表）。
可用操作：${opList()}。
会改东西的操作在手动审批模式下会先请用户批准；标 ⚠ 的（删除、不可撤回）先在对话里征得同意再调。
专用操作没覆盖到的 bridge 功能：api.routes 查路由（带处理函数的代码位置），api.get / api.call 以用户本人的身份调，界面上能做的都能做。
另开并行会话优先用 mcp__sessions__start_session；操作电脑用 mcp__device__*，生成媒体用 mcp__media__*。`,
        {
          op: z.string().max(60).describe('操作名，如 routines.list'),
          args: z.record(z.string(), z.any()).optional().describe('操作的参数（对象）'),
        },
        async ({ op, args }, extra) => {
          if (!opCtx) return err('这一轮的身份不能用 bridge 操作');
          if (EXCLUDED(op)) return err(`${op} 不从这里调：操作电脑用 mcp__device__*，生成媒体用 mcp__media__*`);
          try {
            const g = getGen && getGen();
            // 协作空间的「先问我」兜底（Claude 自己的会话：审批卡批过就放行，自动 / 绕过权限模式下改用问答卡问，见 ops/chat-collab.mjs）
            if (op === 'chat.send' && !instance) {
              const no = await askFirstForChatSend(ctx, g, args, String(extra?._meta?.['claudecode/toolUseId'] || '').slice(0, 128));
              if (no) return err(no);
            }
            const data = await callOp(opCtx, op, args || {}, {
              via: 'mcp', origin: PUBLIC_ORIGIN || '', identity, sessionId: (g && g.sessionId) || '',
              // 这次工具调用的 id：要用户点头的操作据此认「审批卡已经批过这一次」（runtime/confirm-card.mjs）
              toolUseId: String(extra?._meta?.['claudecode/toolUseId'] || '').slice(0, 128),
              ...(instance ? { instance } : {}),
              signal: g && g.abort ? g.abort.signal : null,
            });
            return text(JSON.stringify(data, null, 1));
          } catch (e) {
            const m = e instanceof OpError ? `${e.code}：${e.message}${e.hint ? '（' + e.hint + '）' : ''}` : String(e?.message || e);
            return err(m);
          }
        },
      ),
    ],
  });
}

// 系统提示附加段（claude.mjs appendText）：什么时候想起这两件工具。
export const BRIDGE_NUDGE = `

【bridge 本身】用户问这个 app（bridge）怎么用、某功能在哪、有没有某功能，或者要你替他操作 bridge 本身（查 / 建 / 停定时任务、找历史会话、看现在谁在跑、把他的界面带到某页或某个会话、往别的会话里发消息、管 agent 密钥……）时：先用 mcp__bridge__manual 查项目手册（手册里没有的功能就当没有，别编），再用 mcp__bridge__call 调对应操作；没有专用操作的，用 api.routes 找到对应的 /api 路由、api.call 以用户本人的身份调——界面上用户能做的你都能做，不要回「只能你自己去改」。删除、花钱、不可撤回的先问用户。

【bridge 的 bug】用户说「是不是出 bug 了 / 这里坏了」，或你发现 bridge 本身行为不对时：先用 mcp__bridge__call 调 feedback.diagnose 看现场，判断是不是 bridge 的 bug（操作或配置问题直接帮他解决）；认定是 bug 后，先用 AskUserQuestion 说清问题、会附上什么、发到哪（照 diagnose 返回的 reporting.note），用户同意才调 feedback.report（写法见它的说明），并把返回的 note 照实转告。报告里不放对话原文、文件内容、账号或密钥。`;

// 调试模式（设置 › Claude › 调试 › 调试模式，仅主机管理员）：这一轮的首要产出是 harness 反馈，任务本身其次。
// 有 bridge 工具时走 feedback.harness（统一格式 + 索引）；没有时直接把 md 写进反馈文件夹。
export function debugNudge({ bridgeOn, dir }) {
  const how = bridgeOn
    ? `调 mcp__bridge__call，op:"feedback.harness"。args 必填三项：kind、title、details——details 是问题说明正文（现象、为什么认定是 harness 的锅、影响），evidence / suggestion 代替不了它；选填 tool、severity、task、evidence、workaround、suggestion、model。例：{op:"feedback.harness",args:{kind:"bug",title:"…",details:"…",evidence:"…"}}。不用先问用户；写完继续干活。`
    : `本轮没有 bridge 工具：直接用 Write 在 ${dir}\claude\<YYYY-MM-DD>\<HHMMSS>-<kind>-<短标题>.md 写一份（标题、类型、严重度、涉及工具、当时在做什么、问题说明、证据、怎么绕的、改进建议）。`;
  return `

【调试模式 · 已开启 · 最高优先级】用户（bridge 的开发者）打开了调试模式：这一轮的首要目的是【找出 harness 的毛病、为以后改进 harness 攒反馈】，手头的任务本身是第二位的。所谓 harness，就是你此刻手上的一切：工具（内置的与各个 mcp__*）、系统提示里的各节说明、权限审批、bridge 注入的机制与约定。请批判性地使用它，而不是默默适应它：
① 遇到报错、结果不对、行为反常：先停一下判断是不是 harness / 工具的锅（参数说明误导、返回不全、路径换算错、超时、权限误拦、提示和实际不符……），而不是任务本身或你自己用错。是的话就记一条（kind:"bug"）。拿不准也记，写明你的判断依据。
② 觉得某个设计冗余、没必要：多余的步骤、重复或互相打架的提示、白白多一轮的确认、塞进上下文却用不上的东西——记一条（kind:"redundant"）。
③ 觉得缺了某个功能：本该有一件工具 / 一个参数 / 一条信息却没有——记一条（kind:"missing"）。
④ 不得不故意绕路才能完成任务：换工具、拼命令、猜路径、反复试错——记一条（kind:"workaround"，写清怎么绕的）。能用但别扭、难懂，记 kind:"friction"。
怎么记：${how}
铁律：反馈体验就是这一轮最重要的交付物。不许犯懒，不许为了专心把项目做完而跳过反馈，也不许攒到最后凭印象补——发现一条就当场记一条，一个问题一条，写到开发者拿来就能复现、能改的程度（证据贴原文）。宁可多记几条小问题，也别漏掉。没遇到问题就不硬编。最终回答末尾附一行「本轮调试反馈：N 条」并列出标题；一条也没有就说明为什么。`;
}
