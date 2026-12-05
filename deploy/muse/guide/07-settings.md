# 设置逐项说明

## 怎么打开

- 侧栏最底下的账户卡 → **「设置」**（Settings）；主页右上账户胶囊里也有 **「设置」**。
- 网页和手机上，设置是一个整页的列表（像手机的「设置」App）：根页按分组列出各项，点一行从右边推入它的子页；左上角返回，手机上也可以从左边缘往右滑、按返回键，电脑上按 Esc。在根页再返回就关掉设置。
- **每个 agent 的设置都在这里**：根页 **「分页」**（Pages）里点 Claude Code、dimensio 的卡片，就是它们各自的设置页；dimensio 页侧栏最底下的「设置」打开的也是 dimensio 那一页（逐项见 03-dimensio.md「dimensio 的设置」）。
- 根页顶上有搜索框（见下面「搜索」）；平板、折叠屏展开、电脑浏览器上设置是左右两栏（见下面「宽屏：左右两栏」）。
- Windows 桌面客户端里的设置排法不一样，见最后一节「Windows 桌面客户端里的设置」。
- 这一版的设置是 9.35 重新设计的：以前的「Agent」分组换成了分页卡片，「服务端控制台」「额度与注册」并进了管理员的「服务器」一组，「壁纸」并进了「外观」。各行下面的灰色说明小字大多去掉了，只留状态、数字、报错和没配好时该怎么配。

## 根页一览

从上到下：

| 位置 | 内容 | 谁能看到 |
|---|---|---|
| 最上面 | 搜索框 **「搜索设置」**（Search settings） | 所有人 |
| 账户卡 | 名字、身份（管理员 / 完全信任用户 / 普通用户），有额度的成员还写着「今天还剩 N 轮」；点进去是「账户」。没登录时写「登录」 | 所有人 |
| 待办卡 | 开着、却还没配好的分页（比如 Claude 还没登录、dimensio 没有模型服务），写着「{名字} 还没配好」或「还有 N 个分页没配好」，点 **「继续设置」**（Continue）直接进第一个 | 只有管理员，有没配好的才出现 |
| **「分页」**（Pages） | 一张张分页卡片：品牌标、名字和一句状态。这台 Muse 上是 Claude Code、dimensio；打开了 Media Studio 时有 Media Studio（管理员看得到关着的 Media Studio 卡片，写着「已关闭」，见 09-media-studio.md）；装了 Antigravity（可选，见 11-antigravity.md）时有 Antigravity；装了 Codex（可选，见 12-codex.md）时有 Codex。管理员最后还有一张 **「添加分页」**（Add a page），点了去「扩展 › 功能扩展」 | 管理员看到服务器上的分页；成员看到自己能用的 |
| **「插件」**（Plugins） | **「安卓 App」**：Muse 插件的面板，见下面「安卓 App」 | 登录的人 |
| **「模型与接入」**（Models & access） | **「模型中心」**（Model Hub）、**「Agent 接入」**（Agent access） | 模型中心：管理员，和能自己接模型服务的成员（只有他自己的那一份）；Agent 接入：登录的人 |
| **「这台设备」**（This device） | **「通用」**（General）、**「外观」**（Appearance）（含壁纸）、**「主页」**（Home）、**「页面权限」**（Page permissions）、**「设备」**（Device） | 通用、外观：所有人；主页只在有主页（能用的分页不止一个）时有；页面权限、设备要登录 |
| **「服务器」**（Server） | **「服务状态」**（Status）、**「成员与额度」**（Members & quotas）、**「默认文件夹」**（Default folder）、**「扩展」**（Extensions）、**「公网访问」**（Public access） | 只有管理员 |
| **「个性化」**（Personalization） | **「扩展」**（Extensions）——只有技能：自己添加的，以及管理员给所有人加装的（见 05-customize.md「成员自己的技能」） | 注册账号（成员）；管理员的「扩展」在「服务器」一组里 |
| （不带标题） | **「提交反馈」**（Send feedback）、**「关于」**（About）（行尾是版本号；有这台设备没看过的更新日志时多一个小点）；安卓 App 里最上面还有 **「软件更新」**（Software Update） | 所有人 |

- 分页卡片上的状态是一句话：「已登录 · 本周 N%」「未登录」「没有模型服务」「没接媒体服务」「已关闭」「不可用」「可用」；成员的 Claude 卡片写「今天还剩 N 轮」。点卡片进那一页。
- 这台 Muse 上没有的：「这台设备」里的 **「手机操控」**——Muse 关掉了手机操控；「软件更新」那一行只在安卓 App 里出现（Muse 用的也是 bridge 的安卓 App，所以 Muse 的 App 里也有），网页里没有（网页总是最新的）。
- 别用「添加分页」或「扩展 › 功能扩展」装卸 dimensio、Antigravity、Codex：那会和 Muse 的部署对不上，要加减 agent 让 Muse 跑 `set-agents`（见 06-users-admin.md「开关 agent」）。

## 搜索

- 手机上点根页大标题下面的搜索框，大标题收起、右边出 **「取消」**（Cancel）；宽屏上搜索框在左列顶上。
- 按行名和关键词搜，中英文都能搜到（比如「压缩」「compact」都能找到「自动压缩点」）。每条结果下面写着它在哪：「设置 › Claude Code › 对话与工作流」这样。点一条直接跳到那一页，那一行会亮两下；回车跳到第一条。
- 只列你这个身份现在看得到的项，搜得到就点得进去。没有结果时写「没有找到「…」」。
- 「提交反馈」也能搜，点了直接弹出反馈表单；控制台里的几页（比如「服务控制」）搜到后点了打开控制台的那一页。

## 宽屏：左右两栏

- 平板、折叠屏展开、电脑浏览器（窗口宽度 700 以上）上，设置铺满整屏、分成两栏：左边一列是导航——账户卡、搜索框、**「总览」**（Overview）、各分页、下面各组；右边是选中的那一页，往里点的子页也在右边推入，顶上一行面包屑（「Claude Code › 对话与工作流」），点前面一级退回那一层。
- 刚打开时右边是「总览」：待办卡、成员自己的额度（今天 / 最近 7 天跑了几轮）、分页卡片；管理员还有服务器的几个数——**「活跃 agent」**、**「成员」**、**「设备在线」**、**「运行时长」**。
- 宽屏上单选项不推入新页，而是从行尾的当前值上弹出一张小菜单直接选。
- 窗口拉窄回手机宽度时，同一份页面照旧一页一页显示。

## 分页的设置页长什么样

Claude Code、dimensio、Antigravity、Codex、Media Studio 的设置页是同一副骨架，从上到下：

1. **头图**：品牌标、名字、一句状态（同卡片上那句；不可用时写原因）。
2. **待办**（没配好时才有）：一句话加一个就地能做的按钮——Claude「登录以后就能用」→「登录」；dimensio「给它一个模型服务」→「去加」（打开模型中心）；Media Studio「接一个媒体服务」→「去接」。
3. **用量**：Claude 页上管理员看在用的那个号（5 小时、本周、Fable），成员看自己的额度。
4. **启用与账号**：管理员的「启用 {名字}」开关（比如「启用 Claude Code」），关掉后所有人都看不到这个分页；Claude 页还有 **「订阅号池」**（Subscription Pool），dimensio 页还有 **「用的模型服务」**（Model services）。
5. **「常用」**（Common）：最常改的几项。
6. **「更多」**（More）：其余的按主题收进子页，每行点进去一页。

- 改过默认值的项旁边有个小点；单选项点进去改，改过的底部有 **「恢复默认」**（Reset to defaults）。
- 标着 **「这台设备」**（This device）的项只存在这台设备上，其余存在服务端、按账号保存，各设备一致。

## Claude Code

**「设置 → Claude Code」**（Settings → Claude Code）——「分页」里的 Claude Code 卡片（9.30 起「Claude」分页改名「Claude Code」）。对新会话生效。

| 位置 | 里面有什么 |
|---|---|
| 启用与账号 | 「启用 Claude Code」开关（只有管理员能改）；**「订阅号池」**（Subscription Pool）——只有管理员，行尾写着几个号或「智能分派」，点进去见下面「订阅号池」 |
| **「常用」**（Common） | **「权限模式」**（Permission mode）（管理员默认「自动」，其他人默认「接受编辑」）、**「回复语言」**（Response language）（跟随对话 / 简体中文 / English）、**「输出风格」**（Output style）、**「输入建议」**（Prompt suggestions）、**「对话内交互图表」**（Inline visualizations）、**「思考动画」**（Thinking animation）（这台设备：**「经典星标」**（Classic spark）（默认）/ **「新版 Claude Code」**（Claude Code (new)）/ **「新版聊天页」**（Chat (new)））、**「桌宠 Clawd」**（Clawd companion）（这台设备，默认开：Claude Code 页输入框上那只像素小螃蟹，关掉就不出现） |
| **「更多」** › **「对话与工作流」**（Chat & workflows） | **「动态工作流」**（Dynamic workflows）（关了用不了 Ultracode）、**「子 agent 调用策略」**（Subagent dispatch policy）（行尾是总开关，点进去管生效范围、几套策略、四档用哪个模型、「调用非 Claude 模型」和口述备注，见 02-claude-code.md）、**「消息被拦时自动换模型」**（Switch models when a message is flagged）、**「批准计划时可清空上下文」**（Offer to clear context when approving a plan）、**「Claude 提问无人回答时」**（When Claude’s question goes unanswered）（一直等 / 5 / 10（默认）/ 30 分钟后继续）、**「提示缓存快过期时」**（When the prompt cache is about to expire）（不提示 / 只提示（默认）/ 自动压缩，见 02-claude-code.md「用量」）；在用量弹层里拖过自动压缩点的，这里多一行 **「自动压缩点」**（Auto-compact point），点了恢复默认 |
| **「更多」** › **「会话与项目」**（Sessions & projects） | **「会话协作」**（Session collaboration）：**「Claude 发起新会话」**（New sessions started by Claude）：先问我（默认）/ 直接开始 / 只在我要求时（能跑命令的身份才有）；管理员还有 **「其它会话发来的消息」**（Messages from other sessions）。**「项目对话」**（Project conversation）（管理员和完全信任账号）：**「开讨论串前先问我」**（Ask before starting a thread），默认关；**「同时在跑的讨论串」**（Threads running at once），默认 4 条；**「每天最多新开讨论串」**（New threads per day），默认 100 条（所有项目合计）。**「整理」**（Cleanup）：**「归档不活跃的会话」**（Archive inactive sessions）：从不（默认）/ 1 / 2 / 7 / 14 / 30 天；**「清理临时对话」**（Clean up temporary chats）：**「30 天没动的」**（After 30 days untouched）（默认）/ 只留最近 10、20、50、100 条 / **「从不清理」**（Never clean up），见 02-claude-code.md「临时对话」；管理员还有 **「跟随 Claude Desktop 的归档」**（Follow Claude Desktop archiving） |
| **「更多」** › **「Git 与拉取请求」**（Git and pull requests）——能跑命令的身份 | **「分支前缀」**（Branch prefix）（默认 claude）、**「工作树起点」**（Worktree base）（当前分支 / 远端默认分支）、**「自动修复拉取请求」**（Auto-fix pull requests）、**「拉取请求合并或关闭后自动归档」**（Auto-archive after PR merge or close）、**「提交与拉取请求署名」**（Commit and PR attribution）。需要 VM 上 gh 已登录，见 02-claude-code.md「拉取请求」 |
| **「更多」** › **「通知」**（Notifications）（这台设备） | **「权限请求」**（Permission requests）、**「提问」**（Questions）、**「任务完成」**（Task complete）、**「任务出错」**（Task errors）四项，默认都开；总开关、提醒哪几类、横幅、声音在「通用 → 通知」里（见下面「通用」），总开关关着时这几项灰着 |
| **「更多」** › **「高级」**（Advanced） | **「安全」**（Security）（只有管理员）：**「允许绕过权限模式」**（Allow bypass permissions mode）（默认关，打开前再确认一次）、**「允许自动模式」**（Allow auto mode）（默认开），对这台服务器上所有人生效。**「续跑」**（Resume）：**「限额重置后自动继续」**（Auto-continue when limits reset）——撞上 5 小时限额后，额度恢复时自动接着跑完这一轮，默认开；**「自动继续被中断的对话」**（Resume interrupted conversations）——见下面。**「这台电脑」**（This computer）（能跑命令的身份）：**「用工作树」**（Use a worktree）（只管这台设备）。**「扩展与记忆」**（Extensions and memory）（只有管理员）：**「技能」**、**「连接器」**、**「插件」**——打开「扩展」页的对应标签，见 05-customize.md——和 **「定时任务」**（Routines）。**「调试」**（Debug）（只有管理员）：**「调试模式」**（Debug mode），默认关，见 02-claude-code.md「调试模式」 |

- **「自动继续被中断的对话」**：服务中途崩溃、被结束或 VM 重启打断了正在跑的对话时，服务恢复后约 15 秒自动让 Claude 从中断的地方接着做，默认开，按账号各自设置。同一件事最多连着续 3 次；中断超过 12 小时、或你已经先发了消息就不续。关掉后只留一句「这一轮没跑完」，要你自己说「继续」（见 02-claude-code.md「Claude 在干活的时候」）。
- 项目对话里讨论串用什么模型、推理强度：9.90 起这里不再单独设（以前的「讨论串模型」「讨论串推理强度」去掉了），由协调者按活的难易定；开着「子 agent 调用策略」的「发起新会话」范围时按策略分档。见 02-claude-code.md「项目对话」。
- 灰着的选项后面写着「在下方『安全』里开启」：先去「高级 → 安全」打开对应开关。
- 提示「这一项你改不了」= 你的身份没有这一项（管理员项）；「这个版本的服务端还不认这一项」= 服务端比页面旧，先更新。
- 这台 Muse 上「高级 → 这台电脑」里没有保持唤醒那两项（它们只在 Windows 主机上有）。
- **「自定义 API」这一行没有了**：给 Claude 接别家模型在 **「设置 → 模型中心」**，老的自定义 API 升级时已自动并过去（见下面「模型中心」）。

### 订阅号池（管理员）

**「设置 → Claude Code → 订阅号池」**：服务器上的 Claude 订阅账号。多个号轮换、多人共用一份订阅是否符合 Anthropic 的使用条款，由用户自行确认。

- 组标题写着「N 个号」，右边是 **「刷新用量」**（Refresh usage）按钮。每个号一行：名字、套餐标签（Pro / Max / Ultra）、**「使用中」**标记（智能分派时改成「在跑 N 个任务」），下面是 5 小时 / 每周 / Fable 三格用量和重置时间；没有 5 小时限额的号那一格写「无限制」。最后一行 **「添加账号」**（Add Account）。
- **「撞上限额时」**（When you hit a usage limit）：**「额度用尽自动换号」**（Switch accounts when a limit is reached）（号池里至少两个号才用得上），打开后直接在下面三选一分派方式——**「用满再换」**（Fill, then switch）（默认）/ **「回到首选号」**（Prefer first account）/ **「智能分派」**（Smart dispatch），以及 **「会话中无缝换号」**（Switch accounts mid-conversation）。开着时下面列 **「最近的分派」**（Recent dispatches）或 **「最近的自动切换」**（Recent automatic switches）。点下开关立刻拨过去，网络卡住时最多等 15 秒按服务器的实际状态刷新，不会一直灰着。
- 点一个号进去：头图写着它是「当前在用」还是「待用」、冻结到什么时候；**「用量」**（Usage）三条；**「冻结」**（Freeze）一组（号池里不止一个号才有）；**「切到此号」**（Switch to this account）、**「编辑账号」**（Edit account）（改名字、换令牌、手动标套餐）、**「顺序」**（Order）（上移 / 下移）、**「删除账号」**（Delete Account）。
- **冻结**：打开 **「冻结这个号」**（Freeze this account），默认一直冻到你手动关掉；下面可以改成冻 1 小时、5 小时、1 天、7 天，到点自动解冻，行里写着「18:30 解冻」这样的时间。冻结期间这个号不接任何新请求，自动换号和智能分派也不会选它（别的号都满了也不会退回到它）；正在它上面跑的任务下一步就换到别的号；冻的正好是在用的号，会当场换到下一个没冻结的号。冻着的号在列表里额度条变灰、名字旁标着冻结。
- 号池里逐号的「重置卡」在这台 Muse 上没有（公开版不带这项），号的详情页里看不到它是正常的。
- 令牌怎么拿、套餐怎么标、分派方式的细节见 06-users-admin.md「Claude 账号」。

## dimensio

- **「设置 → dimensio」**——「分页」里的 dimensio 卡片；dimensio 页侧栏最底下的「设置」打开的也是这一页。管理员看到全部（有「启用 dimensio」开关）；被授权用 dimensio 的成员也有这一页，只出他自己能改的。
- 启用与账号：「启用 dimensio」开关（只有管理员）、**「用的模型服务」**（Model services）——点了进模型中心。
- **「常用」**：**「默认运行档位」**（Default mode）、**「访问范围」**（Access）（服务器锁定了访问范围时只能看、改不了）、**「显示全部工作过程」**（Show full work process）、**「工作空间」**。
- **「更多」**：dimensio 自己的 **「子 agent 调用策略」**——行尾是总开关、**「权限规则」**（Permission rules）（「总是允许」「每次问我」「从不允许」三张清单）、**「记忆」**（Memory）、**「连接器与技能」**（Connectors and skills），以及偏好的几个分组（对话、上下文与成本、会话协作、通知等）和 **「高级」**（Advanced）（**「导出诊断包」**（Export diagnostic report）、版本）。逐项见 03-dimensio.md「dimensio 的设置」。
- **这一页不管模型**：新对话的默认型号、思考深度、Fast mode 就是 dimensio 输入框型号菜单里最后选的；模型服务和 key 在「设置 → 模型中心」。成员现在网页上没有地方给 dimensio 填自己的 key（见 03-dimensio.md「配 key」）。

## Antigravity

- **「设置 → Antigravity」**（Settings → Antigravity）——装了 Antigravity（可选、实验性，见 11-antigravity.md）才有，「分页」里的 Antigravity 卡片；Antigravity 页侧栏最底下的「设置」打开的也是这一页。
- 启用与账号：「启用 Antigravity」（只有管理员能改）、**「Google 账号」**（Google accounts）（只有管理员：号池、用量、撞上限额时的自动换号；每个号也能冻结，同上面 Claude 的号池；其中「添加 Google 账号」由本机 agy 在单独目录里托管登录，Muse 上还没实测；这样加的号目前在对话里用不上，见已知问题 `agy-pool-login-not-used-by-chat` 和 11-antigravity.md「登录」一节的本机登录）。
- **「常用」**：**「默认运行模式」**（Default execution mode）、**「默认项目工作空间」**（Default project workspace）、**「界面主题」**（Theme）、**「对话字号」**（Chat font size）（后两项只管 Antigravity 页）。
- **「更多」**：**「扩展与工具」**（Extensions & tools）（Bridge 工具协同；MCP 服务器和 CLI 插件只有管理员；附加工作目录、系统提示追加）、**「会话管理」**（Session management）（已隐藏的会话）、**「高级」**——只有管理员：运行状态与更新（常驻进程、CLI 版本、日志、重启、检查 CLI 更新）和调试。逐项见 11-antigravity.md「Antigravity 的设置」。
- 这一页的设置存在服务端，按账号保存。成员（只有完全信任档能开 Antigravity）只看到他能改的几组。

## Codex

- **「设置 → Codex」**——装了 Codex（可选、实验性，见 12-codex.md）才有，「分页」里的 Codex 卡片；Codex 页侧栏最底下账号菜单里的 **「Codex 设置」**（Codex settings）打开的也是这一页。
- 启用与账号：「启用 Codex」（只有管理员能改）、**「ChatGPT 账号」**——只有管理员：号池（ChatGPT 账号走设备码登录，也能加 API key）、用量、**「共享给成员」**（Share with members）、停用、冻结，以及 **「撞上限额时」**（When you hit a usage limit）的自动换号。
- **「常用」**：**「批准策略」**（Approval policy）、**「沙盒设置」**（Sandbox settings）、**「网页搜索」**（Web search）、**「推理摘要」**（Reasoning summary）、**「完成提示音」**（Completion sound）（这台设备）。
- **「更多」**：**「新对话默认」**（New chat defaults）（输出详细程度、允许网络访问、自定义指令）、**「成员的默认档」**（Member defaults）（多人用时）、**「外观」**（Appearance）——吉祥物在 Muse 上用不了、吐字震动——、**「高级」**（Advanced）——实验性质功能、空闲停进程、Codex 程序版本、已归档的对话、技能与连接器。逐项见 12-codex.md「Codex 的设置」。
- 成员（只有完全信任档能开 Codex）只看到 **「你的默认档」**（Your defaults）、完成提示音、外观和自己的已归档对话。

## Media Studio

- **「设置 → Media Studio」**（Settings → Media Studio）——打开了 Media Studio 时「分页」里的 Media Studio 卡片，Media Studio 页右上角的齿轮打开的也是这里。
- 管理员：「启用 Media Studio」开关、**「媒体服务」**（Media providers）（跳到模型中心、Google 云凭据）、四种媒体各自的 **「默认模型」**（Default models）、作品存进工作空间的位置（**「存储」**（Storage）），以及「高级」里哪些 agent 能生成、能生成哪几种、视频最高分辨率、内容安全过滤。成员：自己的默认模型和存储，以及自己接的媒体服务。
- 逐项见 09-media-studio.md「设置 → Media Studio」。

## 模型中心

**「设置 → 模型中心」**（Settings → Model Hub）——根页「模型与接入」一组里的那一行（dimensio、Media Studio 页上的「用的模型服务」「媒体服务」也跳到这里）：Claude、dimensio、Media Studio 用的模型服务（接口地址 + API Key）都在这里加，一个服务加一次，再按模型决定给谁用。以前「设置 → Claude」里的「自定义 API」、dimensio 自己的模型服务和厂商 Key、Media Studio 的媒体服务，升级后第一次启动都自动并了进来，老对话照常能接着聊。

- 管理员看到整台服务器的总览：添加服务、识别模型、勾给哪个 agent、多把 Key、测试、**「共享给成员」**（Share with members）、Vertex AI（Google 云凭据）。成员只有自己的 **「我的服务」**（My providers）和 **「管理员共享给你的服务」**（Providers shared with you by the admin）。
- **在 Muse 上要先放行网站**：加服务之前让 Muse 跑 `allow-sites <接口地址>`，用户在 Muse 里批这个地址的审核卡（选项见 `../MUSE.md` 2.0）；没放行的话识别模型、测试和对话都会一直等到超时。服务上的「走出站代理」开关要保持打开。
- 逐项说明、报错对照、迁移细节见 10-model-hub.md。

## Agent 接入

**「设置 → Agent 接入」**（Settings → Agent access）——根页「模型与接入」一组：让别的 agent（比如部署它的 Muse、Claude Code、脚本）经 HTTP 直接调用这台 Muse Bridge——读项目手册、给 Claude 派活、管文件和定时任务、看谁在跑——不用开浏览器模拟点击。**所有登录的人都能给自己生成**，每个人只管自己的密钥。

- **「地址」**（URL）：**「Agent 入口」**（Agent endpoint）（路径是 `/agent`）和 **「项目手册」**（Project handbook）（`/agent/manual`），各有复制 / 打开按钮。
- **「生成密钥」**（Create key）：给每个 agent 单独起个名字（比如「我的 Muse」），点 **「生成」**（Generate）。新密钥**只显示这一次**：点 **「复制给 agent 的说明」**（Copy instructions for the agent）把带地址的说明整段交给 agent，或 **「复制密钥」**（Copy key）；点 **「我已保存好」**（I’ve saved it）之后就再也看不到了，丢了就吊销再生成。
- **「密钥」**（Keys）列表：每把显示创建时间、最近使用、到期日；**「吊销」**（Revoke）→ **「确认吊销」**（Confirm revoke）后用这把密钥的 agent 立刻失去访问。
- 密钥**等同你的登录**：只带生成它那个人的权限（管理员的密钥能做管理员能做的，成员的只能动自己的东西）；**90 天后过期**。
- **改密码 / 重置访问令牌会让全部密钥立即失效**（成员改密码，管理员重置访问令牌）。
- 给 Muse 用：用户生成后把密钥交给 Muse，Muse 怎么用见 `../MUSE.md` 4.8。别把密钥发在公开的地方。

## 安卓 App

设置根页 **「插件」**（Plugins）分组里的 **「安卓 App」** 一行（英文界面下这一行也写中文，页面里面是英文）。内容看在哪儿打开：

- **在新 App 里**（就是 bridge 的安卓 App）：**「这台手机」**（This phone）一组——**「你正在用安卓 App」**（You are using the Android app）和服务器的版本号，说明 App 跟着这台服务器的版本更新：服务器升级后，设置根页的 **「软件更新」** 会提示新版本。换地址不在这一页，在「设置 › 关于 › 服务器地址」（**「更换服务器地址」**）。
- **在旧版 Muse App 里**（已停止更新）：**「这台手机」**一组里写着 **「旧版 App 已停止更新」**，下面是 **「下载新版 App」** → **「下载」**。
- **在手机浏览器里**：**「下载 apk」**（Download the apk）→ **「下载」**（Download）；**「GitHub 发布页」**（GitHub releases）→ **「打开」**（Open）。
- **在电脑上**：同样有下载和 GitHub 发布页，另外显示一个二维码，手机扫了直接下载。
- 底下一段说明：App 把界面装在手机里，网速慢也能秒开，图标上写的是 The Bridge、进去后显示 Muse Bridge；没有 iPhone App，在 Safari 里「添加到主屏幕」。详见 01-access.md。

## 通用

「这台设备」一组的 **「通用」**（General）：

| 设置 | 选项 | 默认 | 说明 |
|---|---|---|---|
| **「通知」**（Notifications） | 点进去一页 | 开 | 见下面「通知」 |
| **「语言」**（Language） | 简体中文 / English | 跟浏览器语言 | 改了页面会重新加载；dimensio 用同一个设置 |
| **「原图加载」**（Load full-resolution images） | 开 / 关 | 关 | 开了看图直接加载原图（最清楚但费流量）；关着时先看约 1280 像素的轻量图，放大再换原图 |
| **「使用系统的文字选择」**（Use system text selection） | 开 / 关 | 关 | 只管手机上长按选字：开了用手机系统自带的选择柄和菜单，关着用 Muse Bridge 自己的墨色选区、放大镜和工具条（见 01-access.md「手机上的操作习惯」）；开着读屏（TalkBack）时自动用系统的 |
| **「后台运行」**（Run in background） | — | — | 只在安卓 App 里：写着「未开启」时点一下，让系统不限制 App 在后台运行 |

### 通知

**「设置 → 通用 → 通知」**（Settings → General → Notifications）：会话消息通知——**每个会话单独一条**，标题就是会话名；正看着的那个会话不提醒。Claude 和 dimensio 的会话都算。

- **「接收通知」**（Allow notifications）：总开关，默认开。
- **「提醒哪些事」**（Notify me about）：**「在等你回答」**（Waiting for your answer）、**「需要你批准」**（Needs your approval）、**「完成」**（Done）、**「出错」**（Failed）。
- **「提醒方式」**（Alerts）：**「横幅」**（Banners）——页面开着、在看别处时滑出一张横幅；**「显示内容详情」**（Show previews）——关掉后通知只写「你有一条新消息」；**「声音」**（Sound）和 **「提示音」**（Notification sound），手机上还有 **「振动」**（Vibration）。
- **网页里**：页面在后台时靠浏览器的系统通知，要先点 **「允许浏览器通知」**（Allow browser notifications）并在浏览器的弹窗里允许；写着「已被拒绝」时，到地址栏左边的网站设置里把通知改回允许。
- **安卓 App 里**：通知进手机通知栏；**「后台保持接收」**（Stay connected in background）打开后，没有会话在跑时也常驻一条不响的通知，电脑上或定时任务发起的会话有动静也能马上提醒（多耗一点电）。
- **「发一条测试通知」**（Send a test notification）：试一下能不能收到。
- Claude 那边每一类还能在「设置 → Claude Code → 更多 → 通知」里单独关（只管这台设备）；dimensio 那边在「设置 → dimensio」的「通知」分组里。

## 外观（含壁纸）

「这台设备」一组的 **「外观」**（Appearance），行尾写着现在是「明亮」「深色」还是「自动」。上半截是明暗，下半截是壁纸（9.82 起壁纸并进了这一页，根页不再单列「壁纸」「流体壁纸」）。

- **「明亮」**（Light）/ **「深色」**（Dark）两张小样卡选一张；小样卡里直接透出那个主题正在用的壁纸。手动选了就不再跟随系统。
- **「跟随系统明暗」**（Match system appearance）：跟着手机 / 电脑的深浅色自动换。
- **「禁用系统转场动画」**（Turn off transitions）：关掉页面切换的动画。
- 明暗是**全站统一**的：主页、Claude 页、dimensio 页、Media Studio、设置一起变。在 Claude 页单击星标、在 dimensio 页点月桥标志、在主页点左上角的品牌名（这台 Muse 上是「MUSE / BRIDGE」两行大字）也能切，见 01-access.md「语言和主题」。

### 壁纸

壁纸是主页的背景，**只存在这台设备上**。没有主页（只能用一个分页）时外观页没有壁纸这一截。

- **默认壁纸是「月尘」**：新装、还没自己选过壁纸的设备，明亮和深色两个主题都用月尘；已经选过的不受影响；选的上传壁纸被删掉时也退回月尘。
- **「实景预览」**（Live Preview）：设置页退开，直接在主页上看效果；**「空间壁纸」**（Spatial wallpaper）（视差）开关在预览里。
- **「明暗通用」**（Light & dark）：**「月桥」**（Moon Bridge）、**「弦渡」**（String Crossing）、**「月尘」**（Moon Dust）三张动态壁纸，一张管两个主题——卡片左半是明亮下的样子、右半是深色，哪个主题在用它哪一半打勾。换明暗时它们不换图，而是自己把黄昏或黎明演一遍。它们是实时算出来的画面，比静态图更吃显卡。
- **「跟着时间变化」**（Follow the time of day）：两个主题都用着同一张明暗通用的壁纸时才出现。打开后白天是明亮、夜里是深色（清晨 5:00–7:30 慢慢亮，傍晚 17:00–19:36 慢慢暗，天色过半时全站明暗一起换）。它和「跟随系统明暗」只能开一个；手动换一次明暗就会关掉它。
- 正用着的动态壁纸有参数可调时（比如月尘），这一截多一行「月尘参数」：颗粒怎么散、夜里的光多亮多长、雾纹的样子都能拖滑块调，拖的时候直接看主页上的效果；调过的行尾写 **「已调整」**（Adjusted），页底 **「恢复默认参数」**（Reset to defaults）。
- **「明亮主题壁纸」**（Light theme wallpapers）里有 **「多洛米蒂」**（Dolomites），**「深色主题壁纸」**（Dark theme wallpapers）里有 **「流光」**（Flux）；两组都能 **「相册上传」**（Upload photo）自己的图（长按自己上传的可以删）。也可以只给一个主题选明暗通用的那几张，另一个主题另选。
- **「流体壁纸」**（Fluid wallpaper）：深色主题用着流光时，外观页最下面有这一行，点进去调颜色、画面和海浪参数，底部可以恢复默认。
- 手机上要是发热或不够顺，在 **「设置 → 外观」** 里把明亮换回「多洛米蒂」、深色换回「流光」就行。

## 主页

**「设置 → 主页」**（Settings → Home）：主页上摆哪些入口、什么顺序。没有主页（只能用一个分页，打开网址直接是那个分页）时没有这一行。

- **「主页上的入口」**（Home screen items）：每个入口一行——内置的 Claude Code、dimensio、Media Studio（打开了才有），以及插件应用。每行有上移 / 下移两个箭头调顺序，右边的开关管在不在主页上显示（内置的也能藏）；收进「更多」的那几个行里写着 **「在「更多」里」**（In “More”）。
- 主页最多摆 8 个，多出来的收进最后一格 **「更多」**（More）。**只影响这台设备**，换设备要重新调。
- **「恢复默认」**（Reset to defaults）：按默认顺序摆、全部显示。
- **「新建应用」**（New app）——只有管理员：交给 Claude 做一个主页上的应用，见 05-customize.md「插件做成的应用」。
- 在主页上长按一个方块（电脑上右键）选 **「从主页隐藏」**（Hide from Home Screen），藏掉的也在这里打开开关找回。

## 页面权限

**「设置 → 页面权限」**（Settings → Page permissions）：插件应用的页面向你要过的权限——**以你的身份和 Claude 对话**、**读写你在选择器里选中的文件**。每个插件一组，列出它要过的每一项和什么时候允许的，点 **「撤销」**（Revoke）收回；撤销文件权限会先确认，已经交给页面的文件随之失效。撤销以后页面再要用，会重新问你。

- 授权跟人走：管理员和每个成员各管各的。没有插件要过权限时，这里写 **「没有要过页面权限的插件」**（No plugins have asked for page permissions）。
- 应用页面 ⋯ 菜单里的 **「页面权限」** 打开的也是这一页。详见 05-customize.md「插件做成的应用」。

## 设备

**「设置 → 设备」**：把装了 bridge **Windows 桌面客户端**的电脑登记成设备，让 Claude 能看那台电脑的屏幕、操作它（要那台电脑自己允许）。登录的人都能管自己的设备；根页这一行尾写着几台在线。

- 前提：用户在电脑上装 bridge 的桌面客户端、连这台服务器并用同一个账号登录。**只有绑了自己域名（固定地址）时客户端才会登记设备**；用临时地址时客户端只当网页窗口用，这里一直是空的。
- **在 Muse 上这一页什么时候有用**：只有上面这个前提成立、登记了电脑之后。没有登记的设备时，Claude Code 页上也没有操作电脑的能力（02-claude-code.md「没有的功能」）；手机不能登记成设备，Muse 关掉了手机操控。
- **「我的设备」**（My devices）：登记过的电脑和在线状态；点进去可以改名、断开、吊销（吊销后那台电脑要重新登录才能再连）。
- **「端口转发」**（Port forwarding）：把电脑上的本机端口（比如开发服务器）接到服务器上，手机也能打开、Claude 也能用；**「新的转发…」**（New forward…）选电脑、填端口 → **「接通」**（Connect）。持有地址的人都能访问，不用了就删掉。
- 在桌面客户端里打开这一页，最上面还有 **「这台电脑」**（This computer）：**「关闭」** / **「只看」**（View only）/ **「操作」**（Control），决定 Claude 能不能动这台电脑；档位由那台电脑自己把关，服务器改不了。
- 管理员能在控制台的「设备」页（或「服务器 › 成员与额度 › 所有人的设备」）看到所有人的设备；成员允许了「看他的电脑」，管理员才能看他那台的屏幕。

## 服务器（管理员）

根页的 **「服务器」**（Server）一组只有管理员看得到。9.35 起原来单独的「服务端控制台」「额度与注册」两行并进了这一组；控制台本身还在，从下面几行直达它的对应页面（控制台的各页见 06-users-admin.md）。

- **「服务状态」**（Status）：行尾写着「运行中 · 已运行多久」，点了打开控制台的 **「总览」**（Overview）。
- **「成员与额度」**（Members & quotas）：行尾写着几个人、注册开没开。点进去：
  - 最上面一组（标题是「N 人」）：**「管理成员」**（Manage members）（只自己用时叫 **「服务账号」**（Service account））——邀请、停用、授权，打开控制台的「用户」页；**「会话 / 续聊」**（Sessions）、**「定时任务」**（Routines）、**「媒体」**（Media）、**「所有人的设备」**（Everyone’s devices）——各打开控制台的同名页。
  - 多人用时还有 **「注册」**（Sign up）：**「凭邀请码注册」**（Invite-code sign-ups）开关；**「注册用户的默认额度」**（Default quotas for registered users）：每天最多几轮、最近 7 天最多几轮、每天 / 最近 7 天最多花多少（美元）、全服同时最多几轮，没设的写「不限」；「每天」按哪个时区换日（Time zone for daily resets）。更多选项在控制台的「额度与注册」页，见 06-users-admin.md「额度与注册」。
- **「默认文件夹」**（Default folder）：行尾是路径的最后两级。点进去看整条路径和状态（**「正在用」**、**「重启服务端后生效」**（Takes effect after a server restart）、**「由环境变量 VAULT_PATH 指定」**（Set by the VAULT_PATH environment variable）），**「换一个…」**（Change…）可以填路径或在服务器上选文件夹；换了要重启服务端才生效，页面上有 **「重启」** 按钮（等没有在跑的对话再重启）。下面 **「用在这几处」**（Used for）写清它管哪些地方：**「文件面板」**（Files）从这里打开、**「新对话没选项目时」**（New chats without a project）落在这里、**「Media Studio 生成的文件」**（Media Studio output）存在这里（打开了 Media Studio 才有这一行）；多人用时还写着 **「成员的个人空间」**（Members’ personal spaces）在哪。
- **「扩展」**（Extensions）：技能、连接器、插件、功能扩展，见 05-customize.md；有插件可更新时行尾写着「N 个插件有更新」。
- **「公网访问」**（Public access）：行尾写着「临时地址」「固定地址」或「未开启」，点了打开控制台的 **「服务控制」**（Service）页（运行状态、重启、日志、版本，见 06-users-admin.md「服务控制」）。公网地址本身在「关于」里能看、能复制。

## 账户

- 页头：头像字母、用户名、身份（**「管理员」**（Admin）/ **「完全信任用户」**（Full trust user）/ **「普通用户」**（Standard user））。
- **「用量」**（Usage）：共享 Claude 订阅的用量——当前 5 小时窗口和本周各用了多少、多久后重置（80% 以上变红）。大家共用这一份。
- **「我的额度」**（Your usage）——只有注册账号有：今天和最近 7 天跑了几轮、花了多少，管理员设了上限时显示「已用 / 上限」；没设就写「不限」。
- **「管理员可见性」**（Admin visibility）——只有注册账号（成员）看得到，管理员本人没有这块。管理员默认只能看到你的会话标题、时间和用量；下面几个开关由你决定：
  - 允许查看对话内容：Claude 对话正文、定时任务的提示词和结果；
  - 允许代聊与代答：管理员可以在你的空间里代你发消息、替你回答提问和审批（代发的消息开头标着「【管理员代发】」）；接着聊你自己的会话，还要同时允许查看对话内容；
  - 允许看你登记的电脑（见上面「设备」）。
  - 技术上服主仍能读到服务器上的文件，这里约束的是控制台的默认行为。
- **「管理员的访问记录」**（Admin access history）——同样只有成员看得到：管理员每次查看内容、代聊代答都记在这里，同时会弹一句提示。
- **「我的文件夹」**（My folder）——只有成员：**「在文件里打开」**（Open in Files）自己的个人空间（见 04-files.md）。管理员的文件夹在「服务器 › 默认文件夹」。
- **「扫一扫 · 登录网页版」**（Scan to sign in on the web）——只在手机、平板上有：扫电脑上的二维码帮它登录（见 01-access.md）。
- **「修改密码」**（Change password）——只有注册账号有（见 01-access.md）。
- **「切换账号」**（Switch Account）：这台设备上登录过的账号，当前这个打勾；点另一个直接切过去，不用重新输密码；**「添加账号」**（Add Account）再登一个号，原来的照样留着；× 从这台设备移除。见 01-access.md「切换账号、退出登录」。
- **「退出登录」**（Sign out）：只退出这台设备上的当前账号。

## 提交反馈

**「提交反馈」**（Send feedback）：弹出一张表单，写下遇到的问题、想要的功能（**「写下你的反馈…」**（Write your feedback…）），可以 **「添加图片或视频」**（Add image or video），点 **「提交」**（Submit）。桌面客户端里是左栏的 **「反馈」**（Feedback）分区。

- **每条反馈都先存在这台服务器上**：VM 的 `/home/hatch/bridge-srv/feedback/reports/` 里，每条一个文件，Muse 可以直接读（推送没开时，管理员打开表单会在下面看到这个位置）。
- **要不要同时发给开发者，看两道开关**，缺一道就只留在服务器上（提交后显示 **「已记下，服务器管理员会看到。」**（Saved. The server admin will see it.））：
  1. 管理员在表单底部打开「把用户反馈同时发给 Muse Bridge 项目的公开 GitHub Issue」（Share user feedback with the public Muse Bridge GitHub issues）。默认关，只有管理员看得到；说明里写着「这个去向是公开的…请提醒大家别写隐私、账号和密钥」。关掉时还没发出去的会一并取消。
  2. 打开之后，每个人提交时表单里多一行「这条也发给 Muse Bridge 项目的公开 GitHub Issue」（Also send this to the public Muse Bridge GitHub issues），默认不勾，每一条都要自己勾了才发。下面的小字写明发什么、**这是公开发布、任何人都能看到**，以及图片不会公开发布（只记张数）、视频不发。
- 两道都开了：提交后显示「已记下，也会转给 Muse Bridge 项目的公开 GitHub Issue。」，这条反馈经 Muse Bridge 的反馈服务提交成 **Muse Bridge 在 GitHub 上的公开 Issue**——谁都能看到。发出前去掉账号名和服务器地址，再把令牌、邮箱、网址、路径、IP 打码；图片只在 Issue 里记个数，图片本身留在服务器上。所以别在文字里写隐私。发不出去（网络、审核卡没批）会自动补发。
- （这几行界面文字是「…发给 {去向}」的模板，去向由这台 Muse 的部署声明填进去；bridge 本体上那里写的是「bridge 开发者」。）
- 出错时自动上报（服务崩溃、更新失败这类）是另一回事：没有网页上的开关，装的时候问过用户，之后让 Muse 用 `feedback-auto on` / `feedback-auto off` 改。它和上面的两道开关互不影响。

### 让 Claude 看看是不是 bug（「问 Claude」）

- 界面上弹出红字报错时，提示条右边有 **「问 Claude」**（Ask Claude）：点一下会开一个新的 Claude 对话，把报错和出错的界面填进输入框，补一句就能发。Claude 页对你开着才有这个按钮。
- 也可以直接在 Claude 对话里说「是不是出 bug 了」。Claude 先看现场：版本、服务已运行多久、上报会发到哪。**只有管理员身份它才看得到服务器最近的报错日志和崩溃记录**；成员看不到服务端日志（里面有别人的活动），Claude 就靠你的描述、截图和它自己复现。
- 是操作或配置问题，它直接帮你解决，不上报。认定是 bug 时，它会先跟你说清要报什么（标题、现象、复现步骤、相关的几行日志）、发到哪，**你同意了才上报**。去向跟上面的表单一样：服务器上的反馈库总存一份（标着「经 Claude 诊断后上报」）；管理员开着上面那个推送开关、你也同意发出去时，才提交成 Muse Bridge 的公开 GitHub Issue——Claude 跟你确认时会说明这是公开的、别写隐私、截图不公开。你是管理员而开关关着时，Claude 会问你要不要顺手打开它。
- **dimensio 也能做同样的事**：在 dimensio 里说「是不是出 bug 了」，它会查 bridge 的项目手册、看现场（同样只有管理员看得到服务端日志），确认是 bug 后跟你说清内容和去向再上报，去向和 Claude 一样。上报这一步每次都会弹一张审批卡，你点允许才发。dimensio 还能用同一套接口查手册回答「怎么用」、替你操作 bridge（找会话、建定时任务、带你去某一页之类），删除这类危险操作同样每次弹审批卡。这些工具跟设备通道走：在「设置 → 扩展 → 功能扩展」里把「设备」关掉的话，dimensio 就没有它们了（Muse 装好时是开着的）。
- 也可以直接跟 Muse 说「报告一个 bridge 的问题」：Muse 先判断是不是已知问题 / 配置问题，再出草稿给你看，你同意才发（`../MUSE.md` 第 8 节）。Muse 的报告只带版本、服务状态和程序自己的报错，不含对话、文件、key 和地址，不用 GitHub 账号。三条路最后都到同一个 GitHub 仓库，同一件事报一次就够。

## 关于

- 页头是应用图标、Muse Bridge 和版本号。这里的版本号是 bridge 本体的版本；Muse Bridge 自己的版本看 Muse 结果块里的「运行版本」，或让 Muse 跑 `status`。
- **「服务器地址」**（Server URL）：这个网页连的是哪台服务器。在网页里别改它；在安卓 App 里点这一行会弹出 **「更换服务器地址」**，临时地址变了、App 没自动跟上时在这里填新地址。
- **线路**：服务器配了不止一条公网线路（备用地址）时，这里每条线路一行，写着实测的速度；App 里还有 **「当前线路」**（Current route）写着正在用哪条。App 自己挑快的那条用，正在用的断了大约一秒内自动换到另一条，这里只显示、不用手动选。没配备用线路的服务器只有一条，不出这几行。
- **「让另一台设备扫码连接」**（Let another device scan to connect）→ **「显示二维码」**（Show QR code）：给自己的另一台手机扫，扫到的会以你的身份登录（3 分钟内有效、只能用一次）。
- **「服务器」**（Server）一组（登录后才有）：**「公网地址」**（Public URL）（点一下复制）、**「地址类型」**（Address type）：临时地址（重启会换）/ 固定地址、**「后端」**（Backend）已运行多久。
- **「服务端更新」**（Server update）一组（只有管理员）：**「服务端版本」**（Server version）写着现在的版本。这台 Muse 上这一行不能点、没有「一键更新」，下面的小字写着「这台是 Muse 部署：在 Muse 里说「更新 bridge」…」——要更新就跟 Muse 说（`../MUSE.md` 第 6 节）。
- **「下载 App」**（Download the apps）一组（网页里、登录后才有）：**「Windows 桌面客户端」**（Windows desktop app）和 **「安卓 App」**（Android app）两行，带版本和大小，点 **「下载」**（Download）就开始下。版本和这台服务器对齐；Windows 客户端的安装包放在 GitHub 上，点了会转到 GitHub 下载。服务器上暂时没有可发的版本时，这一行写 **「这台服务器没有可发的版本」**，有发布页就显示 **「去发布页」**（Release page）。
- **「网页版总是最新的」**（The web app is always up to date）：界面由服务器直接提供，刷新页面就是服务器上的版本。安卓 App 里这里是 **「软件更新」**、**「自动检查更新」**（Auto-check for updates）和 **「安装权限」**（Install permission）。
- **「更新日志」**（Changelog）：每一版更新了什么（bridge 本体的版本，从最早的到现在都在），新的在最上面、按天分组；每版一行标题和说明的头两行，点一下展开全文。顶上 **「搜索更新内容」**（Search the changelog）能按功能名里的词（比如「壁纸」）或版本号（比如 9.8）找。有这台设备没看过的版本时，根页「关于」后面有个小点、这一行写着「新 N 版」，打开后在上次看到的地方画一条「上次看到这里」，返回时小点就收掉了。安卓 App 里你装着的那一版标「当前」，服务器上有、手机还没装的标「未安装」。

## Windows 桌面客户端里的设置

桌面客户端里设置是一个窗口：左栏最上面是 **「搜索」**（Search）和账户行，下面一列分区，右边是选中的那一区。各分区的内容和网页版对应的那一页一样，差别是：

- 左栏分区从上到下：**「通用」**、**「外观」**——含壁纸，9.82 起侧栏不再单列「壁纸」——、**「主页」**——有主页时才有——、**「页面权限」**（登录后）、**「快捷键」**（Keyboard shortcuts）；各个分页（Claude Code、dimensio，打开了才有的 Media Studio、装了才有的 Antigravity 和 Codex）、**「模型中心」**（Model Hub）、**「Agent 接入」**（Agent access）；**「扩展」**、**「额度与注册」**（Quotas & sign-ups）（多人用时才有）、**「设备」**；插件面板（**「安卓 App」**）；**「连接与更新」**（Connection & updates）、**「反馈」**（Feedback）。
- 网页版「服务器」一组在客户端里没有成组：扩展、额度与注册是左栏的分区，**「服务端控制台」**（Admin console）是「连接与更新」里的一行。
- **「连接与更新」**里是网页版「关于」的内容：服务器地址（可以填新地址 **「连接」**）、**「当前线路」**、**「后端」**、服务端控制台；**「公网」**一组的公网地址和地址类型；**「手机扫码连接」**（Connect a phone）；**「手机 App」**（Phone app）；**「服务端更新」**；客户端自己的 **「软件更新」** 和 **「自动检查更新」**；**「更新日志」**：有没看过的版本时侧栏「连接与更新」后面多一个小点。
- 「外观」里明暗是三张卡片：**「明亮」**、**「深色」**、**「跟随系统」**（System）。
- 「通用」里多一项 **「开机自动启动」**（Run on startup）。

## 存在哪

- **只存在当前这个浏览器 / 设备里**：「通用」「外观」（含壁纸）「主页」，以及各页里标着「这台设备」的项（思考动画、桌宠 Clawd、Claude 的四类通知、用工作树）；换设备要重新设。
- **存在服务端、按账号保存**（各设备一致）：Claude Code、dimensio、Antigravity、Codex、Media Studio 这几页的其余设置（Codex 的「外观」存在这台设备上）；模型中心里的服务；号池、成员与额度、默认文件夹这类服务器设置。
