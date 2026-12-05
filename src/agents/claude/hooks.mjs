// bridge 自己挂在每一轮上的观察钩子（PostToolUse）。

import path from 'node:path';
import { notePush } from '../../runtime/push-notices.mjs';
import { emitBridgeEvent, ownerOf as eventOwner, clip as eventClip } from '../../plugins/events.mjs';
import { playbookMentions, formatMentions } from '../../runtime/phone-playbook.mjs';
import { splitAttachments } from '../../runtime/client-atts.mjs';

// 文件面板自动刷新：agent 的写类工具落盘后把变更广播进本轮 SSE（{type:'wsx',op:'fs'}），
// 前端文件面板收到即静默 reload——用户看着 agent 改文件、列表实时跟上，不用手动刷新。
// 桌面壳原生层自己有 fs.watch，这条主要服务云端/手机路径；PostToolUse 只观察不拦截。
const FS_WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

export function makeFsEchoHook(run) {
  const { ctx } = run.plan;
  return async (input) => {
    try {
      emitBridgeEvent('tool.end', {
        agent: 'claude', owner: eventOwner(ctx), sessionId: input?.session_id || run.gen.sessionId || null,
        tool: String(input?.tool_name || ''), input: eventClip(JSON.stringify(input?.tool_input ?? {}), 2000),
        isError: !!(input?.tool_response && typeof input.tool_response === 'object' && input.tool_response.is_error),
        agentId: input?.agent_id || '',
      });
    } catch {}
    try {
      const name = String(input?.tool_name || '');
      const ti = input?.tool_input || {};
      if (FS_WRITE_TOOLS.has(name)) {
        const p = String(ti.file_path || ti.notebook_path || '');
        if (!p) return {};
        const abs = path.resolve(p);
        const root = path.resolve(ctx.cwd);
        if (abs !== root && !abs.startsWith(root + path.sep)) return {};   // 工作空间外的写不广播
        run.send({ type: 'wsx', op: 'fs', rel: path.relative(root, abs).split(path.sep).join('/'), at: Date.now() });
      } else if (name === 'Bash' || name === 'PowerShell') {
        // shell 什么都可能改——广播一次无定向刷新（前端有防抖，代价=一次列目录）。
        run.send({ type: 'wsx', op: 'fs', at: Date.now() });
      }
    } catch { /* 观察钩子绝不拖垮轮次 */ }
    return {};
  };
}

// 模型主动推送（PushNotification 工具）：CLI 在 SDK 宿主下没有投递通道（只回「Mobile push not sent」），
// 这里接住 message 交给手机 App 的后台服务（/api/active 带 pushes，见 push-notices.mjs），并告诉模型
// 实情——别让它以为没送到、又在正文里重复一遍。快照访客不挂。
export function makePushHook(run) {
  const { ctx } = run.plan;
  return async (input) => {
    try {
      const msgText = String(input?.tool_input?.message || '');
      const item = notePush(ctx.key, { sessionId: run.gen.sessionId, message: msgText });
      if (!item) return {};
      run.send({ type: 'push', message: item.message, at: item.at });
      return {
        hookSpecificOutput: {
          hookEventName: 'PostToolUse',
          additionalContext: '[bridge] 这条通知已经由 bridge 转给用户的手机 App：手机 App 正在后台跟踪这一轮时，它会出现在手机通知栏（上面那句「Mobile push not sent」说的是 Claude 官方通道，不影响这条）。不必在回答里重复通知内容。',
        },
      };
    } catch { return {}; }
  };
}

// 手机操控经验「文字提到」（12-04 从系统提示挪到这里）：用户这条消息里提到了经验库里记过的 app，就把那几个 app
// 的完整经验作为这一轮的附加上下文交给模型。以前它拼在 appendText 末尾，按消息内容变——appendText 进 warmSig，
// 每条提到 app 的消息都让停放的 CLI 对不上签名、冷起并重写整段提示缓存。
// UserPromptSubmit 钩子的 additionalContext 由 CLI 记成该条用户消息后的一条 hook_additional_context 附件：
// 只跟着这条消息走、不动系统提示前缀；bridge 的历史解析 / 会话搜索 / 标题都不读这类附件，界面上看不到它。
// CLI 在 processUserInput 里对每条开新一轮的用户消息跑这个事件（冷起、停放接手、挂起接力、后台任务通知轮都是）；
// 轮中 steer 插进来的话走 queued_command 附件、不跑它——以前拼在启动参数里时 steer 也拿不到，不算退步。
// CLI 把单条附加上下文截到 10000 字，经验库按 app 拼、远到不了。
// 匹配的是用户原话（text：options.mjs 传 run.turnText，与以前 playbookForMention(message) 同一份），不是 input.prompt——
// 后者是拼好的整段提示，带附件绝对路径（上传文件保留原名，「微信图片_xxx.jpg」「QQ截图xxx.png」很常见）、引用对话的文件名，
// 后台任务通知轮还是 <task-notification> 文本，扫它会误注入。没给 text 时退到 prompt 里附件标注之前的正文。
// 同一个 CLI 里同一个 app 的经验没变就不再附：附加上下文永久留在转录里，每提一次就叠一份全文；改过（phone_learn）才再附新版。
// mentions 可注入：单测不读写项目根那份真经验库。
export function makePlaybookMentionHook({ text, mentions = playbookMentions } = {}) {
  const sent = new Map();   // app 名 → 这个 CLI 里上次附上的经验全文
  return async (input) => {
    try {
      const src = typeof text === 'function' ? String(text() || '') : splitAttachments(String(input?.prompt || '')).text;
      const fresh = mentions(src).filter((b) => sent.get(b.title) !== b.body);
      if (!fresh.length) return {};
      for (const b of fresh) sent.set(b.title, b.body);
      return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: formatMentions(fresh).trimStart() } };
    } catch { return {}; }   // 经验库读坏了也不能挡住这条消息
  };
}
