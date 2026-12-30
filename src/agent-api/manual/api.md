# 接入与调用（给 agent 的接口）

这台 bridge 服务器（{{origin}}，版本 {{version}}）给 agent 准备了一套 HTTP 接口：拿到地址和一把 agent 密钥，就能直接查手册、给 Claude 派活、管文件与定时任务、把用户的界面带到某处——不用打开浏览器对着截图模拟点击。

## 这是什么、能做什么

bridge 是一个自托管服务：用户在手机、网页、桌面客户端上驱动服务器上的 Claude 等 AI agent，文件与会话都存在服务器（详见手册 overview 章）。这套接口把用户在界面上能做的主要事情做成了「操作」，每个操作一个地址：

- 查：我是谁、现在在跑什么（`whoami`、`overview`）、项目手册（`manual`）、会话与历史（`sessions.*`）、文件（`files.list` / `files.read` / `files.search`）、定时任务、设备、额度、Claude 的设置与能选的模型（`settings.claude`、`chat.models`）。
- 做：给 Claude 发消息并等结果、回答它的提问与审批（`chat.*`）；改 Claude 的设置（`settings.claude_set`，如关掉「自动恢复中断的对话」）；写 / 移动 / 删除文件；建 / 改 / 停 / 立即运行定时任务；生成图片、视频、语音、音乐（装了 Vertex 扩展时）；在用户登记的电脑上执行动作（`devices.run`）；把用户开着的 bridge 界面带到某页、某个会话或某个文件（`ui.open`）。
- 专用操作没覆盖到的（号池、用户与邀请、设备与端口转发、Codex / Antigravity 的项目与账号、各分页的设置……）：`api.routes` 找到对应的 `/api` 路由，`api.get` / `api.call` 以你本人的身份调。界面上能做的，这里都能做。
- 每个操作都以密钥所属的身份执行，和他本人在界面上操作的权限完全一样：成员只碰得到自己的东西，没有命令行的身份就没有命令行。
- 支持远程 MCP 的客户端（claude.ai 与 Claude App 的自定义连接器、ChatGPT、Cursor、Claude Code）不必走这套 HTTP 接口：把 `{{origin}}/mcp` 当连接器加进去、OAuth 授权一次即可，工具里同样有 bridge 的手册与全部操作，授了完全访问还能操作文件、命令和用户的电脑。见 connector 章。

入口一览（不带密钥也能看前两个）：

| 地址 | 内容 |
|---|---|
| `GET {{origin}}/agent`（同 `/llms.txt`） | 就是本章：怎么接入、怎么调、全部操作参考。加 `?format=json` 得到机器可读目录 |
| `GET {{origin}}/agent/manual` | 项目手册目录；`/agent/manual/<章>` 整章；`/agent/manual?q=关键词` 检索最相关的小节 |
| `GET {{origin}}/agent/v1` | 操作目录（JSON，含每个操作的参数 schema 与你现在能不能用），要带密钥 |
| `GET` 或 `POST {{origin}}/agent/v1/<操作名>` | 执行一个操作，要带密钥 |

## 第一步：拿到 agent 密钥

agent 密钥由用户本人在 bridge 里生成：设置 › Agent 接入 ›「生成密钥」。生成时起个名字（如「家里的 Codex」），明文以 `bak_` 开头、只显示这一次；页面上的「复制 agent 接入说明」会把地址、密钥和开场步骤一并复制，直接粘给 agent 即可。

- 一把密钥 = 用户的一次登录：能做他能做的一切；90 天后过期；可随时在同一页吊销。
- 成员改密码、主机换访问令牌，名下的密钥全部立即失效。
- 接口也能管密钥：`keys.list` 看、`keys.create` 生成（明文只在返回里出现这一次）、`keys.revoke` 吊销。
- 已有的登录凭据（主机的访问令牌、账号登录令牌）放在同一个请求头里也认，但建议每个 agent 一把独立密钥，方便单独吊销。

## 怎么调用

每个请求带请求头 `Authorization: Bearer <密钥>`（调用方设不了 Authorization 时可用 `X-Bridge-Key: <密钥>`）。只认请求头，不认 cookie，也不收放在网址里的密钥——别把密钥拼进 URL。

- `POST /agent/v1/<操作名>`，请求体是 JSON 对象，键就是操作的参数。推荐用这个。
- `GET /agent/v1/<操作名>?参数=值`：只适合简单的只读操作；数组、对象参数要写成 JSON 字符串。
- 未声明的参数会被拒（报 `bad_args` 并列出可用参数），拼错名字不会被静默忽略。

curl：

```
curl -s -X POST {{origin}}/agent/v1/whoami -H "Authorization: Bearer $BRIDGE_KEY"
curl -s -X POST {{origin}}/agent/v1/chat.send -H "Authorization: Bearer $BRIDGE_KEY" -H "Content-Type: application/json" \
  -d '{"message":"把工作空间里的 README.md 总结成三句话","wait":120}'
```

PowerShell：

```
$h = @{ Authorization = "Bearer $env:BRIDGE_KEY" }
Invoke-RestMethod -Method Post -Uri {{origin}}/agent/v1/files.list -Headers $h -ContentType 'application/json' -Body '{"path":""}'
```

Python：

```
import os, requests
r = requests.post("{{origin}}/agent/v1/sessions.search", json={"q": "周报"},
                  headers={"Authorization": "Bearer " + os.environ["BRIDGE_KEY"]}, timeout=700)
print(r.json())
```

## 回应格式与错误

所有操作回同一种外形：

- 成功：`{ "ok": true, "op": "<操作名>", "data": { … } }`
- 失败：`{ "ok": false, "error": { "code": "…", "message": "人话说明", "hint": "下一步怎么办（可选）", "data": { … }（可选） } }`

| code | HTTP | 含义 |
|---|---|---|
| `bad_args` | 400 | 参数缺了、类型不对、不认识 |
| `unauthorized` | 401 | 没带密钥、密钥失效或被吊销 |
| `forbidden` | 403 | 这个身份没这个权限（如成员要命令行、agent 没对他开） |
| `not_found` | 404 | 没有这个操作 / 会话 / 文件 / 任务 |
| `conflict` | 409 | 目标已存在、会话正被别处占着、幂等键已用于另一个请求 |
| `quota` | 429 | 成员额度用完：隔几秒重试无效，要等次数恢复 |
| `busy` | 429 | Media Studio 同时进行的任务已达上限（默认不排队，直接拒绝）：可稍后重试 |
| `queue_full` | 429 | Media Studio 的等待队列也已满（管理员开了等待队列才会出现）：可稍后重试 |
| `unavailable` | 503 | 功能没装或没开（如设备、某个扩展），或任务记录暂时读写不了 |
| `timeout` / `failed` | 504 / 500 | 超时 / 其他失败，看 message |

很多返回里带 `next` 字段：建议的下一步（例如「用 chat.wait 等结果」）。

媒体生成没有受理时，`error.data` 带 `accepted: false`（没有建任务、没有扣次数、没有请求上游）；能靠等待解决的另带 `retryAfter`（秒）与 `capacity`（当时的余量），同样的秒数也在 `Retry-After` 响应头里。慢操作可能已经先回了 200，响应头改不了，所以以正文为准。没有 `accepted` 字段的错误不表示没受理：先按幂等键或任务 id 查一次，再决定要不要重发。

## 慢操作：等对话、生成视频

标「可能较慢」的操作（`chat.send` 带 wait、`chat.wait`、`media.*`、`studio.generate`、`devices.run`）可能跑几十秒到几分钟。为了不被隧道 / 代理掐断，服务器在 4 秒内没结果时会**先回 HTTP 200**，然后每 10 秒写一个空白字符保活，最后写出 JSON（JSON 前面的空白是合法的，常见 HTTP 库照常能解析）。所以：

- **一律看响应体里的 `ok`，不要只看 HTTP 状态码**——这种情况下出错也是 200 + `ok:false`。
- 客户端超时设长一点（≥ 你传的 wait 秒数 + 30 秒）；做不到就用小的 wait，循环调 `chat.wait`。
- 调用方断开连接不会停掉正在跑的对话或生成；之后用 `chat.wait`、`overview` 接着看。

## 给 Claude 派活并拿到结果

最常见的流程：

1. `chat.send { message, project?, wait? }` → 拿到 `sessionId`。不传 sessionId 开新会话（可用 `projects.list` 先选项目）；传了就在那个会话里接着说。会话正在跑时，`whenBusy` 默认 `queue`（排队，这一轮结束后自动发），也可 `steer`（插进正在跑的这一轮）或 `replace`（停掉重发）。开新会话时带 `background: true` 开成后台会话（不进用户的会话列表、做完不通知，Claude 与 Antigravity 支持）；返回里的 `background` 是实际结果：用户关闭了后台会话、或这次是续聊时为 `false`，并有一句 `note`，消息照常发出，不用重试。
2. `chat.wait { sessionId, timeout }` → `status` 是下面之一：
   - `done`：`reply` 是 Claude 的最终回答，`files` 是它交付的文件；
   - `needs_input`：它在等人——`pending` 里是提问或工具审批，用 `chat.answer` 回，再接着 `chat.wait`；
   - `running`：还没完，`partial` 是目前说到的内容，继续 `chat.wait`；
   - `error` / `stopped`：出错 / 被停；`idle`：这个会话现在没在跑（返回最后一条回答）；
   - `interrupted`：上一轮被 bridge 服务器中途退出（崩溃、重启）打断了。`autoResume: true` 表示服务器马上会自动让 Claude 接着做（`chat.wait` 会在 timeout 内等它开跑），否则要接着做就在这个会话里 `chat.send` 一句「继续」。`overview` 的 `claude.interrupted` 列出所有这样的会话。
3. 要看完整过程：`sessions.read { sessionId }`。

注意：这一轮会实时出现在用户的界面上（会话列表、直播），和他自己发的一样；Claude 在 bridge 里有完整工具（读写文件、按身份的命令行、浏览器、媒体、用户的电脑……），派活时把产出放在哪里写清楚。

## 权限、安全与礼貌

- 操作分三类：只读、会改东西（目录里标「改动」）、⚠ 删除 / 花钱 / 不可撤回（标 ⚠）。⚠ 类在执行前先征得用户同意——这和用户自己点按钮是一回事。
- 替用户批准 Claude 的工具审批（`chat.answer` 的 decision）等于放行真操作，想清楚再批；拿不准就把问题转述给用户。
- `ui.open` / `ui.notify` 会直接改变用户眼前的界面，只在用户要你「带我去 / 打开给我看 / 提醒我」时用。结果以 `confirmed` / `opened` 为准：`confirmed: false` 表示界面没回执（在后台、锁屏、已关，或旧版 App），不能当成已经打开。
- `devices.run` 操作的是用户本人的真实电脑：只做被要求的事；设备在「仅查看」档时，操作类动作会在电脑上弹窗让用户确认。
- 接口不跨身份：看不到、动不了别人的会话、文件、设备。主机管理员的身份能经 `api.call` 调服务器管理的接口（`/api/admin/*`：账号、邀请码、额度、号池、公网访问、重启等）；只认「本机直连」的那几个动作（停服务、停隧道、开机自启）照旧只能在服务器那台电脑上点。
- 密钥只放在环境变量或密钥管理里，别写进代码仓库、日志或聊天记录。

## 在 bridge 里运行的 Claude 怎么用

bridge 自己的 Claude 会话里已经挂好两件工具，身份就是这一轮的身份，不需要密钥：

- `mcp__bridge__manual { topic?, q? }`：查本手册（目录 / 整章 / 检索）。
- `mcp__bridge__call { op, args }`：调一个操作，参数与返回和 HTTP 完全一样。查手册与只读操作免审批，会改东西的在手动审批模式下照常弹卡。
- 操作电脑与生成媒体用会话里专用的 `mcp__device__*`、`mcp__media__*` 工具（`devices.run` 与 `media.*` 的生成不从这里调）；另开并行会话优先用 `mcp__sessions__start_session`。
- 专用操作没覆盖到的 bridge 功能用 `api.routes` + `api.get` / `api.call`（见下面「通用接口」），界面上能做的都能做。

用户问「这个 app 怎么用 / 在哪 / 能不能……」、或要你替他操作 bridge 本身（定时任务、历史会话、带他去某页……）时用它们——这就是以前「全局助手」做的事。

## 从一个会话给别的会话发消息（chat.send）

会话之间往来，优先用会话工具（Claude 是 `mcp__sessions__start_session` / `send_message` / `read_session`，管会话是 `configure_session` / `stop_session` / `manage_session`，别家 agent 有同名的一套，见总览章节「会话管理」）：开出来的会话挂在发起方下面、侧栏缩进，卡片和汇报都齐全。`chat.send` 也能用，从 bridge 里的某个会话调（`mcp__bridge__call`，或 Antigravity / Codex / dimensio 经各自的工具调）、发给的不是自己时，语义和会话工具对齐：

- 这次往来记成一次「调用」，返回多一个 `callId`；`collab.calls { sessionId }` 列出一个会话发出 / 收到的调用和状态，`collab.calls { id }` 看一条的全文。
- 对方收到的消息带来源信封：看得出是哪个会话发的，而且明说这不是用户本人的话。
- **对方这一轮收尾时，你会收到一条回执**（「你发出的消息，对方这一轮处理完了」+ 它最后回复的开头），你空闲时它唤醒你、你在跑时插进来——不用轮询 `chat.wait`。
- `wait > 0` 且在时限内等到了对方这一轮的最终结果：结果直接在返回里，这条调用记成 `collected`，不再发回执；没等到（到点、对方在等人回答、你这一轮被停）就照常回执。对方本体说完了、后台（子代理 / 后台任务）还在跑时，返回的是阶段结果并带 `backgroundStillRunning: true`（没传 `background` 参数时另有同义的旧字段 `background: true`；传了的话 `background` 只说这个会话是不是后台会话），调用不记成 `collected`，后台跑完的那一轮收尾时会再来一条回执。
- 带 `sessionId`（给已有会话发）：`whenBusy` 的 `steer` 插进对方正在跑的这一轮；`queue`（默认）等它这一轮收尾再送进去；`replace` 先停掉它这一轮再发。这时不收 `model` / `effort` / `ultracode` / `permissionMode` / `worktree`（对方用它自己的设置；要改对方的设置用 `chat.configure`，会话里用会话工具 `configure_session`），`attachments` 以路径列在消息末尾。对方连续被自动唤醒到上限时消息先扣着（`held: true`），等用户在那个会话里发话再一起送；`queue` 发给正在跑的对方时先回 `status: queued`，等它这一轮收尾、真送的时候才可能被扣住，那时不会另外告诉你。`replace` 停不下对方（10 秒内还在跑）时报 `conflict`、不发。
- 消息（连附件那几行）最多 20000 字，超了直接报错、不截断：长内容先 `files.write` 写进文件，消息里给路径。外部调用（没有会话）仍是 100000。
- 这和用户自己发的不一样：对方收到的是带来源的转来消息、不算用户本人说的，那一轮计入对方「无人发话时连续自动续」的上限，发起方会收到回执。
- 发给别家的会话时先确认那一家真有这个会话（`agent` 填错会报 `not_found`）；那一家一时答不上来就报 `unavailable`、不发。
- 协作空间的开关、「派发前确认」和上限会话里也能改（`collab.space_set` / `collab.limits_set`）；开着「派发前确认」的协作空间里的卡，会话里也能用 `chat.answer` 答。
- 不带 `sessionId`（开新会话）：参数照常，开出来的会话不挂在你下面（侧栏不缩进），回执照发。
- Antigravity 单次工具调用最多 180 秒：从它的会话里调时 `wait` 按 170 秒封顶；要更久就别等，靠回执。
- 外部 agent 经 HTTP 调（没有会话）一切照旧，没有回执也不记调用。同机的 dimensio 实例替它的某个会话发请求时带请求头 `X-Bridge-Session: <会话 id>`；这个头只对实例凭据认，agent 密钥带了也不认。

## 工作组的接口（协作空间）

工作组是什么、谁能做什么见 overview 章「工作组」。给 agent 用的操作：

| 操作 | 读 / 写 | 会话里能不能调 | 参数 | 返回 |
|---|---|---|---|---|
| `collab.groups` | 读 | 能 | `path?`（会话里调缺省 = 你所在的协作空间；外部调用缺省 = 全部）、`archived?`、`full?` | `{ groups }`（会话里调时只有你自己所在的组给全文——`members` 只给前 20 个，多了带 `membersMore`；别的组只给一行摘要，带 `brief: true`；`full: true` 全给全文） |
| `collab.board` | 读 | 能 | `group?`（会话里调缺省 = 你所在的组）、`history?` | `{ group, board }`（会话里调时 `board` 不带 `roster`，`history` 只给条数 `historyCount`，`history: true` 才给全文） |
| `collab.board_set` | 写 | 能，按角色：规划者写 `goal` / `plan` / `phase` / `decide` / `resolveSuggestion`，组员只能 `suggest`，组外的会话（给了别的组的 `group`）和外部调用一样全能写 | `group?`、`goal?`、`plan?`、`phase?`（当前阶段，≤ 80 字，空串清掉）、`decide?`、`suggest?`、`resolveSuggestion?`、`ifRev?` | `{ ok, group, created, board }`（会话里调时同 `collab.board` 的精简；这次写了 `plan` 的不回显计划全文，给 `planChars`） |
| `collab.agents` | 读 | 能 | — | `{ agents: [{ id, label, hint, hintBy, models?, efforts?, auto }] }`：`models` = `[{ id, label, efforts?, default? }]`（拿不到省略，如 dimensio）；`efforts` = `[{ id, label }]`（label 是厂商原名）；`auto` = `{ mode: ladder \| native \| default, note, tiers? }`，model 写 `auto:<档>` 时怎么落 |
| `collab.group_new` | 写 | 能（规划者照样以用户身份开出，不挂在你下面） | `path`、`goal`、`agent?`（claude / agy / codex）、`model?`、`effort?`、`strict?` | `{ ok, group, planner: { agent, sessionId, status } }` |
| `collab.group_set` | 写 | 能 | `group`、`goal?`、`strict?`、`archived?` | `{ ok, group }` |
| `collab.group_pause` | 写 | 规划者、组外会话能；组员不能 | `group?` | `{ ok, group, planner, members: [{ name, was, stopped, tasks, held }] }`：停下全组在跑的，之后发给组员的先存着 |
| `collab.group_resume` | 写 | 同上 | `group?`、`text?`、`notes?` | `{ ok, group, members, idle, planner }`：把停下前在干活的逐个叫起来 |
| `collab.group_add` | 写 | 同上 | `group?`、`session`、`name?` | `{ ok, group, member }`：同一协作空间里已有的会话加入本组 |
| `collab.group_remove` | 写 | 同上；自己也能退 | `group?`、`session` | `{ ok, group }`：只退加入进来的 |
| `collab.handover` | 写 | 能 | `group`、`to`（`<agent>:<会话 id>`） | `{ ok, group, moved, notified }` |
| `collab.agents_set` | 写 | 能 | `hints: { <agent>: 一句话 \| null }` | `{ ok, changed, agents }` |

- 一个组的形状：`id`（`grp_xxxxxxxx`）、`kind`（`goal` / `project`）、`ws`、`cwd`、`space`、`goal`、`goalBy`、`strict`（此刻开没开严格模式）、`strictEnforced`（开了严格模式时这一家规划者能不能真被拦住，和此刻开没开无关；本期只有 Claude 规划者为 `true`）、`archived`（`true` / `auto` / `false`）、`active`（规划者或任一组员在跑、或回报已到正要处理）、`planner`（`ref`、`agent`、`sessionId`、`title`、`live`、`waiting`、`idleMs`、`stale`，空缺时 `vacant: true`）、`members`（每人 `ref`、`agent`、`sessionId`、`title`、`name`、`parent`、`depth`、`via`、`callId`（最近一次发给它的调用）、`call`、`live`、`reported`，早于调用台账开的老会话另带 `noCall: true`）、`counts`（`sent`、`reported`、`all`、`working`、`failed`；`sent` / `reported` 只数规划者直属、有调用记录的）、`board`（摘要：`rev`、`updatedAt`、`hasPlan`、`phase`、`decisions`、`suggestions`）。
- `depth` 是层数：规划者是第 1 层，它直接派出的组员是 2，组员再派的是 3；协作空间的「派活最多 N 层」（默认 3）按这个数算——默认下组员还能再派一层。
- 看板全文：`goal`、`goalBy`、`plan`、`phase`（当前阶段）、`decisions`、`suggestions`、`rev`、`updatedAt`、`updatedBy`、`history`、`roster`（分工表），项目对话的组另有 `instructions`。
- 组播：规划者用会话工具发消息时 `to` 写 `grp_xxxxxxxx:members`（或只写 `members` = 自己规划的组），同一条消息逐个发给这个组的全部直属组员（每人记一条调用，各自的汇报照常回来）；只有那个组此刻的规划者能发。dimensio 的 SendMessage 不认这种写法。
- `collab.board_set` 带 `ifRev`（读到的 `board.rev`）时，看板在这之间被改过就回 `conflict`。
- `collab.group_new` 选 Claude 而这个文件夹还没有 Claude 项目时会自动登记一个；选 dimensio 回 `unavailable`（bridge 还开不了它的新会话）。
- 总览 `collab.overview` 多两项：`agents[].hint`、`groups`（此刻有动静、没归档的组）。界面用的 `/api/collab/groups`、`/api/collab/board`、`/api/collab/group`、`/api/collab/group/set`、`/api/collab/group/handover`、`/api/collab/agents` 与上面的操作同一份实现；变化经总线 `collab.groups` 推给各设备。

## 共用记忆的接口（协作空间）

共用记忆是什么见 overview 章「共用记忆」。给 agent 用的操作都只读、会话里能调；`ws` 是任一家会话的工作目录（绝对路径），会话里调不给就是你自己的工作目录。

| 操作 | 参数 | 返回 |
|---|---|---|
| `collab.memory` | `ws?` | `{ on, dir, source, exists, space, rules, latest: { file, op, by, at, sure } \| null, audit: { at, errors, warnings } \| null, rev }`；不在协作空间 / 还没定下 / 有冲突：`{ on: false, reason, note }` |
| `collab.memory_log` | `ws?`、`file?`、`limit?`（1–500，默认 50）、`before?` | `{ on, dir, entries, more }`，新的在前；每条 `{ seq, at, file, op, from?, by, session?, sure, via, candidates?, claimed? }`，`by: null` = 分不清 |
| `collab.memory_audit` | `ws?` | 现跑一次体检：`{ on, at, dir, files, errors, warnings, items: [{ level, code, file?, msg }] }` |

- 记忆目录用 `collab.space_set` 的 `memoryDir` 改（绝对路径 = 钉住；空串 = 清空、重新自动判定；不给 = 不改），会话里也能改；返回的 `space` 带定完之后的 `memoryDir` / `memorySource`。
- 总览 `collab.overview` 里开了协作的工作空间，`collab` 多一个 `memory`：`{ dir, source, latest, errors }`，记忆目录没定下时为 `null`。
- 界面用的 `/api/collab/memory?ws=`、`/api/collab/memory/log`、`/api/collab/memory/audit` 与上面的操作同一份实现；变化经总线 `collab.memory` 推给各设备。

## 通用接口：调任意一条 /api 路由（api.*）

界面上的每个功能最后都落到一个 `/api` 路由上（几百条）。专用操作覆盖的是常用的那部分；其余的用这三个操作，界面上能做的都能做：

- `api.routes { q?, prefix?, limit? }`：列出路由。每条 `{ methods, path, group, src }`：`group` 是它归属的功能区（如「服务器管理 · 用户」「Codex · 账号池」），`src` 是登记它的代码位置「文件:行号」（相对 bridge 服务器目录）。参数怎么写：读 `src` 指的那几行处理函数（有读文件权限时直接读），或先空调一次看它回的错误。`q` 空格分隔多个词、全中才算，如 `{ "q": "codex pool" }`。
- `api.get { path, query?, timeoutMs?, maxChars?, events? }`：以你本人的身份发 GET，原样回 `status` 与正文（`json` / `text`；二进制只回大小）。
- `api.call { method?, path, query?, body?, … }`：同上，默认 POST、`body` 按 JSON 发。和你在界面上点那个按钮是同一个请求：鉴权、额度、路径守卫照常生效，界面上做不了的这里也做不了。

几点：

- 不因状态码报错：看返回的 `status` / `ok` / `error`。流式（SSE）路由收到 `events` 条或到 `timeoutMs` 就返回，不打断路由本身。
- 主机管理员身份能调服务器管理的 `/api/admin/*`；成员身份调不到（和界面一样）。
- 有专用操作的优先用专用操作（回的东西更整齐、带说明）；`api.*` 补的是剩下的。用户自己设的闸门（协作空间的「派发前确认」、Media Studio 对各家 agent 的放行等）照样生效，想绕过就先改那个设置本身，并跟用户说清楚。
- 改设置、删东西、花钱、对外发消息之前先跟用户说清楚，和用户自己点按钮一样。
- 外部 agent 也可以不经操作、直接拿同一把密钥调 `/api/*`（请求头带 `Authorization: Bearer <密钥>`），效果相同。

## 全部操作

{{you}}

{{ops}}
