# Muse Bridge 使用说明书 · 目录（写给 Muse）

> 读者：Muse（你）。用户在你的 VM 上装了 Muse Bridge，用浏览器打开一个网址来用 **Claude Code** 和 / 或 **dimensio**。
> 这份说明书讲「界面怎么用」；「装、运维、出问题怎么修」在 `../MUSE.md`。说明书跟着版本走，每次更新都会换成新版本的。

## 怎么用这份说明书

1. 用户问「怎么用 / 在哪里 / 能不能」：先在下面的「按问题找章节」里找到章节，读完那一章再回答。别凭印象——界面会随版本变。
2. 回答时给出**界面上的名字和点击路径**。说明书里界面名字写成 **「中文」**（English）：用户的界面是中文就说中文名，是英文就说英文名（界面语言跟浏览器走，用户也可能在设置里改过）。
3. 说明书里没写的，直说「说明书里没写」，别编按钮和功能；可以问用户要不要告诉开发者补上（`../MUSE.md` 第 8 节 `--kind docs`）。
4. 用户说的现象像是出了问题：先按 `../MUSE.md` 第 8 节判断（先跑 `known-issues` 看是不是已知问题），再决定要不要报告。
5. 你看不到用户的屏幕。带用户操作时，一步说一件事，等他确认看到了、做完了再说下一步。
6. 答得简短，但别漏掉会让用户吃亏的东西：
   - 排查类问题（转圈、没反应、报错）：章节里列了几种可能，每种都提一句，按常见程度排，先让他查第一种。
   - 隐私、数据、安全类问题：章节里那几条都讲到（存在哪、谁能看到、发给了谁、别放重要数据）。
   - 回答里提到的做法有限制、会丢东西、或者有坑（比如重启后没了、不能撤销、按服务器时区），顺带一句。

## 章节

| 文件 | 讲什么 |
|---|---|
| [onboarding.md](onboarding.md) | 入门讲解：几档讲解各自怎么带（5 分钟快速上手、Claude Code 深入、dimensio 深入、管理员、手机），以及更新后怎么演示新功能 |
| [01-access.md](01-access.md) | 打开与登录：公网地址、管理员令牌、账号密码、注册、扫码登录、换了地址要重新登录、切换账号（一台设备留着几个账号的登录、添加账号）与退出、主页（摆哪些入口、长按「从主页隐藏」、最多 8 个其余进「更多」）、安卓 App（下载、第一次连接、换地址、几台服务器来回切（账户卡里的「切换服务器」）、更新、旧版迁移）、iPhone、Windows 桌面客户端、命令面板（Ctrl+K / 主页下拉：搜会话、命令、设置、文件、手册，结果带动作，一句话任务）、语言和明暗 |
| [02-claude-code.md](02-claude-code.md) | Claude Code 页：对话、项目（改名、归档全部）、临时对话、历史对话（搜索、归档、收藏带上子会话、折叠子会话）、模型和思考深度、权限模式（输入框左下角的圆环，和用量环合在一起）与批准卡、发送键（箭头发送 / 方块停止 / 带横线是稍后发送）、插话（「立即打断」「撤回」）与排队发消息、Esc 停止、往上翻不被拽回、附件与图片 / 视频预览、斜杠命令、会话消息通知、限额卡、会话协作（含和 dimensio 互相派活）、全 agent 协作（协作空间、工作组、主页协作通览）、项目对话（协调者拆活、讨论串并行做、项目概览）、拉取请求（PR）、子 agent 调用策略（按难度档选模型）、交互图表、速度档（Fast / Ultrafast）与运行速度（tok/s）、运行组件、工作台（记忆板、终端 / 文件 / 任务 / 审阅；卡片间拖缝调高度；终端和 dimensio 共用、浅色配色、「适配面板」）、worktree、引用对话（含别家 agent 的会话）、定时任务、调试模式 |
| [03-dimensio.md](03-dimensio.md) | dimensio 页：设置（都在「设置 → dimensio」）、选模型和厂商、配 key（都在模型中心；成员现在网页上填不了自己的 key）、型号菜单（思考深度滑块、原地换服务）、附件（拖进输入框、小图预览）、卡片式工作区（和 Claude 同一套外壳，终端和 Claude 是同一个）、Fast mode、联网搜索、项目和访问范围、权限规则、记忆（含空闲时整理）、子 agent 和任务、和 Claude 互开子会话、工作区协同、拉取请求、后台任务通知、空闲压缩、产物文件 |
| [04-files.md](04-files.md) | 文件：工作空间在哪、上传下载、新建 Markdown、压缩、隐藏项、显示方式与排序（列表 / 图标、电脑上的预览窗格与快速查看）、预览（统一查看器：前后翻、⋮ 菜单、各类文件能看到什么、Office 文件与 LibreOffice）、Markdown 编辑、把文件发给 AI、用插件应用打开文件、分享链接（文件 / 文件夹；对话快照没有入口） |
| [05-customize.md](05-customize.md) | 扩展（设置 › 扩展）：技能、连接器、插件（装、配置、按 agent 启用、个人 / 全局）、远程连接器授权（OAuth）与控制面板（连接 / 断开连接 / 工具权限）、自备 OAuth 应用（Gmail、Zoom）、Muse 上不能 OAuth 登录的几家（Figma 个人访问令牌、refresh_rejected）、官方市场、插件做成的应用（主页图标、Claude 侧栏的应用、要你同意的页面权限、「新建应用」）、功能扩展（内置功能开关，别动 Muse 关掉的几项；插件详情里的能力、用量、定时任务、插件日志） |
| [06-users-admin.md](06-users-admin.md) | 多人使用与服务端控制台：邀请码、普通账号和完全信任账号的区别、单人 / 多人（控制台里只读，在 Muse 里说）、额度、管理员可见性（隐私）、给谁开 dimensio、Claude 账号（订阅账号池）、服务控制、日志 |
| [07-settings.md](07-settings.md) | 设置逐项说明：根页（分页卡片、插件、模型与接入、协作、此设备、服务器）、搜索、宽屏两栏、各分页最底下的「运行组件」、协作（全局上限与「不限」、各 agent 擅长、协作空间的参与者、单独上限、协作调试；设为协作空间改在侧栏文件夹菜单）、账户（「用量」与「账户」两页、头像与显示名）、Claude Code（订阅账号池、子 agent 调用策略、项目对话、调试）、dimensio、Media Studio、模型中心（入口，详见 10）、Agent 接入（密钥、管理员密钥能操作控制台、bridge 连接器、手动登记的客户端）、安卓 App、扩展 / 额度与注册 / 服务端控制台、通用（通知）、外观、主页（入口顺序与隐藏、新建应用）、页面权限（撤销插件页面的授权）、壁纸、设备（桌面客户端）、提交反馈、关于，以及桌面客户端里的设置 |
| [08-faq.md](08-faq.md) | 常见问题与现象速查：一直转圈、审核卡、地址变了、费用、数据放在哪、安全、备份、限制 |
| [09-media-studio.md](09-media-studio.md) | Media Studio（默认关着，接替了以前的 Gemini · Vertex 扩展，Gemini 对话已下线）：打开、接模型（Vertex 的 Google 云凭据，或 OpenAI / OpenRouter / fal 等地址 + Key）、放行网站、测试报错对照、图像 / 视频 / 配音 / 音乐四个创作页（顶上浮着的胶囊）、视频详情直接续改（Omni 继承交互或回传源片、模型校验与移除源视频）、图像工作台（选取、抠图、矢量、画幅、放大、按选中版本续改并保留参考图）、参数怎么调（值芯片、参数面板、恢复默认、记在本机）、失败后「继续查询」与已受理任务重新提交计费提示、各模型的设置、中转服务拒收的选项、作品栏与拖放、任务托盘、让 Claude / dimensio / 外部 agent 生成与「主动生成」、能生成哪几种与视频分辨率上限、内容安全过滤、成员怎么用、从旧版升级、费用 |
| [10-model-hub.md](10-model-hub.md) | 模型中心（设置 → 模型中心，统一配模型服务的地方；Claude 订阅令牌除外）：添加服务与识别模型（快捷卡里的 Vertex AI、ChatGPT 订阅）、按模型给 Claude / dimensio / Media Studio、多把 Key 与冷却、测试、共享给成员、成员的「我的服务」、Vertex AI 对话模型与「检测」新型号、ChatGPT 订阅（登录 ChatGPT 账号用套餐额度）、服务商余额、搜索资源（四家 agent 共用的搜索源池、接管策略、搜索源的出站代理开关）、在 Muse 上先放行网站、从旧版的「自定义 API」/ dimensio 模型服务自动迁移 |
| [11-antigravity.md](11-antigravity.md) | Antigravity 页（可选、实验性，默认不装，没在真 Muse 上验证过）：怎么加（`set-agents …,agy`，不能单独装）、Google 登录（网页终端里跑 `~/.local/bin/agy`、贴回授权码、「刷新」；设置里的「订阅账号池」）、新对话与工作文件夹、侧栏（收藏 / 隐藏 / 彻底删除、搜正文）、模型与思考深度、右下角仪表（上下文 / 额度 / 运行模式）、运行模式与完全放行、批准卡与提问卡、插话与「稍后发送」、附件、子代理 / 多代理卡片、右侧工作区（文件 / 审阅 / 终端 / 代理 / 活动，没有浏览器）、能用的 bridge 工具、设置逐项（运行组件）、给完全信任成员开（守卫放行哪些工具）、限制（Google 额度、AES、内存、网站审核卡） |
| [12-codex.md](12-codex.md) | Codex 页（OpenAI 的 agent；可选、实验性，默认不装，老部署升级也不自动加，没在真 Muse 上实测过）：怎么加 / 去掉（`set-agents …,codex` 或 `install --agents …,codex`，不能单独装；去掉后登录数据和程序留着）、运行组件下载（约 146 MB，失败只警告、bridge 启动时自己再下）与自动跟新版（每 6 小时查一次，GPT-6.3 Astra 要新版）、要批的网站（chatgpt.com、auth.openai.com、api.openai.com、releases.openai.com）、添加账号（ChatGPT 账号设备码登录——先在 ChatGPT「设置 › 安全」里打开设备码登录；或 API 密钥）、号池（共享给成员、停用、冻结、自动换号、同账号去重）、窄栏（收件箱、项目时间线、全局搜索）、侧栏无项目「对话」分组与按工作空间分批显示、无项目对话与独立工作目录、项目与线程（项目行菜单、拖动排序）、计划模式、按住说话发语音、速度档、强度拉条（Ultra、Persistent）与独立 Ultra 开关、斜杠命令（含 `/memories`）、发送时机（完成后发送 / 择机插入 / 立即中断）与排队撤回、视频附件与产物封面、运行计时 Token 统计、模型与强度、权限三档、审批卡与提问卡、生图与产物、右侧工作区（更改 / 终端 / 文件，没有浏览器）、个性化、Codex 主机记忆与桌面端导入与同步（含无项目对话保留原目录）、设置逐项、给完全信任成员开、限制（成员沙盒 bubblewrap 没实测）、常见报错 |

## 按问题找章节

| 用户问的是 | 看 |
|---|---|
| 刚装好不知道从哪开始、「带我熟悉一下」 | onboarding.md |
| 「Claude」分页 / 方块去哪了（改名 Claude Code）、设置里原来的某一项找不到了 | 08-faq.md「旧的「Claude」分页去哪了」「设置里原来的某一项找不到了」；01-access.md |
| 上传 / 附件 / 拖文件夹有多大限制（2GB、8GB、Media Studio 素材 60MB） | 08-faq.md「上传文件有多大限制」 |
| 地址、登录、令牌、密码、注册、扫码、退出、换了地址登录不上、新登录页（上次登录的账号、只输密码）、主页右上账户卡里有什么 | 01-access.md（令牌丢了、重置令牌：`../MUSE.md` 第 6 节） |
| 安卓 App、第一次打开怎么连（「连接 Bridge」、扫码、二维码位置）、当前线路、iPhone、手机上怎么用、Windows 桌面客户端 | 01-access.md；设置里的安卓 App 页：07-settings.md「安卓 App」 |
| 跟 Claude 对话、项目、新对话、换模型、停止、附件、图片、终端、文件面板、改动审阅、worktree、定时任务、分享对话 | 02-claude-code.md |
| Ctrl+K 打开的面板是什么、手机上怎么呼出（主页下拉）、`>` `@` `#` `:` `?` 前缀、在面板里批准 / 分屏 / 发一句话 / 改设置、一句话任务、Claude 侧栏「搜索」变了 | 01-access.md「命令面板」；Claude 侧栏：02-claude-code.md「历史对话」 |
| 把别家 agent 的会话拖进输入栏引用（Claude ↔ dimensio / Antigravity / Codex）、工作组块里别家的行能不能拖 | 02-claude-code.md「引用另一个对话」；03-dimensio.md「附件」；11-antigravity.md；12-codex.md |
| 输入框上的小螃蟹（桌面宠物 Clawd）是什么、怎么逗、Clawd 菜单、怎么关 | 02-claude-code.md「桌面宠物 Clawd」；开关：07-settings.md「Claude Code」 |
| 手机 / 平板上怎么拉出侧栏、左边那根小把手、侧栏顶上的入口图标、菜单用方向键 / Esc | 02-claude-code.md「页面布局」 |
| 换成 DeepSeek / Gemini / Kimi 等第三方模型后「自动」权限模式置灰、先按「接受编辑」跑 | 02-claude-code.md「权限模式和批准」 |
| Claude 侧栏项目行的「⋮」没了、项目菜单在哪（右键 / 长按）、把项目拖进输入框引用文件夹 | 02-claude-code.md「项目 = 文件夹」 |
| 定时任务在哪个文件夹跑、每次创建新 worktree、手动 / 一次 / 每周几天 / cron、继续上次会话、跑完通知、定时任务卡在「等你处理」 | 02-claude-code.md「定时任务」 |
| 工作台卡片怎么摆（左右分格、占一整行、三列、并排 / 叠放 / 互换、窗口太窄提示）、拖动排序、拖缝调宽高（双击等分）、拖出成独立窗口、Claude 的「记忆」卡（思维导图 / 逐层）、单击星标切换明暗（全站统一） | 02-claude-code.md「工作台」；明暗：01-access.md |
| 一件大事拆给几个 Claude 并行做、项目对话、协调者、讨论串（用什么模型和推理强度：按子 agent 调用策略分档或协调者自选）、项目概览 / 项目说明 / 项目记忆、暂停恢复、转成项目 | 02-claude-code.md「项目对话」；上限与默认值：07-settings.md「Claude Code」 |
| 子 agent 用哪个模型、子 agent 调用策略（原「子 agent 调度偏好」）、不想派给别家模型 | 02-claude-code.md「后台任务和「本轮挂起」」里的子 agent 几段；逐项：07-settings.md「Claude Code」 |
| 收不到通知、通知太多、每个会话一条通知、横幅、提示音、浏览器通知权限 | 02-claude-code.md「Claude 在干活的时候」里的「会话消息通知」；开关：07-settings.md「通用」 |
| 插件能做什么（拦命令、自动批准、改写消息、加工具 / 模型 / 通知渠道 / 外部登录、主页卡片和菜单项、工作区卡片、给项目 / 文件夹换外观和加菜单项、要求本人批准） | 05-customize.md「功能扩展」 |
| 社区插件市场、「官方 / 社区」、「未经人工审核」、含服务端代码的风险确认、插件被下架、把自己的插件「发布到社区」、GitHub 登录码 | 05-customize.md「社区插件市场」 |
| 官方插件市场里有哪些插件：安卓模拟器、「安卓」卡、Claude 协作工作空间（已被全 agent 协作取代）、Gemini 网页版、QQ 机器人；「本机模型」「空白模式」插件、Claude 输入框里的运行模式（Muse 上没有） | 05-customize.md「官方插件市场里现在有的几个，在 Muse 上的情况」 |
| 选中文字的颜色变了、右键菜单（复制为 Markdown、引用回复、在网上搜索）、手机长按选字的墨色和放大镜、改回系统的文字选择 | 01-access.md「选中文字、右键菜单」「手机上的操作习惯」；开关：07-settings.md「通用」 |
| 开机动画、月桥门洞、打开 App 时的动画能不能跳过；主页方块「在新标签页中打开」/ 独立窗口；安卓 App 名字变成 Bridge | 01-access.md |
| 插件应用、主页上多了个图标、「新建应用」、应用要「以你的身份和 Claude 对话」/ 读写文件的授权框、撤销授权、页面权限、文件菜单里的「用…打开」 | 05-customize.md「插件做成的应用」；设置：07-settings.md「主页」「页面权限」 |
| 主页图标的顺序、藏掉不用的入口、找回藏掉的入口、主页的「更多」 | 07-settings.md「主页」；01-access.md「打开后看到什么」 |
| Claude 和 dimensio 的终端是不是同一个、浅色主题下终端看不清、手机上终端被缩小显示 /「适配面板」、切回来终端不刷新 | 02-claude-code.md「工作台」；dimensio：03-dimensio.md「右侧工作区」 |
| 临时对话（原「快照」）、30 天清理与「清理临时对话」（只留最近 N 条 / 从不清理）、存为工作空间、回收站 | 02-claude-code.md「临时对话」 |
| 搜索对话、归档 / 取消归档 / 自动归档、收藏、重命名（跨设备同步）、收藏后子会话跟着进收藏区、把子会话折叠起来 | 02-claude-code.md「历史对话」；自动归档设置：07-settings.md「Claude Code」 |
| Claude 每一步问不问我、权限模式（找不到权限模式芯片了）、批准卡、计划卡 | 02-claude-code.md「权限模式和批准」；默认模式：07-settings.md「Claude Code」 |
| Claude 回复时能不能继续发消息（插话 / 稍后发送队列）、草稿、发送键变样了 / 发送键旁的小下拉箭头没了、手机上怎么「稍后发送」（长按发送键）、「立即打断」、按 Esc 停止、插话消失了 | 02-claude-code.md「Claude 在干活的时候」；发送键：02-claude-code.md「发消息」 |
| Claude 回复时往上翻被拽回底部、滚不上去 | 02-claude-code.md「Claude 在干活的时候」 |
| 服务 / VM 重启后对话自己接着跑、「这一轮被中断」、「正在同步状态…」 | 02-claude-code.md「Claude 在干活的时候」；开关：07-settings.md「Claude Code」 |
| 撞上 5 小时限额、限额卡、自动继续、用量环不准 | 02-claude-code.md「用量」；08-faq.md |
| Claude 另开子会话、会话之间发消息、相关会话、建议的任务、管会话（改设置、停下、改名、归档、删除、替它答卡，四家通用）、「直接开始」时被唤醒的轮也开新会话 | 02-claude-code.md「会话协作」 |
| 让 Claude 和 dimensio（或 Antigravity、Codex）在同一个文件夹里互相派活、协作空间、设为协作空间、工作组、新建目标、规划者、主页协作通览、协作调试、共用记忆、协作上限默认不限 / 全局上限、设置里的协作页找不到加文件夹的地方 | 02-claude-code.md「全 agent 协作」；设置项：07-settings.md「协作」 |
| 模型菜单里的闪电图标、Fast / Ultrafast、tok/s、运行中换推理强度 | 02-claude-code.md「模型、思考深度」；dimensio：03-dimensio.md |
| 设置里的「运行组件」、看 Claude / dimensio / Antigravity / Codex 的版本、检查更新、为什么 Claude 没有更新按钮 | 07-settings.md；Codex 自动跟新版：12-codex.md「运行组件：自动跟新版」 |
| 拉取请求（PR）、合并、自动修复、gh 没登录 | 02-claude-code.md「拉取请求」 |
| 对话里的交互图表、新对话落地页的用量统计 | 02-claude-code.md |
| 接 DeepSeek / Kimi / OpenRouter 等别家模型、Qwen4 Max、GPT-6.2、保存后列表没刷新、手动添加的新模型自动「探测能力」、「自定义 API」去哪了、一个服务给 Claude 和 dimensio 一起用、多把 Key 轮换、管理员把服务共享给成员、成员菜单里的「管理员共享」、升级后某个模型不见了 | 10-model-hub.md；Muse 要做的：先 `allow-sites <接口地址>`（`../MUSE.md` 4.5） |
| Agent 密钥、让别的 agent / Muse 经 HTTP 操作 Muse Bridge、`/agent` | 07-settings.md「Agent 接入」；Muse 自己怎么用：`../MUSE.md` 4.8 |
| 把 Muse Bridge 加成 claude.ai / Muse 的自定义连接器（MCP）、`/mcp` 地址、客户端编号（`bcl_`）、手动登记的客户端、完全访问、完全放行、吊销连接器授权 | 07-settings.md「bridge 连接器」；Muse 要注意的：`../MUSE.md` 4.8 |
| 联网搜索用哪家、搜索资源、Tavily / 博查 / Exa / Brave / Serper / SearXNG、搜索源连不上（使用 Bridge 出站代理）、小米搜索要按量 key | 10-model-hub.md「搜索资源」；Muse 要做的：`../MUSE.md` 4.5 |
| 账户页改了、头像、显示名、四家合计的用量统计、导出 CSV | 07-settings.md「账户」 |
| Antigravity、agy、Google 的 agent、怎么加 / 去掉、能不能只装它 | 11-antigravity.md；Muse 要做的：`../MUSE.md` 4.10 |
| Antigravity 没登录、「尚未登录 Antigravity 账号」、授权码、「刷新」、「未检测到 Antigravity CLI」、Antigravity 订阅账号池 / 添加 Google 账号、号池加的号对话里用不上（Issue #10，v0.17.0 有修复、Muse 上未实测）、成员的 Antigravity 没登录 | 11-antigravity.md「登录」「常见提示」 |
| 模型中心的服务给 Antigravity 用（「添加到」里点 Antigravity） | 10-model-hub.md「给 Antigravity 用」 |
| Antigravity 新对话用哪个模型（沿用上次选的，没有默认模型了）、快捷键（Ctrl ⇧ O / Ctrl B；Ctrl K 改为全站命令面板）、附件 2GB | 11-antigravity.md |
| Antigravity 报「上游代理连接失败」「上游 N 秒没有回应」 | 11-antigravity.md「常见提示」 |
| Antigravity 整轮报错、错误里有 `building toolbox`（挂了参数带正则校验的远程连接器，比如 Cloudflare 官方连接器；v0.20.0 修好） | 11-antigravity.md「Antigravity 能用的 bridge 工具」；已知问题 `agy-connector-pattern-toolbox` |
| Antigravity 每步都问我、完全放行、换模型 / 思考深度、仪表上的数字和圆点、额度用完、插话 / 稍后发送、子代理卡片、工作区里没有浏览器、给成员开 Antigravity | 11-antigravity.md |
| Antigravity 语音输入（长按仪表录音、左滑取消、麦克风权限）、工作空间置顶 / 重命名 / 移除 / 隐藏全部对话 / 拖动排序、引用对话、「后台任务在跑」、附件（PDF、音视频）模型看不到 | 11-antigravity.md |
| Codex、OpenAI 的 agent、怎么加 / 去掉、能不能只装它、升级后怎么没有 Codex、去掉后数据还在不在、运行组件下载失败、「没找到 Codex CLI」 | 12-codex.md「怎么加上、怎么去掉」；Muse 要做的：`../MUSE.md` 4.11 |
| Codex 怎么登录、设备码、验证码、ChatGPT「设置 › 安全」里的设备码登录、API 密钥、「验证码已过期」「这个账号已经在号池里了」、号池 / 共享给成员 / 自动换号、要批哪些网站（chatgpt.com、auth.openai.com、api.openai.com） | 12-codex.md「登录（添加账号）」「设置里的号池」「限制」 |
| Codex 无项目对话（独立工作目录、侧栏「对话」分组）、项目与线程、侧栏分批显示、窄栏收件箱 / 项目时间线 / 全局搜索、权限（每次询问 / 工作区内自动 / 完全访问）、审批卡、模型与强度（Light / Extra High / 独立 Ultra 开关）、计划模式、发送时机 / 排队撤回、视频封面缩略图、本轮 Token 消耗与速度、个性化、Codex 记忆（`/memories`）、桌面端导入与同步（含无项目对话保留原目录）、生图、产物、定时任务能不能调 Codex、吉祥物用不了、给成员开 Codex（完全信任 + 共享号）、成员命令执行失败（沙盒）、Codex 报错 | 12-codex.md |
| 模型中心的服务给 Codex 用（「添加到」里点 Codex、「Responses 接口」透传 / 转换） | 10-model-hub.md「给 Codex 用」 |
| 管理员能不能看我的对话、管理员可见性、访问记录 | 07-settings.md「账户」；06-users-admin.md |
| Claude 显示没配认证、用量 / 额度、订阅账号池（套餐、没有 5 小时限额的号、自动换号、分派方式与「智能分派」、工作流 / 子 agent 在哪个号上跑——号池行「在跑 N 个任务 · M 个子 agent」与「在跑」列表） | 02-claude-code.md；号池：06-users-admin.md「Claude 账号」；配令牌：`../MUSE.md` 4.4 |
| dimensio 怎么换模型、加 key、换了 key 不生效、加自定义服务（OpenAI 兼容）、设置里的「模型」「API Key」去哪了、成员怎么加自己的 key、子 agent 调用策略（dimensio 独立策略 / 跟随 Claude）、把服务共享给成员、联网搜索、记忆、权限、子 agent、和 Claude 互开子会话、dimensio 的设置在哪 | 03-dimensio.md；加 key：10-model-hub.md 与 `../MUSE.md` 4.5；key 不生效：08-faq.md |
| dimensio 的记忆（每条是一个文件、标题常驻上下文）、读不读 AGENTS.md / CLAUDE.md、`.claude/` 里的技能 / 斜杠命令 / hooks / 自定义子 agent、后台子 agent、定时唤醒、压缩后丢了上下文、「⚠️ 未验证」不见了 | 03-dimensio.md「记忆」「项目里自带的技能、命令、hooks」「子 agent、工作流、任务」 |
| 工作空间（文件）新样子：手机推页与右划返回、位置菜单（原「工作空间 / 本地」切换）、按住拖动移动、撤销、多选分享；电脑版工具栏、空格快速查看、隐藏文件 Ctrl+H | 04-files.md「手机上（触屏）」「电脑上（浏览器 + 鼠标）」 |
| 文件在哪、上传下载、大小限制、预览、视频快退快进与「当前网络较慢」提示、图片长按菜单一松手就误选、手机上拖文件进文件夹、新建 / 编辑 Markdown、压缩文件夹、隐藏文件、分享链接、密码、过期 | 04-files.md |
| 技能、连接器、插件、MCP、连接器要登录 / 授权（OAuth）、断开连接、工具权限（总是允许 / 需要批准 / 禁止）、Gmail / Zoom 要配 OAuth 应用（回调地址）、Figma 连不上 / Figma 个人访问令牌 / refresh_rejected / 「平台不允许在这里登录这个服务」、Stripe / Zapier 等被拦的连接器、给所有成员统一装（全局）、成员自己添加技能、功能扩展、插件市场（有更新只提示）跟官方插件目录的区别、插件日志 / 定时任务 / 用量 | 05-customize.md |
| 给朋友开账号、邀请码（作废、7 天）、改登录名、删除并归档、完全信任（原 Pro）、额度、成员高消耗功能、单人 / 多人、谁能用什么、服务端控制台、重启服务、看日志 | 06-users-admin.md |
| 某个设置项是干什么的、设置首页的分页卡片 / 「更多」子页 / 搜索、语言、明暗外观、壁纸（在「外观」里；月桥、弦渡、月尘、默认月尘、跟着时间变化、月尘参数、手机上转手机壁纸方向不对、安卓 App 原生绘制的月尘整屏变黑）、桌面宠物与思考动画开关、通知、设备和端口转发、调试模式 | 07-settings.md |
| 每一版更新了什么、更新日志、「新 N 版」小点 | 07-settings.md「关于」 |
| 桌面客户端里 agent 操作电脑：后台点击不占鼠标、按 Esc 叫停、按应用授权（「可操作的程序」） | 07-settings.md「设备」 |
| 号池「冻结」某个号（Claude Code、Antigravity、Codex） | 07-settings.md「订阅账号池（管理员）」；06-users-admin.md；Antigravity：11-antigravity.md；Codex：12-codex.md「设置里的号池」 |
| 一直转圈 / 等待模型回复、审核卡片、地址变了、费用、隐私、数据放在哪、备份 | 08-faq.md |
| 让 agent 打开网页、截图、操作浏览器（这台 VM 没有浏览器） | 08-faq.md |
| 生成图片 / 视频 / 配音 / 音乐、Media Studio、Gemini 分页 / Gemini 对话去哪了、Vertex、Nano Banana、Veo、Google 云凭据、服务账号、「保存并测试」报错（找不到项目、测试模型调不通）、gcloud、fal / Replicate / ElevenLabs 等媒体服务 | 09-media-studio.md；Muse 要做的：`../MUSE.md` 4.9 |
| 图片尺寸 / 分辨率 / 宽高怎么设、自定义尺寸、没有比例选项、尺寸标红发不出去、改图保持原图大小、视频时长选不了（1080P、参考图） | 09-media-studio.md「用起来」 |
| Media Studio 新界面（顶上的胶囊、作品墙、素材架、托盘、生成取景框、取消任务、失败重试与已受理任务重新提交计费提示、视频详情直接续改与移除源视频、点开图像进工作台、按选中版本续改并保留参考图、只改图里的一块（选取）、抠图、转 SVG、换画幅、放大到 4K / 8K、接着改、版本、以前的任务托盘 / 作品栏去哪了）、参数在哪调、恢复默认、参数刷新后还在不在、一次出多张、GIF 动图、种子、配音语言 / 双人对白、发送键是灰的（要先给首帧或当前模型不支持视频输入）、「这个服务不收…」、选项上有删除线 | 09-media-studio.md「用起来」 |
| Vertex 有新 Gemini 型号怎么加、「检测」按钮、型号标「新」/「调不通」 | 10-model-hub.md「Vertex AI」 |
| ChatGPT Plus / Pro 的额度给 Claude、dimensio、Codex 用、共享给成员（额度算在管理员账号上）、用 ChatGPT 账号登录而不是填 API Key、登录后停在 127.0.0.1 页面、「需要重新登录」「没授权套餐额度」、为什么没有 Codex 去向（Codex 可选、没装就没有，要 `set-agents …,codex` 加上） | 10-model-hub.md「ChatGPT 订阅」；Codex：12-codex.md |
| 查 DeepSeek / OpenRouter 等服务的余额、「刷新余额」「余额用完」 | 10-model-hub.md「改一个服务」 |
| 模型改备注名（行尾铅笔、调用配置里的「显示名」）、厂商筛选、媒体模型的「调用配置」（补取值、调用配方、预演、试跑）、中转站接口接不通、「允许 AI 配置媒体接口」、让 Claude 帮我接通媒体接口 | 10-model-hub.md「媒体模型的调用配置」；Media Studio 那头：09-media-studio.md |
| 提示缓存、缓存过期 / 缓存冷了、Claude 用 ChatGPT 订阅等非官方服务时缓存几乎不命中（v0.22.0 修好）、经 ChatGPT 订阅通道缓存命中一直是 0（Claude / dimensio / Codex，v0.23.0 修好；都见 10-model-hub.md「ChatGPT 订阅」）、用量环上的小点、自动压缩、模型的调用配置（上下文窗口、输出上限、思考档位、temperature）、服务的高级设置（超时、重试、请求头）、删掉手动添加的模型 | 10-model-hub.md；Claude：02-claude-code.md「用量」；dimensio：03-dimensio.md「上下文、压缩、用量」 |
| Claude 老是自己配图 / 太费钱、不让 Claude 生成、让 dimensio 生成图片、关掉视频生成、限制视频分辨率、内容安全过滤、生成被「内容安全过滤」拦下 | 09-media-studio.md「谁能生成、能生成什么、内容安全过滤」 |
| 装、更新、回滚、换域名、自动更新、卸载、服务挂了 | `../MUSE.md`（第 2、5、6、7 节） |
| 报 bug、提建议、自动上报、网页里的提交反馈、「询问 Claude」、让 Claude 诊断上报、反馈会不会公开 | `../MUSE.md` 第 8 节；网页里的表单和 Claude 上报：07-settings.md「提交反馈」 |
