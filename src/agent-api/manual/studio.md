# Media Studio（图像 / 视频 / 配音 / 音乐）

Media Studio 是 bridge 的媒体创作工作室：四个创作页（图像、视频、配音、音乐）加一条常驻的工作空间侧栏，用来把媒体工具串成工作流（先出图 → 拿图当视频首帧 → 视频出来再配音、配乐）。每个创作页都能接自己的模型服务与 Key。2026-11-04 起它接替了原来 Gemini 分页里的媒体部分；Gemini 对话已下线。

## Media Studio 是什么

- 它是功能扩展「Media Studio」（agent id `studio`，工具型页面，不能拿来聊天）。服务器装着、管理员开着、对这个人授权了，主页才有入口。新成员在 Linux 服务器上默认有它，Windows 上要管理员勾选；以前有 Gemini 权限的成员自动换成 Media Studio。
- 一个「服务」= 一家媒体接口（方言）+ 连接参数 + 一组模型。方言决定怎么调：`vertex`（Google Vertex AI）、`gemini`（Gemini API Key）、`openai`（含所有 OpenAI 兼容地址）、`openrouter`、`fal`、`replicate`、`elevenlabs`、`minimax`、`ark`（火山方舟）、`local`（本机 Qwen 图像模型，只有管理员；装了「本机模型」插件时由插件按需加载、排队和换显卡，启停与启动参数在插件面板里改）。
- 生成在服务器跑：切页面、锁屏、断网都不丢，回来按任务列表对账。花钱且慢：视频、音乐一次约 1–3 分钟。
- 作品按账号隔离，存在各人自己的媒体库里；默认还会自动复制一份进工作空间（见「作品与工作空间」）。
- 成员的图像 / 配音 / 音乐与视频生成受管理员的额度管（设置 › 服务器 › 成员 › 注册与默认额度：开关与每日次数）——用管理员共享的服务才计额度；成员自己的 Key 不计。

Google 系内置模型与参数的可选值（服务器按能力表现填；各人另接的服务以 `GET /api/studio/catalog` 为准）：

{{studio.params}}

## 界面：外壳、四个创作页与侧栏

- 顶部：Studio 标题、四个创作页的分段切换（图像 / 视频 / 配音 / 音乐）、任务指示（有进行中的任务时是「转圈 + 数字」，点开是任务托盘）、设置入口（⚙ 打开 设置 › Media Studio）。
- 桌面宽屏：左边常驻工作空间侧栏（可折叠、宽度记忆），中间画布 + 底部输入岛，右边参数栏。平板：侧栏推入式。手机：分段切换贴顶，侧栏是从左缘拉出的抽屉，参数走输入岛上方的 chips 与弹出面板。
- 侧栏两个标签：「作品」= 跨四个种类的作品流（进行中的任务置顶，可按种类筛选，派生关系用细线串起）；「文件」= 工作空间文件，默认打开保存目录。
- 串联：作品卡和文件都能拖进任何创作页的输入岛当素材（落点提示首帧 / 尾帧 / 参考图 / 改图，按模型能收什么置灰）；作品卡菜单里有「继续」（图像 → 视频首帧 / 尾帧 / 参考图、继续改图；文本文件 → 配音），点了自动切页、带上素材、记下血缘。
- 切创作页时各页的草稿和参数分别保留。
- 参数一律按模型卡渲染：常用的（比例、尺寸、时长、音色）在输入岛上方，其余在「高级」里。参数的来源按顺序找：内置模型卡（已知模型，参数矩阵逐个真打过）→ 服务自报的参数描述（OpenRouter 目录、Replicate / fal 的 schema，「参数：接口自报」）→ 沿用同族最近的内置模型（「参数：沿用 …」，Google 系再按 OpenRouter 公共目录修正时长 / 分辨率 / 比例的取值范围）→ 通用参数（「参数：通用」）。最后总有一个「原始参数」JSON 框，原样合并进请求。
- 尺寸按模型能力分几种：只有比例、尺寸档（1K / 2K…）、比例 + 尺寸档、固定像素预设、可自定义宽 × 高（GPT Image 2 / 2.5 / 2.6、Seedream 5、FLUX 等）。能自定义宽高的模型没有「比例」，尺寸菜单里选「自定义」填宽和高；不合规（倍数、边长、宽高比、总像素）当场标红、发不出去。给了「待编辑图像」素材（或在图像续改链里接着改）时尺寸默认「原图」：按原图像素出图，超出模型限制就挪到最接近的合规尺寸。素材也会收窄别的选项：海螺 1080P 只能 6 秒、Veo 带参考图只能 8 秒。

接口：`ui.open`（page `studio`，module `image` / `video` / `voice` / `music`）

## 四个创作页

- 图像：文生图与改图。Google 系（Nano Banana）支持多轮续改：续改链带着前几轮的图与思考签名接着改；别的方言没有多轮上下文，续改 = 拿上一张出图当参考图。素材角色：改图（edit）、参考图（ref）。
- 视频：文字、首帧、首尾帧或参考图生成短视频。任务类型按给的素材定：只有文字 = 文生；首帧 = 图生；首帧 + 尾帧 = 首尾插值；参考图 = 参考图生成，沿用图中的主体或风格（参考图与首尾帧互斥，哪些模型收什么以模型卡为准）。部分模型收负面提示词。
- 配音：文字转语音。选音色（Google 30 个内置音色；ElevenLabs 拉取账号里的音色；其余按各家内置表），风格是一句自然语言前缀；Google TTS 支持两人对白（正文按「名字：台词」分行）。
- 音乐：按风格描述生成一段配乐；部分模型能唱歌词、部分收负面提示词。

选型思路：要最高画质选质量档；画真实存在的新事物（人物、品牌、地标）选支持联网 / 图片搜索的模型并打开搜索；图标与小装饰选最省的；视频先用低价预览档（如 Omni 360p）试构图再出高档。

## 任务：进度、取消与对账

- 每次生成是一个任务：运行 → 完成 / 出错 / 已取消；管理员开了等待队列时，运行之前可能先排队。任务托盘列出进行中的任务和最近 50 条。
- 并发已满时，新任务默认直接拒绝：回 `busy`，没有受理、没有扣次数，并给出多少秒后可重试。管理员把「等待队列上限」调到大于 0 后才排队（见下文「并发与排队」）：任务有 id，可以查、可以取消，有空位时按提交顺序自动开始。以下几句说的都是开了等待队列的情形。取消排队中的任务会退还已扣的次数；取消没能记下来时回 503，任务照旧排着，过几秒再取消。排队任务落在盘上，服务重启后继续等待；从没开始过的任务不会标中断。例外：数据目录被移动、复制到别处，或删掉后用备份还原，里面排队的任务标「数据目录已移动或复制，为避免重复计费，排队任务未开始」，需要时重新提交（无法确认原来那份数据上是否已经提交过，次数不退）。有两种还原认不出来，备份里排着的任务会再提交、再计费一次：目录原样留着、只把文件换回旧的（镜像式同步），以及位置不变的整机或磁盘镜像还原；用这两种办法备份之前，先确认没有排队的任务。引用工作空间文件（`path`）的素材在受理时复制一份（「改这首」的歌连同旁边的同名 `.sig` 编辑签名），之后改动或覆盖原文件不影响已排队的任务。
- 已结束的任务保留最近 300 条，其中继续查询所需的现场只留最近 50 份。
- 取消尽力而为：还没发给上游的直接停；Veo、Omni 这类发出去就收不回的，标「已放弃（仍可能计费）」，结果到了也不要。
- 先提交、再按任务号查结果的任务，提交成功后记下上游任务号（任务详情与 `studio.job` 的 `upstreamId`）和查询要用的现场（不含 Key）。这类任务有：Google 的 Veo 与 Omni 视频，OpenAI、OpenRouter、MiniMax、火山方舟的视频，fal 与 Replicate 的全部任务，以及有 poll 的调用配方。服务重启时没跑完、且有现场的任务，启动后自动接着轮询（主机和所有成员账号都在启动时接上）；已经开始、又没有现场的标「服务重启，任务中断」，只能重试。除了上游明确报失败、或查无此任务，查询、下载、保存作品哪一步出错都标出错但 `resumable: true`（超时、网络、余额不足、Key 或凭据失效、磁盘写不进等），不会自动再查：创作页墙上出它的失败卡（页面关着时超时的也出），在「重试」旁出「继续查询」，或调用 `studio.job_resume`。继续查询只按记下的任务号轮询、取结果，不重新提交、不再计费，也不受并发上限与等待队列限制；还没出结果就再等一整轮；报错写着「上游已完成，但没有取到可用的结果」的，看前半句的原因：断网、超时、服务方 5xx 这类一时出错的，隔一会儿再查一次；其余的（结果地址已过期、返回里没有结果等）再查通常还是一样，不要循环调用。用调用配方的先把配方里读状态、取结果的地方改对并保存，再查一次：提交之后又保存过配方的按新的取结果，返回里找不到新配方要的内容时才照提交时那份；新配方连查询进度的请求也变了（换成另一套接口）时相反，先照提交时那份查询和取结果；试跑的草稿没有保存时，一直照试跑用的那份；上游明确报失败、或查无此任务时照常报错，不能再查，已扣的次数按普通失败处理（不退）。Key 用服务现在的配置；服务改成了别的接口协议时回 409，改回原协议后可以再查；接口地址改过、新地址查无此任务的，任务仍可继续查询，改回原地址后再查。各家只在限期内保留结果，中断后宜尽早查询。自动接着查失败（账号停用等）的任务同样停在 `resumable: true`，等手动继续查询。
- 「重试」是重新提交：上游已受理过的任务（有上游任务号）点重试要先确认一次，会再生成一次并再次计费。
- 同一份数据上另有服务进程在运行时（例如正式服务之外又开了调试实例），未结束的任务仍由原来的进程处理：别的进程能看到，不能取消，也不会重复提交；原来的进程退出后才接手。
- 其余已经开始但没跑完的任务（一次请求直接返回结果的图像、语音、音乐接口，以及没记下上游任务号的）服务重启后标「服务重启，任务中断」，只能重试。

### 幂等键、翻页与没受理的错误

- 幂等键：`POST /api/studio/jobs` 的正文或 `studio.generate` 带 `idempotencyKey`（8–128 位字母、数字和 `. _ : -`，写错回 400）。同一个键、同样的内容再提交，拿回原任务并带 `replayed: true`，不重新提交、不重复计费；原任务可能已经失败或取消，要重新生成就换一个键。同一个键换了内容回 409 `idempotency_conflict`（agent 接口的错误码是 `conflict`，`data.reason` 给原码）。键随任务记录一起过期。
- 提交后没收到应答时，用原来的键重发，或按键查 `GET /api/studio/jobs?idempotencyKey=<键>`（`studio.job { idempotencyKey }`）；`job` 为 null 表示没有这样的任务。
- 翻页：`GET /api/studio/jobs` 不带参数时返回全部未结束的任务与最近结束的 50 条；带 `limit`（1–100，默认 30）、`cursor`、`kind`、`state` 任一项时返回 `{ items, cursor }`，`cursor` 为 null 表示没有下一页。
- 余量：`GET /api/studio/capacity`（`studio.capacity`）返回本账号总数、等待队列与每个种类的上限、在跑、排队和剩余。只供参考，提交时可能已经变化。
- 没受理的请求带 `code` 与 `accepted: false`：没有建任务、没有扣次数、没有请求上游。

| code | HTTP | 含义 | 处理 |
|---|---|---|---|
| `busy` | 429 | 并发已满，且这次不排队（等待队列上限为 0，这是默认；旧接口与试跑从不排队） | 按 `retryAfter` 秒后重试 |
| `queue_full` | 429 | 等待队列也已满（开了等待队列才会出现） | 按 `retryAfter` 秒后重试 |
| `quota` | 429 | 今天的次数已用完 | 等待数秒无效，没有 `retryAfter` |
| `unavailable` | 503 | 任务记录暂时读写不了 | 按 `retryAfter` 秒后重试；没有 `retryAfter` 表示记录文件已损坏，要由服务器管理员处理（服务日志写明文件位置与办法） |
| `idempotency_conflict` | 409 | 幂等键已用于另一个请求 | 换一个键 |

`retryAfter` 同时在 `Retry-After` 响应头里。查询时遇到 503 而没有 `accepted` 字段，只说明这次没读出来，不表示任务没有受理，别换键重新提交。任务开始后上游自己返回的 429 记在任务的 `error` 里，与这里无关。

接口：`GET /api/studio/jobs?active=1`、`POST /api/studio/jobs`、`GET /api/studio/capacity`、`POST /api/studio/jobs/<id>/cancel`、`POST /api/studio/jobs/<id>/resume`（继续查询，任务不是 resumable 时回 409）；agent 侧用 `studio.generate` / `studio.jobs` / `studio.job` / `studio.capacity` / `studio.job_cancel` / `studio.job_resume`（简化版 `media.image` / `media.video` / `media.speech` / `media.music`）

## 作品与工作空间

- 作品流里能看到全部作品，包括以前在 Gemini 页生成的、Claude 用媒体工具生成的（旧作品也能看、能删）。
- 自动存进工作空间：设置「自动保存到工作空间」默认开，「保存位置」默认 `Media Studio`（相对各人自己的工作空间根）。落点 `<保存位置>/<图像|视频|配音|音乐>/<YYYYMMDD-HHmmss>-<描述摘要>.<扩展名>`。只对在 Studio 里发起的生成生效；Claude 和 agent 接口生成的不自动存（它们自己决定放哪）。
- 作品菜单可「另存到…」指定文件夹；删除作品只删媒体库里那份，可选连同自动存的副本一起删。
- 作品的规范地址是 `/api/vertex/media?id=<作品 id>`（聊天内嵌、离线 apk 都认它），缩略图加 `&v=thumb`。

接口：`studio.assets` / `studio.asset` / `studio.asset_save` / `studio.asset_delete`；HTTP `GET /api/studio/assets?kind=&q=&thread=&cursor=`、`POST /api/studio/assets/<id>/save`、`POST /api/studio/assets/<id>/delete`

## 服务与 Key（管理员：设置 › 模型中心；成员：设置 › Media Studio ›「媒体服务」）

服务管理器对标 Claude 的「自定义 API」：预设、连接参数、模型列表（拉取或手填）、每个模型的默认参数、测试连接、调用日志、成员自带 Key、管理员共享给成员。

- 预设：Google Vertex AI、Gemini API、OpenRouter、OpenAI、OpenAI 兼容（自定义地址）、fal、Replicate、ElevenLabs、MiniMax、火山方舟、本机图像模型、自定义。
- 连接：接口地址（Vertex 与本机模型不用填）、API Key（加密存在服务器上，界面只显示末 4 位）、鉴权方式、请求头、超时、失败重试、服务级「额外请求体」。Vertex 服务另有项目 ID、对话区域（默认 global，Nano Banana 用）、媒体区域（默认 us-central1，Veo / TTS / Lyria 用），凭据二选一：沿用主机的 Google 凭据（ADC），或这个服务自己的服务账号 JSON。
- 模型：「从服务拉取」或手动添加（选种类：图像 / 视频 / 配音 / 音乐）；常见模型带模型卡（参数齐全），未知模型用通用卡 + 额外参数。
- 测试连接不花钱：只调列表 / 账户 / 余额这类只读接口（Vertex 用 countTokens）。「最近请求」看这个服务最近 50 次调用。
- 自动发现新模型（默认开，每个服务一个「自动发现」开关；Vertex、Gemini API、OpenRouter、Replicate、fal、OpenAI、ElevenLabs 有，MiniMax、火山方舟、本机模型没有列表接口不发现）：服务启动 2 分钟后检查一次、之后每 12 小时一次，有人拉模型目录时上次检查超过 6 小时也会在后台补一次；设置里「立即检查」马上查。只读列表接口，不花钱（Vertex 的新模型用不生成的探针确认能调用才加）。
  - 直连服务（Vertex、Gemini API、OpenAI、ElevenLabs）发现的新模型直接出现在模型选择器里。聚合服务（OpenRouter、Replicate、fal）第一次检查时把已有的上百个模型记成「备选」：不进主列表，选择器里搜得到、选了就能用；之后新出现的才进主列表。新发现的模型 7 天内、你还没用过时名字旁有一个小红点。
  - 上游不再列出的模型从选择器里隐藏（条目不删，再出现就恢复）。手动添加的、预设自带的模型永远不动；在设置里关掉的保持关，删掉的不会再被加回来。检查失败只记在服务卡上（时间与原因），不影响已有模型。
  - 成员自己的服务也会检查，但只在本人打开 Studio 时触发。
- 成员：最多 10 个服务、只许公网地址、没有本机模型、接 Vertex 只能用自己的服务账号、不能共享。他有自己的模型中心时，「地址 + Key」的服务可以交给它统一管，见 `accounts` 章「成员自己的 API Key」。管理员可把自己的服务标「与成员共享」：成员看得到名字和模型，看不到地址和 Key，用它生成计成员额度。
- 一键导入 Vertex：把主机现有的 Google 云凭据、Gemini API Key、OpenRouter Key、本机图像模型一次性变成服务（标共享，成员照旧能用），可以重复点（就地更新）。升级后主机一个服务都没有、但 Vertex 配好了时，首次启动会自动导入一次。
- 「Google 云凭据」卡（主机的服务账号 / ADC、项目、区域、Gemini Key、测试连接）现在是 设置 › 模型中心 里 Vertex AI 的一部分；保存后已导入的服务跟着刷新。凭据只存在服务器数据目录，接口只回服务账号邮箱等摘要。

接口：`GET /api/studio/providers`、`POST /api/studio/providers/{create,update,delete,test,models,import-vertex,sync}`、`GET /api/studio/providers/log?id=`、`GET /api/studio/models/resolve?key=`（备选模型的完整参数）；agent 侧用 `studio.providers`、`studio.provider_create` / `provider_update` / `provider_delete` / `provider_test` / `provider_models` / `provider_sync` / `provider_log`、`studio.import_vertex`

## Media Studio 设置（设置 › Media Studio）

主机级（管理员）与个人级（每人自己）两层，读取时个人值压过主机值。改动即时生效。

- 「创作默认」（个人可覆盖）：图像、视频、配音、音乐各选一个服务里的模型；不选用内置默认。也是 Claude 媒体工具不指定模型时用的。
- 「存储」（个人可覆盖）：「自动保存到工作空间」「保存位置」。
- 「工具」页的「允许的 agent」（管理员；2026-11-06 前叫「让别的 agent 生成媒体」）：
  - 「Claude」（默认开）：Claude 对话和定时任务里的 mcp__media__* 生成工具；「需要素材时主动生成」（默认开）关掉后只在用户明确要求时生成。
  - 「dimensio」（默认关）：经 BridgeCall 调 media.*；图片和语音按 dimensio 的权限档审批，视频和音乐每次弹卡。
  - 「Codex」（默认关，只在有 Codex 的服务器上出现）。
  - 「外部 agent」（默认开）：拿 agent 密钥调 /agent/v1/media.* 的 agent 和脚本。
- 「工具」页的「允许的种类」（管理员；以前叫「agent 能生成什么」）：图像 / 视频 / 配音 / 音乐四个开关；「视频最高分辨率」720p / 1080p / 4K（agent 要更高会降档）。
- 「安全」页的「内容安全过滤」（管理员，接了 Google 系服务时才有）：骚扰 / 仇恨言论 / 色情内容 / 危险内容，每类「Google 默认 / 不过滤 / 仅拦截高风险 / 拦截中风险及以上 / 拦截低风险及以上」，只发给 Google 图像模型（Nano Banana）；全是默认时不发。被拦下时报错写明原因。
- 「并发与排队」页（管理员）：都按每个账号分别计算，没有整台服务器的总上限。
  - 「管理员并发上限」「成员并发上限」（`maxActive` / `memberMaxActive`，默认 8，1–64）：一个账号同时进行的任务总数。
  - 「图像 / 视频 / 配音 / 音乐并发上限」（`maxImage` / `maxVideo` / `maxSpeech` / `maxMusic`，默认 0，0–64）：0 表示不单独限制。
  - 「等待队列上限」（`maxQueued`，默认 0，0–200）：每个账号可等待的任务数。0 表示不排队，并发已满时直接拒绝；要让超出的任务排队等候，把它调大。
  - 三者关系：各种类合计不超过并发上限，种类上限只会更严。想同时跑 10 个图像和 20 个视频，要把并发上限设为 30，再把图像设为 10、视频设为 20；只改种类上限，合计仍是 8。默认值下 8 个图像任务会占满全部名额，这时提交的视频会被拒绝（开了等待队列则排队等候）；要给视频留位置，就单独限制图像。
- 关掉的调用方或种类：agent 接口目录里对应的 media.* 标不可用，原因写着「管理员没让 … 生成媒体（设置 › Media Studio）」；Claude 从下一条消息起没有那几个工具。
- 以前在 Gemini 设置页改过的这几项照旧生效（首次读取时照抄过来）。

接口：`media.settings` 看主机级全部项，`media.settings_set` 改（values = { key: 值 }，null = 恢复默认；同机 agent 实例不能改）；个人级用 `studio.my_settings` / `studio.my_settings_set`。HTTP：`GET / POST /api/studio/settings`（POST 带 `scope: 'host' | 'mine'`）；老接口 `/api/vertex/settings` 仍可读写原来那几组。

## 在 Claude 和 agent 里生成媒体

- Claude：Media Studio 对这个账号开着（成员还需管理员开放媒体生成）时，Claude 自带 mcp__media__generate_image / video / speech / music 四个工具，作品内联显示在对话里、文件路径交给 Claude 当素材，也进 Studio 的作品流。`model` 可以传内置模型的裸 id（如 `gemini-3.1-flash-image`、`veo-3.1-fast-generate-001`、`gpt-image-2.5-sunburst`），也可以传 `<服务 id>/<模型 id>` 用 Studio 里任一服务；不传用 Studio 设置里的默认（没设就是工具说明里写的内置默认）。
- agent 接口：`studio.*` 一组（见下一节）是完整版；`media.image` / `media.video` / `media.speech` / `media.music` 是常用场景的简化版，`model` 同上两种写法，`saveTo` 顺手复制进工作空间。`media.*` 不排队：并发已满时报 `busy`（未受理、未扣费，附可重试的秒数）；管理员开了等待队列时，要排队用 `studio.generate`。
- bridge 里的 Claude 会话优先用自带的媒体工具 mcp__media__*；其它 agent 用 `studio.generate`。Claude 会话的 mcp__bridge__call 不给 `media.*` 与 `studio.generate`，其余 `studio.*` 照常可调。
- 桌面 Claude Code：仓库根的 `mcp-media.mjs`（stdio MCP）用主机的 Studio 服务生成，写到 outputPath 或 genmedia/。
- 定时触发不能直接调用媒体生成模块；需要定时出图时用 Claude 引擎并在指令里让它生成。

## agent 怎么操作 Media Studio

`studio.*` 是 /api/studio/* 的薄封装，看到的、能做的和用户在 Studio 页面里一样（按账号隔离；成员的额度、管理员的开关照常生效）。

1. 选模型：`studio.models`（可带 kind、q）。每个模型给 key、服务名、是否默认、inputs（能收的素材角色与张数）、params（参数 key、可选值、范围、默认值、生效条件 when）、priceHint。备选模型（shelf）只有 key 和名字，要参数用 `studio.models { key }` 再查；配音模型这样查还会带上音色。
2. 生成：`studio.generate { kind, model, prompt, negative?, params?, inputs?, idempotencyKey?, saveTo? }`。params 用卡上的 key；inputs 每项 `{ role, asset | path | upload }`，role 是 edit / ref / first / last（图）或 audio / video，asset = 作品 id、path = 工作空间相对路径。默认等到出结果（最多 20 分钟），返回 job 与作品（id、url、serverPath，给了 saveTo 还有 savedTo）；`wait: false` 立即返回任务，之后用 `studio.job` 查。并发已满时默认直接报 `busy`，按 `data.retryAfter` 秒后重试；管理员开了等待队列时改为排队，返回的 `job.state` 是 queued、`job.queue.position` 是位置（1 = 下一个），等待时间计入那 20 分钟；到时没跑完回 `timedOut`，用 `studio.job` 接着查，不要重新提交。可能重发的脚本请带 `idempotencyKey`。视频分辨率按管理员设的上限降档。
3. 续改一张图：`thread` = 那件作品的 thread（没有就用它的 id），`parent` = 那件作品的 id；要拿作品当素材就放进 inputs（如 `{ role: 'edit', asset: <作品 id> }` 或视频首帧 `{ role: 'first', asset: … }`）。
4. 任务：`studio.jobs`（`active: true` 只看未结束的；给 limit / cursor / kind / state 按页读历史）、`studio.job`（按 id 或 idempotencyKey 查，带 upstreamId 与 resumable）、`studio.capacity`（批量提交前看余量）、`studio.job_cancel`（尽力而为，发出去收不回的仍可能计费）、`studio.job_resume`（resumable 的任务只查上游结果、不重新提交；要重新生成用 `studio.generate`，会再次计费）。
5. 作品：`studio.assets`（kind / q / thread 过滤、cursor 翻页）、`studio.asset`（完整信息与服务器文件路径）、`studio.asset_save`（复制进工作空间）、`studio.asset_delete`。agent 发起的生成不自动存进工作空间，要存就给 saveTo 或调 `studio.asset_save`。
6. 个人设置：`studio.my_settings` / `studio.my_settings_set`（默认模型、自动存储）。
7. 服务：`studio.providers`（不含密钥：Key 只有末 4 位，请求头与额外请求体只给键名）、`studio.provider_create` / `provider_update` / `provider_delete`、`studio.provider_test` 与 `studio.provider_models`（只读、不花钱，可带未保存的 draft）、`studio.provider_sync`、`studio.provider_log`、`studio.import_vertex`（管理员）；`studio.local_image`（管理员，只读）看本机图像模型装没装、模型目录、端口、启动参数、此刻状态与接管它的插件（managedBy）。Key 与服务账号只用用户在对话里明确给的，填之前先确认；模型中心托管的服务在这里改不了。

规矩：生成花钱，视频、音乐或用户没明确要求的先征得同意；删除不可撤回，先问。放行与 `media.*` 相同（设置 › Media Studio 的「允许的 agent」「允许的种类」）；同机 agent 实例（dimensio 等）能查、能生成（按设置放行），不能管理服务和改设置。

## 单个模型的调用配置：参数覆盖与调用配方

服务的方言管不到的地方，可以按单个模型叠一层配置（设置 › 模型中心 › 打开服务 › 图像 / 视频 / 配音 / 音乐那栏，已添加给 Media Studio 的模型行尾「调用配置」；也能由 agent 用 `studio_config.*` 改）。配置按「服务 id/模型 id」另存，模型中心同步模型清单时不会冲掉，所以模型中心托管的服务也能配。

- **参数覆盖**：给选项型参数补取值（例：某个模型卡上缺 `svg`，在 outputFormat 补上）、改参数默认值、垫一层「额外请求体」（JSON，原样并进请求，调用时 `params.extra` 的同名键压过它）。优先级：卡上默认 < 覆盖的默认 < 模型自己的默认 < 这次调用给的参数。补上的取值即使模型卡自带的规范化不认识，选了也照原样发。
- **调用配方**：用一段 JSON 描述这个模型的接口怎么调（提交 → 轮询 → 取结果）。写了配方的模型不再走服务方言的适配器，照配方发请求；接口地址和 Key 仍用服务自己的。不标准的中转站视频接口（请求体、轮询地址、结果字段每家不同）靠它接通，不用等官方适配。「OpenAI 兼容 / 自定义」网关的服务，方言本身做不了的种类（音乐）也能加给 Media Studio，但要写好配方才调得了（`studio_config.get` 的 `provider.needRecipe` 列出这几类；没配方的生成会直接报错）。
- **预演**只拼出提交请求给你看（Key 只剩尾号），不发、不花钱；**试跑**真发一次，记下每一步的原始请求与响应（Key 已抹掉、素材只留大小），结果照常进作品。

`studio_config.*` 受 设置 › 模型中心 › 高级 的「允许 agent 修改模型中心的媒体配置」管（默认开；只管 agent，人在界面里改不受它限制）。被关掉时这组操作报 forbidden，要用就先跟用户说一声，再用 `api.call` 调 `POST /api/model-hub/prefs`（`{ "agentMediaConfig": true }`）打开。流程：`studio_config.get` 看现状（还没配方时带几份示例）→ 照服务方的接口文档写配方 → `studio_config.preview` 预演看请求对不对 → 征得同意后 `studio_config.trial` 真跑一次，看 trace 改字段 → `studio_config.set` 存下（写入同样先说清改什么、征得同意）。托管服务还没有这个模型时，`set` 带上 kind 会先在模型中心把它加给 Media Studio。

### 调用配方的格式

```json
{
  "submit": { "method": "POST", "path": "/video/create", "body": { "model": "{{model}}", "prompt": "{{prompt}}", "image": "{{inputs.first.dataUrl}}", "duration": "{{params.duration}}" } },
  "poll": { "path": "/video/query", "query": { "id": "{{submit.$.id}}" }, "status": "$.status", "done": ["completed"], "failed": ["failed"], "error": "$.error", "progress": "$.progress" },
  "result": { "url": "$.video_url", "mime": "video/mp4" },
  "params": [ { "key": "duration", "label": "时长", "type": "enum", "options": [5, 10], "default": 5 } ],
  "inputs": { "images": { "max": 1, "roles": ["first"] } }
}
```

- `submit`：`method`（GET / POST / PUT，默认 POST）；`path` 接在服务地址后面（服务地址已经带 `/v1` 的别再写），或写完整的 `url`（必须和服务同一个协议、域名、端口）；`query`、`headers`（鉴权头不能写）、`body`（JSON 模板）；`bodyType: "multipart"` 时 body 是表单字段，文件用 `{{inputs.<角色>.file}}`；`timeoutSec`（10–600）。
- `poll`（异步接口才写）：同样的 `path` / `url` / `query` / `headers` / `body`；`url` 可以整个是占位符（`{{submit.$.status_url}}`），运行时也只许同一个域名。`status` 是状态字段的取值路径，`done` / `failed` 是完成 / 失败时它的值；`error`、`progress`（0–1 或 0–100）可选；`intervalSec`（默认 5）、`timeoutMin`（默认 30）。
- `result`：`from`（submit / poll，默认有 poll 就 poll）；四选一——`url`（结果文件地址的路径，可以是数组；地址是别的域名时下载不带 Key）、`b64`（base64 或 data URL）、`binary: true`（没有 poll、提交的响应本身就是文件，如配音接口）、`download`（再发一个请求取文件内容，如 `/videos/{{submit.$.id}}/content`）；`mime` 兜底类型。
- `params`：这个模型在界面和 agent 里能调的参数（key、label、type = enum / number / bool / text / json、options、min / max / step、default、desc）。请求里用 `{{params.<key>}}` 取；另有一个自动加的「额外参数」extra，JSON 请求体时原样并进去。
- `inputs`：能收的素材，`images: { max, roles }`（max 1–64；roles：edit 改图 / ref 参考图 / first 首帧 / last 尾帧）、`audio: { max }`（1–16）、`video: { max }`（1–16）。一次任务的素材合计最多 100 件、200 MB（素材整份读进内存，dataUrl / b64 再膨胀约三分之一）。
- `auth`（可选，不写 = 用服务的鉴权方式）：`{ "header": "X-Token", "prefix": "" }` 或 `{ "query": "key" }` 或 `{ "none": true }`。配方里拿不到 Key 本身。
- `etaSec`（进度条估时）、`note`（模型说明）。

占位符 `{{…}}`：`prompt`、`negative`、`model`（模型 id）、`kind`、`uuid`、`now`、`params.<key>`、`inputs.<角色>.<字段>`（字段 dataUrl / b64 / mime / name / file；`inputs.ref[1].b64` 第 2 张，`inputs.ref[*].dataUrl` 全部、得到数组，`inputs.ref.count` 张数）、`submit.$…` / `poll.$…`（响应 JSON 里取值）。整个值就是一个占位符时保留原类型，取不到这个键整个不发（没设置就不传）；夹在文字里时拼成字符串。`{{params.size ?? "1024x1024"}}` 给缺省值（JSON 字面量），`| string` / `number` / `int` / `bool` / `json` / `lower` / `upper` 转换。取值路径只认 `$.键`、`$['带空格的键']`、`[下标]`（负数从尾数）、`[*]`。

## Media Studio 的限制

- 没有 Key、没真打过的方言（OpenAI、fal、Replicate、ElevenLabs、MiniMax、火山方舟）按官方文档实现，第一次用建议先「测试连接」再小额试一条。
- 自动发现的参数来自服务方的目录描述，「必填」不一定写得出来：例如有的视频模型只做图生视频、不给首帧会被服务方以参数错误退回（不计费），按报错补上素材即可。OpenRouter 视频提交后没有取消接口，取消只能放弃等待（仍会计费）。
- 「Google 目录里列出」不等于能调用：Google 预览模型转正后会改名、回收旧 id；一个模型能不能用以真打为准。
- 部分 Google 模型 / 档位依赖 Gemini API Key（Omni、lyria-3 系列、Nano Banana 2.1 的 2K/4K），没有 Gemini API 服务时用不了或只出 1K。
- 媒体生成按次 / 按秒计费且较慢；成员受管理员设置的媒体 / 视频开关与每日次数限制。
- 服务重启时，记下了上游任务号的任务自动接着查，排队中的不受影响；一次请求直接返回结果的接口（多数图像、语音与音乐）会中断，只能重试，已经发出去的仍可能计费。
