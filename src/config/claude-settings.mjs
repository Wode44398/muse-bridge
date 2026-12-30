// Claude 分页设置注册表（2026-10-20，对齐官方 Claude Desktop 3.1623「Settings → Claude Code」）。
//
// 纯数据、无 node 依赖：服务端（src/runtime/claude-settings.mjs 读写与校验）和前端两套设置外壳
// （手机 Settings.svelte / 桌面 SettingsDesktop.svelte，单 agent 模式也用这两套）
// 都从这一份表渲染与取默认值，避免同一项写两遍再写歪。官方同款做法见
// bridge build/bridge前端设计/claude页面设计参考资源/桌面端对齐-1020/B4（ion-dist cc7db14f1 的注册表）。
//
// 每项字段：
//   key        存储键（服务端 values[key] / 前端 cs.values[key]）
//   group      分组 id（见 CLAUDE_SETTING_GROUPS，决定在页面上的位置；组内按本表顺序）
//   scope      'user'   按身份存服务端（ctx.dataDir/claude-settings.json），同账号多设备同步
//              'host'   主机级，存 config.json 的 claudeHost 键，仅管理员可见可改
//              'device' 只存这台设备（localStorage，由前端自管；服务端不认这些键）
//   type       'bool' | 'enum' | 'int' | 'string' | 'frac'
//   options    enum/int 的合法值（'dynamic' = 运行期给出，如输出风格）
//   valueRe    options 为 'dynamic' 时、运行期清单不在手边（读盘规范化）用的格式校验，缺省 /^[\w .()-]{1,80}$/
//   default    缺省值（服务端只存与默认不同的显式值，便于「已改过 / 恢复默认」）
//   admin      true = 只有管理员身份看得到、改得了
//   shell      true = 只有能跑命令行的身份（ctx.shell）才有意义
//   dependsOn  主项 key：主项为假值时本项不显示（依赖项缩进紧跟主项）
//   maxLen / multiline  string 的长度上限 / 多行文本（设置页给文本区）
//   label/desc 中文原文（前端过 t() 出英文，英文在 web/src/i18n/en/*）；desc 只在允许每行一句说明的外壳里用
//   optionLabels  enum 各值的中文显示名（与 options 同序）；optionDescs 选择页里每项的一行说明
export const CLAUDE_SETTING_GROUPS = Object.freeze([
  { id: 'limits', label: '达到用量上限时' },
  { id: 'restart', label: '服务器意外重启时' },
  { id: 'network', label: '网络中断时' },
  { id: 'defaults', label: '新会话默认' },
  { id: 'chat', label: '对话' },
  { id: 'collab', label: '会话协作' },
  { id: 'project', label: '项目对话' },
  { id: 'git', label: 'Git 与拉取请求' },
  { id: 'sessions', label: '会话管理' },
  { id: 'notify', label: '通知' },
  { id: 'host', label: '此电脑' },
  { id: 'safety', label: '安全' },
  { id: 'debug', label: '调试' },
]);

export const PERMISSION_MODES = Object.freeze(['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions']);
// 非管理员（注册用户、沙箱身份）能选的权限模式：绕过只给主机管理员；自动要主机开「允许注册用户使用自动模式」。
export const PERMISSION_MODES_SANDBOX = Object.freeze(['default', 'acceptEdits', 'plan']);
// 开了「允许注册用户使用自动模式」时注册用户的上限（与 PERMISSION_MODES 同序）。插件沙箱不在此列。
export const PERMISSION_MODES_MEMBER_AUTO = Object.freeze(['default', 'acceptEdits', 'plan', 'auto']);
export const BUILTIN_OUTPUT_STYLES = Object.freeze(['default', 'Proactive', 'Concise', 'Explanatory', 'Learning']);
// 分支前缀不许用的受保护名（官方 ccd_settings 的校验口径）。
export const BRANCH_PREFIX_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
export const BRANCH_PREFIX_RESERVED = /^(main|master|staging|warm|prod-.*|release.*)$/i;

export const CLAUDE_SETTINGS = Object.freeze([
  // —— 达到用量上限时（号池 / 智能路由仍由 agentSettings 管，这里只放按身份的那一项）——
  { key: 'autoContinueOnLimit', group: 'limits', scope: 'user', type: 'bool', default: true,
    label: '限额重置后自动继续', desc: '达到 5 小时用量上限后，在额度恢复时自动继续本轮。' },

  // —— 服务器意外重启时（runtime/restart-resume.mjs：启动时按 inflight 台账认出上一条命没跑完的轮，替用户发一句「继续」）——
  { key: 'autoResumeOnRestart', group: 'restart', scope: 'user', type: 'bool', default: true,
    label: '自动恢复中断的对话', desc: 'Bridge 服务器崩溃、被终止或电脑重启导致对话中断时，在服务器恢复后自动从中断处继续。' },

  // —— 网络中断时（runtime/net-resume.mjs：一轮断在网络上就等着，探到恢复后替用户发一句「继续」）——
  { key: 'autoResumeOnNetwork', group: 'network', scope: 'user', type: 'bool', default: true,
    label: '网络恢复后自动继续', desc: '网络中断导致对话停止时，在网络恢复后自动从中断处继续。' },

  // —— 新会话默认（会话里可以单独改，改的只是那个会话）——
  { key: 'permissionMode', group: 'defaults', scope: 'user', type: 'enum', options: PERMISSION_MODES, default: 'auto',
    label: '权限模式', desc: 'Claude 修改文件或执行命令前是否需要确认。仅对新会话生效。',
    optionLabels: ['手动', '接受编辑', '计划', '自动', '绕过权限'],
    optionDescs: ['修改前始终确认', '自动接受所有文件改动', '修改前先制定计划', '由 Claude 判断是否需要确认', '所有操作均无需确认'] },
  { key: 'outputStyle', group: 'defaults', scope: 'user', type: 'enum', options: 'dynamic', default: 'default',
    label: '输出风格', desc: 'Claude 组织回复的方式。仅对新会话生效。',
    optionLabels: ['默认', '主动', '简洁', '讲解', '学习'],
    optionDescs: ['', '立即执行，减少打断，优先行动而非规划', '回复简洁，先给出结果，省略铺垫与复述', '执行时讲解实现取舍与代码库中的常见模式', '适时暂停，由你亲自编写小段代码进行练习'] },
  // 冷启动落点（D10 b「管理员可选」；前端 ClaudePage 按 landingFor() 读，缺省 auto）
  { key: 'newChatLanding', group: 'defaults', scope: 'user', type: 'enum', options: ['auto', 'temp', 'workspace'], default: 'auto',
    label: '新对话位置', desc: '进入 Claude 页面且没有可继续的对话时，空白对话的打开位置。',
    optionLabels: ['自动', '临时对话', '工作空间'],
    optionDescs: ['管理员使用临时对话，其他成员使用各自的工作空间', '不属于任何项目，不使用记忆，30 天无活动后将被清理', '默认工作空间，与普通对话一样长期保留'] },

  // —— 对话 ——
  { key: 'promptSuggestions', group: 'chat', scope: 'user', type: 'bool', default: true,
    label: '输入建议', desc: '每次回复后预测你接下来可能输入的内容，在输入框为空时以灰色文字显示。每条建议额外产生一次模型请求。' },
  { key: 'inlineVisualizations', group: 'chat', scope: 'user', type: 'bool', default: true,
    label: '对话内交互图表' },
  { key: 'enableWorkflows', group: 'chat', scope: 'user', type: 'bool', default: true, shell: true,
    label: '动态工作流', desc: '处理复杂任务时，Claude 可并行调度多个 agent。工作流将快速消耗额度。' },
  // 手机操作员（phone-operator 子 agent）一次委派最多走几步；0 = 不限
  { key: 'phoneOperatorMaxTurns', group: 'chat', scope: 'user', type: 'int', options: [40, 80, 150, 300, 0], default: 80, plugin: 'phone-control',
    label: '手机操作员步数上限', optionLabels: ['40 步', '80 步', '150 步', '300 步', '不限'] },
  // 原「子 agent 调度偏好」（subagentDispatch）已并入「子 agent 调用策略」（runtime/dispatch-policy.mjs，旧值迁成默认那套的口述备注），
  // 不再是设置项；老客户端写这个键按未知键处理
  { key: 'switchModelsOnFlag', group: 'chat', scope: 'user', type: 'bool', default: false,
    label: '消息被拦截时自动切换模型', desc: '关闭时，会话将暂停，由你选择编辑提示词后重试，或切换模型继续。' },
  { key: 'planClearContext', group: 'chat', scope: 'user', type: 'bool', default: false,
    label: '批准计划时可清空上下文' },
  { key: 'questionTimeout', group: 'chat', scope: 'user', type: 'enum', options: ['never', '5m', '10m', '30m'], default: '10m',
    label: 'Claude 提问无人回答时', optionLabels: ['持续等待', '5 分钟后继续', '10 分钟后继续', '30 分钟后继续'] },
  { key: 'replyLanguage', group: 'chat', scope: 'user', type: 'enum', options: ['auto', 'zh', 'en'], default: 'auto',
    label: '回复语言', optionLabels: ['跟随对话', '简体中文', 'English'] },
  { key: 'compactFrac', group: 'chat', scope: 'user', type: 'frac', default: null,
    label: '自动压缩点', desc: '上下文使用量达到该比例时自动压缩。可在用量面板的计量条上拖动设置。' },
  // 11-14：缓存多久过期按模型算（订阅号 1 小时；自定义服务按厂商，模型中心里可改），见 runtime/claude-cache.mjs
  { key: 'cacheExpiry', group: 'chat', scope: 'user', type: 'enum', options: ['off', 'hint', 'compact'], default: 'hint',
    label: '提示缓存即将过期时', optionLabels: ['不提示', '仅提示', '自动压缩'],
    desc: '缓存有效期因模型而异：订阅账号为 1 小时，自定义服务请在模型中心查看。',
    optionDescs: ['', '对话空闲超过缓存有效期后，用量环右上角显示圆点，下一条消息将按全价重新读取上下文。', '长对话在缓存过期前自动压缩，继续对话时仅重写压缩后的内容。'] },

  // —— 会话协作（维护者 10-20：Claude 发起新会话做成三档可选）——
  { key: 'newSessionPolicy', group: 'collab', scope: 'user', type: 'enum', options: ['ask', 'direct', 'onRequest'], default: 'ask', shell: true,
    label: 'Claude 发起新会话', desc: '你提出与当前任务无关的请求，或 Claude 发现适合另开会话的任务时的处理方式。',
    optionLabels: ['先询问', '立即开始', '仅在明确要求时'],
    optionDescs: ['弹出卡片，由你选择「新会话」或「在此处理」；Claude 主动发现的任务以提议卡显示。', '不弹出选择卡片，由 Claude 判断后自动开启新会话，并显示可停止的卡片。', ''] },
  // 'default' = 不下发，交给 CLI 自己的判定（会问你的模式下直接接收；绕过权限时、对方权限模式不一致或没说明时扣留）。
  // 显式 accept 会压掉 CLI 的这两层保护，所以不能当默认（10-21 安全审查）。
  { key: 'crossSessionInbound', group: 'collab', scope: 'user', type: 'enum', options: ['default', 'accept', 'hold', 'refuse'], default: 'default', admin: true,
    label: '其他会话发来的消息', desc: '来自同一电脑上其他 Claude 会话的消息，包括 Claude Desktop、终端与 Bridge 中的其他会话。',
    optionLabels: ['跟随 Claude 默认', '立即接收', '暂存待确认', '拒收'],
    optionDescs: ['在需要确认的权限模式下立即接收；处于绕过权限模式或对方权限模式与当前不一致时，暂存待确认。', '一律立即接收，对方消息将随即开始新一轮。', '', ''] },

  // 四家 agent 共用，新版设置页放在「协作」里。关着 = 不区分，这类卡按普通审批卡处理（runtime/user-only.mjs userOnlyOn）
  { key: 'userOnlyCards', group: 'collab', scope: 'user', type: 'bool', default: true, confirm: 'off',
    label: '敏感操作须本人批准', desc: '包括插件标明须由本人批准的操作，以及删除会话、放宽权限。关闭后，助手可以代为批准。' },
  // Claude 与 Antigravity 共用，同样放在「协作」里（runtime/background-session.mjs backgroundOn）
  { key: 'backgroundSessions', group: 'collab', scope: 'user', type: 'bool', default: true,
    label: '允许后台会话', desc: '助手与插件可以开启后台会话：不进入最近列表，完成后不发送通知，在侧栏「后台」分组中查看。关闭后，后台会话按普通会话处理。' },

  // —— 项目对话（运行档位 › 项目：协调者只派活，讨论串去做，runtime/project-mode.mjs）——
  { key: 'projectAskFirst', group: 'project', scope: 'user', type: 'bool', default: false, shell: true,
    label: '开始讨论串前确认' },
  { key: 'projectMaxLive', group: 'project', scope: 'user', type: 'int', options: [1, 2, 3, 4, 6, 8], default: 4, shell: true,
    label: '讨论串并发上限', desc: '单个项目中可同时运行的讨论串数量上限，超出的讨论串将排队等待。',
    optionLabels: ['1 条', '2 条', '3 条', '4 条', '6 条', '8 条'] },
  { key: 'projectDailyThreads', group: 'project', scope: 'user', type: 'int', options: [20, 50, 100, 200], default: 100, shell: true,
    label: '单日新建讨论串上限', desc: '按所有项目合计，防止协调者无限制地创建讨论串。',
    optionLabels: ['20 条', '50 条', '100 条', '200 条'] },
  // 原「讨论串模型」「讨论串推理强度」（projectThreadModel / projectThreadEffort）12-04 删掉：讨论串的模型、档位由协调者按活的难易
  // 逐条定——子 agent 调用策略的「发起新会话」范围开着就写 auto:<档>，没开就自己挑（runtime/project-mode.mjs projectNudge）。存档里的旧值留在盘上不读

  // —— Git 与拉取请求 ——
  { key: 'branchPrefix', group: 'git', scope: 'user', type: 'string', default: 'claude', shell: true,
    label: '分支前缀', desc: '新会话 worktree 分支名的前缀，例如 claude/<名字>' },
  { key: 'worktreeBaseRef', group: 'git', scope: 'user', type: 'enum', options: ['head', 'fresh'], default: 'head', shell: true,
    label: 'Worktree 起点', optionLabels: ['当前分支', '远端默认分支'] },
  { key: 'autoFixPullRequests', group: 'git', scope: 'user', type: 'bool', default: false, shell: true,
    label: '自动修复拉取请求', desc: '会话创建的拉取请求出现 CI 失败、冲突或评审意见时，自动唤醒该会话进行处理。' },
  { key: 'autoArchiveOnPrClose', group: 'git', scope: 'user', type: 'bool', default: false, shell: true,
    label: '拉取请求合并或关闭后自动归档' },
  { key: 'attribution', group: 'git', scope: 'user', type: 'enum', options: ['default', 'none'], default: 'default', shell: true,
    label: '提交与拉取请求署名', optionLabels: ['添加 Claude 署名', '不署名'] },

  // —— 会话管理 ——
  { key: 'autoArchiveDays', group: 'sessions', scope: 'user', type: 'int', options: [0, 1, 2, 7, 14, 30], default: 0,
    label: '归档不活跃的会话', desc: '运行中或有后台任务的会话不会被归档。',
    optionLabels: ['从不', '1 天', '2 天', '7 天', '14 天', '30 天'] },
  // 临时对话清理（claude-quick.mjs 的 quickRetention）：按时间 / 只留最近 N 条 / 不清理。清理的都先进回收站，回收站照旧放 30 天
  { key: 'quickRetention', group: 'sessions', scope: 'user', type: 'enum', options: ['ttl30', 'max10', 'max20', 'max50', 'max100', 'never'], default: 'ttl30',
    label: '清理临时对话', desc: '清理后的临时对话将移入回收站，30 天内可恢复；已存为工作空间的对话不受影响。',
    optionLabels: ['30 天无活动', '仅保留最近 10 条', '仅保留最近 20 条', '仅保留最近 50 条', '仅保留最近 100 条', '从不清理'],
    optionDescs: ['超过 30 天无活动的对话将移入回收站', '超出数量时，按最久未活动的顺序移入回收站', '超出数量时，按最久未活动的顺序移入回收站', '超出数量时，按最久未活动的顺序移入回收站', '超出数量时，按最久未活动的顺序移入回收站', ''] },
  { key: 'followDesktopArchive', group: 'sessions', scope: 'user', type: 'bool', default: true, admin: true,
    label: '跟随 Claude Desktop 的归档' },

  // —— 通知（这台设备）——
  { key: 'notifyPermission', group: 'notify', scope: 'device', type: 'bool', default: true, label: '权限请求' },
  { key: 'notifyQuestion', group: 'notify', scope: 'device', type: 'bool', default: true, label: '提问' },
  { key: 'notifyTaskComplete', group: 'notify', scope: 'device', type: 'bool', default: true, label: '任务完成' },
  // 会话出错（额度用完、模型报错、进程中途退出…）：2026-11-07 随会话消息通知加
  { key: 'notifyError', group: 'notify', scope: 'device', type: 'bool', default: true, label: '任务失败' },

  // —— 此电脑（主机级，管理员）——
  { key: 'keepAwake', group: 'host', scope: 'host', type: 'bool', default: true, admin: true,
    label: 'Claude 工作时保持唤醒', desc: '会话运行期间阻止电脑进入睡眠，屏幕仍会正常关闭。' },
  { key: 'keepAwakeOnBattery', group: 'host', scope: 'host', type: 'bool', default: true, admin: true, dependsOn: 'keepAwake',
    label: '使用电池时也保持唤醒' },

  // —— 安全（置底，管理员）——
  { key: 'allowBypass', group: 'safety', scope: 'host', type: 'bool', default: false, admin: true, confirm: true,
    label: '允许绕过权限模式' },
  { key: 'allowAutoMode', group: 'safety', scope: 'host', type: 'bool', default: true, admin: true,
    label: '允许自动模式' },
  // 注册用户（沙箱身份）也能选自动：路径围栏照旧是硬闸，命令行多一道官方安全检查（auto-mode-rules.mjs 给它写明成员的边界）。
  // 绕过权限不给注册用户——命令行筛查只是字符串匹配，没人看着就只剩这一层（2026-12-08 维护者拍板只开自动）。
  { key: 'allowMemberAutoMode', group: 'safety', scope: 'host', type: 'bool', default: false, admin: true, dependsOn: 'allowAutoMode',
    label: '允许注册用户使用自动模式', desc: '开启后，每一步操作由官方安全检查审核，注册用户的操作范围仍限于各自的文件夹。绕过权限仍仅限管理员使用。' },
  // —— 调试（改进 harness 用）：开着时系统提示要求 Claude 批判性使用工具，把 harness 的毛病记进服务端根目录 harness-feedback/（agent-api/ops/feedback.mjs feedback.harness）——
  { key: 'debugMode', group: 'debug', scope: 'user', type: 'bool', default: false, admin: true,
    label: '调试模式', desc: '开启后，Claude 将批判性地使用 harness，把工具缺陷、冗余设计与缺失功能记录为反馈，保存到 Bridge 服务器目录下的 harness-feedback 文件夹。开启期间，任务本身的优先级降低。' },
]);

export const CLAUDE_SETTING_BY_KEY = Object.freeze(Object.fromEntries(CLAUDE_SETTINGS.map((s) => [s.key, s])));

// 默认值表（不含 device 级）。
export function claudeSettingDefaults({ scope } = {}) {
  const out = {};
  for (const s of CLAUDE_SETTINGS) if (s.scope !== 'device' && (!scope || s.scope === scope)) out[s.key] = s.default;
  return out;
}

// 这台服务端做不到的项（2026-10-27，Muse 同步第 22 条）：按真实能力算，不按发行版。服务端快照的 unsupported 就是它，
// 前端 visible() 据此不显示。能力由 runtime/claude-settings.mjs 现探：
//   · keepAwake：保持唤醒真能起作用——插件开着且这台机器有驱动（Windows；Linux 要有 systemd-inhibit、不是虚拟机、
//     没被 polkit 拒过，见 runtime/keep-awake-inhibit.mjs 的 inhibitUsable）。做不到时两项一起藏；
//   · desktop：找得到官方 Claude Desktop 的会话数据目录（runtime/desktop-lineage.mjs 的 desktopSessionsDirs）。
//     Linux 服务器、没装 Desktop 的 Windows 都没有，「跟随 Claude Desktop 的归档」就无从跟起。
export function unsupportedClaudeSettings({ keepAwake, desktop } = {}) {
  const out = [];
  if (!keepAwake) out.push('keepAwake', 'keepAwakeOnBattery');
  if (!desktop) out.push('followDesktopArchive');
  return out;
}

/**
 * 这一项给不给这个身份看（前端 lib/claudeSettingsView.js 的 visible() 用；放这里是为了能在 node 里单测）。
 * view = { admin, shell, unsupported:[键], val:(key)=>当前值 }：
 * 管理员项 / 主机项只给管理员，shell 项只给能跑命令的身份，服务端说做不到的不出，依赖项主项关着时不出。
 */
export function claudeSettingVisible(key, view = {}) {
  const s = CLAUDE_SETTING_BY_KEY[key];
  if (!s) return false;
  if ((s.admin || s.scope === 'host') && !view.admin) return false;
  if (s.shell && !view.shell) return false;
  if (s.plugin && typeof view.pluginOn === 'function' && !view.pluginOn(s.plugin)) return false;
  if (Array.isArray(view.unsupported) && view.unsupported.includes(key)) return false;
  if (s.dependsOn && !(typeof view.val === 'function' && view.val(s.dependsOn))) return false;
  return true;
}

// 分支前缀校验：返回 null = 合法，否则是给人看的中文错误。
export function branchPrefixError(v) {
  const s = String(v ?? '').trim();
  if (!s) return null;   // 空 = 恢复默认
  if (!BRANCH_PREFIX_RE.test(s)) return '需为 1–40 个字母、数字或 . _ -，且以字母或数字开头';
  if (BRANCH_PREFIX_RESERVED.test(s)) return '此前缀为受保护分支保留';
  return null;
}

// 单值规范化与校验。合法 → { ok:true, value }；不合法 → { ok:false, error }。
// dynamicOptions：type 为 enum 且 options==='dynamic' 时的运行期合法值。
export function normalizeClaudeSetting(key, value, { dynamicOptions } = {}) {
  const s = CLAUDE_SETTING_BY_KEY[key];
  if (!s) return { ok: false, error: 'unknown setting' };
  if (value === null || value === undefined) return { ok: true, value: s.default };   // null = 恢复默认
  switch (s.type) {
    case 'bool': return typeof value === 'boolean' ? { ok: true, value } : { ok: false, error: 'expected boolean' };
    case 'int': {
      const n = Number(value);
      if (!Number.isInteger(n)) return { ok: false, error: 'expected integer' };
      if (Array.isArray(s.options) && !s.options.includes(n)) return { ok: false, error: 'not an allowed value' };
      return { ok: true, value: n };
    }
    case 'frac': {
      const n = Number(value);
      return Number.isFinite(n) && n > 0 && n <= 1 ? { ok: true, value: n } : { ok: false, error: 'expected 0..1' };
    }
    case 'enum': {
      const opts = s.options === 'dynamic' ? (dynamicOptions || null) : s.options;
      const v = String(value);
      if (opts && !opts.includes(v)) return { ok: false, error: 'not an allowed value' };
      if (!opts && !(s.valueRe || /^[\w .()-]{1,80}$/).test(v)) return { ok: false, error: 'bad value' };
      return { ok: true, value: v };
    }
    case 'string': {
      const v = String(value).trim();
      if (s.maxLen && v.length > s.maxLen) return { ok: false, error: `最多 ${s.maxLen} 字` };
      if (key === 'branchPrefix') { const e = branchPrefixError(v); if (e) return { ok: false, error: e }; }
      return { ok: true, value: v || s.default };
    }
    default: return { ok: false, error: 'bad type' };
  }
}
