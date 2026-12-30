// 英文界面文案 · 号池「冻结」（Claude 订阅号池、Antigravity、Codex 三个号池共用；键 = 中文原文，见 lib/i18n.js）
export default {
  // 时长与状态（lib/poolFreeze.svelte.js）
  '冻结时长::1 小时': '1 hr',
  '冻结时长::5 小时': '5 hr',
  '冻结时长::1 天': '1 day',
  '冻结时长::7 天': '7 days',
  '冻结时长::手动解冻': 'Manual',
  '直到手动解冻': 'Until you unfreeze it',
  '即将解冻': 'Unfreezing now',
  '{n} 分钟后解冻': { one: 'Unfreezes in {n} min', other: 'Unfreezes in {n} min' },
  '{time} 解冻': 'Unfreezes at {time}',
  '明天 {time} 解冻': 'Unfreezes tomorrow at {time}',
  '{month}月{day}日 {time} 解冻': 'Unfreezes {month}/{day} at {time}',
  '已冻结 · {when}': 'Frozen · {when}',
  '已冻结': 'Frozen',
  '冻结': 'Freeze',
  '解冻': 'Unfreeze',

  // 桌面：行尾雪花钮与小卡（desktop/settings/PoolFreeze.svelte）
  '冻结此账号': 'Freeze this account',
  '冻结设置': 'Freeze settings',
  '冻结「{name}」': 'Freeze “{name}”',
  '「{name}」已冻结': '“{name}” is frozen',
  '不接新请求，自动换号也不会选它；正在它上面跑的任务下一步换到别的号。': 'It takes no new requests and auto-switching skips it; tasks running on it move to another account at their next step.',
  '冻结时长': 'Freeze duration',
  '更改冻结时长': 'Change duration',
  '更改时长': 'Change',
  '立即解冻': 'Unfreeze now',

  // 手机：账号页的「冻结」一组（components/settings/ios/FreezeGroup.svelte）
  '暂时让它歇着，可以定时自动解冻': 'Set it aside for a while, optionally on a timer',
  '冻结期间这个号不接任何新请求，自动换号也不会选它；正在它上面跑的任务下一步就换到别的号。': 'While frozen, this account takes no new requests and auto-switching never picks it. Tasks running on it move to another account at their next step.',
  '冻结期间不开新会话，选号和撞线换号都不选它；钉在它上面的会话下次发消息时先迁到别的号再跑。': 'While frozen, no new chats start on it and neither account picking nor limit switching chooses it. Chats pinned to it move to another account the next time you send a message.',
  '整个不用了：钉在它上面的会话也打不开': 'Off entirely: chats pinned to it can’t be opened either',

  // 控制台（components/admin/SaAccounts.svelte）
  '已冻结 {name}': 'Froze {name}',
  '已解冻 {name}': 'Unfroze {name}',

  // 换号理由与提示
  '原来的号被冻结了': 'The previous account was frozen',
  '原账号已被冻结': 'The previous account was frozen',
  '原账号已被冻结，已切换至 {to} 继续运行': 'The previous account was frozen. Switched to {to} to continue.',
  '原账号已被移除，已切换至 {to} 继续运行': 'The previous account was removed. Switched to {to} to continue.',
  '原账号登录已失效，已切换至 {to} 继续运行': 'The previous account was signed out. Switched to {to} to continue.',
  '本机账号的登录已失效，请在 Codex 桌面版中重新登录。': 'The local account is signed out. Sign in again in the Codex desktop app.',
  '该账号的 Codex 进程已停止': 'This account’s Codex process has stopped',
  '此账号的登录已失效，请联系管理员。': 'This account is signed out. Contact your admin.',
  '此账号的 API Key 已失效，请在设置 › Codex › 账号中重新添加。': 'This account’s API key no longer works. Add it again in Settings › Codex › Accounts.',
  'API Key 已失效': 'API key no longer works',
  '任务已停止': 'Task stopped',

  // 服务端报错（显示处 tr()）
  '至少要留一个没冻结的号': 'Keep at least one account unfrozen',
  '至少保留一个未冻结的账号': 'Keep at least one account unfrozen',
  '这个号冻结着，先解冻再切过去': 'This account is frozen. Unfreeze it before switching to it.',
  '该账号已冻结，请先解冻，再切换': 'This account is frozen. Unfreeze it before switching to it.',
  '删掉它以后号池里只剩冻结的号了，先解冻一个': 'Deleting it would leave only frozen accounts in the pool. Unfreeze one first.',
  '删除后账号池中将只剩已冻结的账号，请先解冻一个账号': 'Deleting it would leave only frozen accounts in the pool. Unfreeze one first.',
  'Codex 账号「{name}」冻结着': 'Codex account “{name}” is frozen',
  'Codex 账号「{name}」已冻结': 'Codex account “{name}” is frozen',
  '这个会话所在的 Codex 账号「{name}」冻结了，号池里暂时没有能接手的号': 'This chat’s Codex account “{name}” is frozen, and no other account can take over right now',
  '该会话所用的 Codex 账号「{name}」已冻结，账号池中暂无可接替的账号': 'This chat’s Codex account “{name}” is frozen, and no other account can take over right now',
  '号池里暂时没有可用的 Codex 账号（都在冷却、停用、冻结或未登录）': 'No Codex account is available. All accounts are cooling down, disabled, frozen, or signed out.',
  '账号池中暂无可用的 Codex 账号，所有账号均处于冷却、停用、冻结或未登录状态': 'No Codex account is available. All accounts are cooling down, disabled, frozen, or signed out.',
  // —— 服务端下发与运行时拼接的文案 ——
  '{date} {time} 解冻': 'Unfreezes {date} at {time}',
  '此 Codex 账号未共享给你': 'This Codex account isn’t shared with you',
  '该会话所属的 Codex 账号已被移除，可迁移到其他账号继续': 'This chat’s Codex account was removed. Move the chat to another account to continue.',
  '当前对话使用模型中心的模型，其中没有「{model}」。请在模型列表中重新选择模型。': 'This chat uses Model Hub models, and “{model}” isn’t one of them. Choose a model again in the model list.',
  '模型中心中已没有模型「{model}」，请在模型列表中重新选择模型。': 'Model Hub no longer has the model “{model}”. Choose a model again in the model list.',
  '当前对话使用 ChatGPT 账号，无法使用模型中心的模型。请在模型列表中重新选择模型。': 'This chat uses a ChatGPT account and can’t use Model Hub models. Choose a model again in the model list.',
  'Codex 调用失败：内容被模型服务的安全过滤拦截，未返回回答': 'Codex request failed: the model service’s safety filter blocked this content, so no answer was returned',
  'Codex 调用失败：内容被模型服务的安全过滤拦截，未返回回答（{detail}）': 'Codex request failed: the model service’s safety filter blocked this content, so no answer was returned ({detail})',
  'Codex 调用失败：模型服务返回了空的应答，未说明原因': 'Codex request failed: the model service returned an empty response without a reason',
  'Codex 账号「{name}」尚未完成登录': 'Sign-in for Codex account “{name}” isn’t finished yet',
};
