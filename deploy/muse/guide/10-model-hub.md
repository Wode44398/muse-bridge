# 模型中心：模型从哪来、给谁用

**「设置 → 模型中心」**（Settings → Model Hub）是统一配置模型服务的地方（例外：Claude 订阅账号在 **「设置 → Claude Code → 账号」**（Settings → Claude Code → Account）；搜索用的 key 在本页顶部切到「搜索资源」里配，见下面「搜索资源」）：一个模型服务（接口地址 + API Key）只在这里加一次，再按模型决定给 Claude、dimensio 还是 Media Studio 用（装了 Antigravity、Codex 时还能给它们）。以前分散在三处的配置——Claude 设置里的「自定义 API」、dimensio 自己加的模型服务和它那几家厂商的 Key、Media Studio 的媒体服务——都并到了这里（老配置怎么过来的见最后一节）。

Claude 订阅（Pro / Max）不在这里配：订阅账号在「设置 → Claude Code → 账号」（旧版叫订阅账号池）里管，这一页只有一行入口。ChatGPT 的付费套餐（Plus / Pro 等）则可以在这里登录，当成一个服务用，见下面「ChatGPT 订阅」。

## 在哪、谁能看到

- 设置里 **「各分页共用」**（Shared by all pages）一组的第一行 **「模型中心」**（Model Hub）；dimensio、Media Studio 的设置页里也有 **「在模型中心管理」**（Manage in Model Hub）直接过来。
- **管理员**看到的是整台服务器的总览，能添加、修改、删除服务。
- **注册账号（成员）**点进去只有自己的那一份，见下面「成员看到的」。成员不能用 Claude 时没有这一行。
- 别处的入口都通到这里：dimensio 的「模型服务」面板里点「＋」直接打开这里的添加页，点卡片上的铅笔打开它在这里的那个服务。

## 管理员的总览页

页面顶上是一个两段切换：**「模型服务」**（Model providers）和 **「搜索资源」**（Search Resources）。默认停在「模型服务」，这一节和下面几节讲的都是它；「搜索资源」管四家 agent 联网搜索走哪家，见下面「搜索资源」一节。成员的模型中心页没有这个切换。

「模型服务」从上到下：

1. **「服务」**（Service）一节：标题右边是 **「添加服务」**（Add provider）。有服务以后，列表上面是种类筛选——**「全部」**（All）、**「文本」**（Text）、**「图像」**（Image）、**「视频」**（Video）、**「配音」**（Voice）、**「音乐」**（Music），只看有这一类模型的服务。下面一行一个来源：
   - **模型中心的服务**：品牌标、名字，下面一行是域名、余额（能查的那几家）和各类模型的数量（如「文本 12 · 图像 3」）；行尾的小图标表示它的模型给了谁（Claude / dimensio / Media Studio 等），再往右是启停开关。点这一行打开它的详情。
   - **Vertex AI** 一行：Google 云上的 Gemini，见下面「Vertex AI」。没配凭据时标着 **「未配置」**（Not set up），没有开关。
   - **插件提供的模型**：标着「插件」和插件名，只读——地址和账号在那个插件自己的面板里管。
   - 标着 **「未接入模型中心」**（Not in Model Hub yet）的行：升级时没能自动并进来的老配置，点它按提示交给模型中心即可（见最后一节）。
2. **「Claude 订阅账号」**（Claude subscription accounts）一行：行尾写着有几个，点了跳到「设置 → Claude Code → 账号」去管（加号、排序、自动换号都在那里，见 06-users-admin.md「Claude 账号」）。
3. **「高级」**（Advanced），平时折着，点开只有一行 **「允许 agent 修改模型中心的媒体配置」**（Let agents edit media settings in Model Hub），默认开（旧版叫「允许 AI 配置媒体接口」）。开着时 Claude、dimensio 这类 agent 可以替你给媒体模型补参数、写调用配方并试运行，把接口不标准的中转站接通（见下面「媒体模型的调用配置」）；写入配置和花钱的试运行之前都会先问你。不想让 agent 碰媒体接口的配置就在这里关掉；关着时 agent 会告诉你它被关了，要它打开得先跟你说一声（agent 能以你的身份调设置里的开关，界面上你能改的它也能改）。

服务行上可能出现的标记：

| 标记 | 意思 |
|---|---|
| **「已停用」**（Disabled） | 开关关着，它的模型在各处都选不到 |
| **「缺少 Key」**（No key） | 没有一把启用着的 Key，要点进去补 |
| **「线路已全部停用」**（All routes disabled） | 里面的 Key 全被单独关掉了 |
| 「N 条线路冷却中」 | 有 Key 刚撞了限额 / 余额不足 / 被拒，暂时跳过（见「多把 Key」） |
| **「未添加模型」**（No models added） | 服务建了，但一个模型都没勾 |
| **「未添加到任何 agent」**（Not added to any agent） | 勾了模型但没选去向 |
| **「余额已用尽」**（Out of credit） | 这家的余额查出来是零，去充值 |

## 添加一个服务

在 Muse 上，**先放行这个网站再加**（见下面「在 Muse 上要注意」），否则第二步会一直等到超时。

1. 点 **「添加服务」**（Add provider）。最上面一排 **「快捷选择」**（Quick picks）里，最前面并排两张不用 API Key 的卡：写着「登录即用，无需 Key」的 **「ChatGPT 订阅」**（ChatGPT plan）是登录账号用的，走另一套流程（见下面「ChatGPT 订阅」）；**Vertex AI** 卡点开就是 Vertex 的设置（上传 Google 云凭据、填项目、选型号，见下面「Vertex AI」），左上角返回键回到添加页，这台服务器已经配好凭据时卡上写 **「已接入」**（Connected）。其余是常见提供商：OpenRouter、OpenAI、Anthropic、Gemini、DeepSeek、硅基流动、阿里云百炼、智谱 GLM、Kimi Code、Kimi、火山方舟、MiniMax、小米 MiMo、xAI、Mistral、Groq、Together AI、Command Code——点一个只是把它的接口地址填好。不在这一排的服务，自己把地址填进 **「接口地址」**（Base URL）就行，贴完整的请求地址也可以，会自动截到根。
   - Kimi 有两个：**Kimi Code** 是订阅用的那个端点（`sk-kimi-` 开头的 Key），**Kimi** 是开放平台，两边的 Key 不通用，别选错。
   - Command Code：识别时只列所选接口调得通的模型——OpenAI 接口列 GPT、DeepSeek、Kimi、Gemini 等，Claude 系列只走 Anthropic 接口，要用就再加一个同地址、接口类型是 Anthropic 的服务，识别提示里会写明。
   - 认得出厂商的型号带官方品牌标，认不出的显示首字头像，不影响使用。
2. 把 Key 填进 **「API Key」**（API key），点 **「识别模型」**（Detect models）。服务器会去这个地址试出接口类型（OpenAI / Anthropic / Gemini）并拉回模型清单，最长等 45 秒。
3. 识别出的模型按 **文本 / 图像 / 视频 / 配音 / 音乐** 分栏，每栏写着数量。模型多时用 **「搜索模型」**（Search models）、**「按厂商筛选」**（Filter by vendor）找——后者是一个下拉弹层（电脑上两列，手机上从底部抽出），顶上能 **「搜索厂商」**（Search vendors），选定后按钮上的 × 一键清除；只有一家厂商的服务没有这个筛选，表头的 **「全选」**（Select all）勾当前筛出来的全部。清单里没有的模型，在列表底部点 **「手动添加模型 ID」**（Add model ID manually）。
4. 勾上要用的模型，底部升起操作条：左边写着已选几个，右边 **「添加到」**（Add to）后面是去向——文本模型是 Claude 和 dimensio（装了 Antigravity 时多一个 Antigravity，装了 Codex 时多一个 Codex，见下面「给 Antigravity 用」「给 Codex 用」），媒体模型是 Media Studio——点亮要给的，再点 **「保存」**（Save）。第一次保存就把服务建好了，页面不关，可以换一栏接着加。
5. 已添加的模型排在各栏最前，行尾有它去了哪儿的小图标；保存后刚加的会立刻挪上去、撤掉的落回下面，不用关掉重开。想撤掉：勾上它、把去向取消点亮、保存。

**给模型起备注名**：已添加的模型行，行尾常驻一支铅笔 **「修改备注名」**（Rename），点了名字就地变成输入框，填你想要的叫法（比如把 `claude-fable-5-2` 叫做「Fable 5.2」），回车或点别处保存，Esc 放弃。也可以点行尾的「调用配置」，弹层最上面一栏 **「显示名」**（Display name）填好，和其它配置一起保存。改好的名字会出现在 Claude、dimensio 的模型菜单里（媒体模型出现在 Media Studio）；清空再保存就恢复识别到的原名。

已添加的**文本模型**行尾还有两个小按钮，各管各的，点了不会勾选这一行：

- **提示缓存时长**：这个模型的提示缓存多久过期——订阅号的 Claude 是 1 小时，其他按各家官方文档的默认值，文档没写的就不猜。点开能改成 5 分钟到 1 天，或 **「不缓存（不提示）」**（No cache (don’t notify)）。缓存快过期时怎么办在 Claude 和 dimensio 的设置里各有一项「提示缓存即将过期时」（见 07-settings.md、03-dimensio.md）。
- **「调用配置」**（Call settings）：细调这个模型怎么被调用——**「上下文窗口」**（Context window）、**「输出上限」**（Max output）、**「识图」**（Vision）、**「提示缓存」**（Prompt caching）、**「思考方式与档位」**（Thinking mode and tiers），以及 temperature、top_p、停止序列、额外请求体这些 **「调用参数」**（Request parameters）。Claude 和 dimensio 都按它来；改过的按钮上写 **「已自定义」**（Customized），弹层底部 **「全部恢复自动」**（Reset all to auto）一键改回。

已添加的**媒体模型**（图像、视频、配音、音乐）行尾也有 **「调用配置」**（Call settings），管的是另一些事，见下面「媒体模型的调用配置」。

- **手动添加的陌生模型会自动探测**：手填一个型号表里还没有的模型 ID 后，服务器会用一两句话的小请求试一下（花这家服务一点点费用），测出它会不会自己思考、能不能看图、输出上限和支持哪几档推理强度，自动填好；已添加的模型也能在「调用配置」里点 **「探测能力」**（Probe capabilities）重测一次。上下文窗口测不出来，需要时在调用配置里自己填。能力前面带「≈」的是猜的，探测一次就核实了。
- 认得的型号自动配好：比如 Anthropic 的 Opus 5.6、Sonnet 5.6 已同步收录（1M 上下文、128K 输出、五档推理强度且未选时默认 Medium；官方端点的思考块前缀校验由服务端按官方要求兜底，Opus 5.6 在官方 API 上暂不提供 Fast）；千问服务里手动添加 `qwen4-max`，上下文窗口、看图和推理强度档位（关闭、低到最高五档）自动配好，Claude 和 dimensio 都能直接用。
- OpenAI 的 GPT-6.2 全系（Astra、Astra Pro、Sol、Sol Pro）也认得：在 OpenRouter 等服务里勾上，上下文窗口、输出上限、看图和推理强度（低到最高五档）自动配好。这几个型号必须思考，所以没有「关闭」档。
- 接 OpenAI 官方 API 时，支持 Pro 推理模式的型号（GPT-5.6 起、GPT-6 全系）会多出一个带 `-pro` 的型号（比如 `gpt-6.2-astra-pro`），行上标 Pro：推理更久、用量更大，和普通型号一样勾给各家 agent。哪些型号支持 Pro 现在是实测出来的：识别模型时，GPT-5.6 起的候选型号逐个向 OpenAI 试探一次（不生成内容、不花钱，账户没余额也能判断），确实不支持的就不出 `-pro`；新建服务、手动加型号后在后台探，之后每天补探没探过或超过 7 天的。没探过的仍按型号名推测。接 OpenAI 官方 API 的型号在各分页的型号菜单里还能选速度档（Fast，部分型号还有 Ultrafast），消耗更多用量。

- **官方 OpenAI 的新型号同时用工具和推理**：接 OpenAI 官方 API（`api.openai.com`）的 GPT-5.4 及以后型号，在 Claude、dimensio（装了 Antigravity 时还有它）里可以一边推理一边用工具，服务器会自动改走 OpenAI 的 Responses 接口，不用设置；Codex 本来就走这个接口。Azure OpenAI 先按原来的接口发，对方要求换接口时再自动重发一次。中转站上的同名型号不改道，能不能这样用看那家。音频输入在这条路上只有 GPT-6.3 Astra 支持，别的型号会报「此模型不支持音频输入」。

手动添加的模型 ID 行上标着 **「手动」**（Manual），行尾有删除按钮，不要了直接删。某一类模型一个都没识别出来时（比如接口没列出视频模型），那一栏也能点进去手动添加；被错分到「文本」里的视频模型，在视频栏里填同一个 ID 就改过来了。

几条限制，界面上会写明原因（行尾 **「暂不支持」**（Not supported），或操作条上一句话）：

- Gemini 接口的服务也能给 Claude（服务器把 Claude 的请求转成 Gemini 的原生接口，Claude 的联网搜索换成 Gemini 自带的 Google 搜索）。模型 ID 里有 Claude 不认的字符、上下文窗口不到 4096 的给不了 Claude。
- 向量、识别一类的模型不能添加。
- 媒体模型只能给 Media Studio，而且要这台服务器开着 Media Studio、它接得了这个服务的这一类模型（见 09-media-studio.md）；文本模型不能给 Media Studio。
- 上限：最多 40 个服务，每个服务最多 100 个文本模型、30 把 Key。

识别不出来时：

| 页面上写的 | 多半是 |
|---|---|
| 「… 在 45 秒内未响应」「无法连接 …」 | 在 Muse 上通常是这个网站的审核卡还没批（见「在 Muse 上要注意」）；其次才是地址填错 |
| 「Key 无效：… 拒绝了此 Key（401 / 403）」 | Key 填错、过期，或 Key 和端点不是一家的（比如把开放平台的 Key 填给了订阅端点） |
| 「无法获取模型列表，请手动添加模型 ID」 | 这个服务不提供模型列表接口，不算失败：手动填模型 ID 照样能用 |

## ChatGPT 订阅

在每个模型的「调用配置」中可选择默认、最大或自定义上下文窗口。重新识别模型时会同步订阅支持的推理档位、默认强度和 Fast 能力，保留手动设置。音频透传默认关闭。将 `gpt-6.3-astra` 添加给 Claude Code 分页使用时，会自动排除仅适用于 Codex 的 `ultra` 与 `persistent` 模式，Codex 分页仍保留完整档位。

有 ChatGPT 付费套餐（Plus、Pro 等）的，可以登录这个 ChatGPT 账号，把它的套餐额度给 Claude 和 dimensio（装了 Codex 时还有 Codex）调 OpenAI 的模型——用 ChatGPT 账号登录，而不是填 API Key。只有管理员能加。

1. **「添加服务」** → **「ChatGPT 订阅」**，点 **Continue with ChatGPT**（官方规定的按钮文字，中文界面也是这句英文）。浏览器新开 OpenAI 的登录页；没弹出来就点 **「重新打开登录页」**（Open the sign-in page again）。登录页大约 10 分钟内有效。
2. 在登录页登录并同意授权。**在 Muse 上**，登录完浏览器会停在一个打不开的 `http://127.0.0.1:…/auth/callback?…` 页面——这是正常的（那个地址指向服务器自己，用户的浏览器打不开）。把**地址栏整段**复制，贴回 Muse Bridge 登录面板里写着「登录后若浏览器停留在无法打开的 127.0.0.1 页面，请将其完整地址粘贴到此处」的框，点 **「完成登录」**（Finish signing in）。这段地址只贴进这个框，别发在聊天里。
3. 登录成功后列出这个账号能用的模型，和普通服务一样勾选、点亮去向（Claude、dimensio，装了 Antigravity、Codex 时还有它们）、**「保存」**。
4. 服务详情里是 **「ChatGPT 账号」**（ChatGPT account）一栏：每个账号一行，写着邮箱，带启停开关、**「重新登录」**（Sign in again）和移除；**「添加 ChatGPT 账号」**（Add ChatGPT account）再挂一个。两个以上时有 **「多账号使用策略」**（Account rotation）：「按顺序」或「轮询」——一个账号额度用完会自动换下一个。挂的应当是用户自己的账号，怎么用要遵守 OpenAI 的使用条款；不要向用户推荐用多个账号来绕开额度。**「管理用量」**（Manage usage）打开 ChatGPT 设置里的「用量」页，可以在那边看用了多少，或给第三方应用单独设上限。

要知道的：

- Claude 经模型中心用 ChatGPT 订阅或别的非 Anthropic 官方的服务时，提示缓存能命中了：以前 Claude Code 每次请求在系统提示最前面带一段每次都变的计费标记，前缀缓存几乎对不上，长对话每条都按全价重读；v0.22.0 起转给这些服务前把它去掉（只有 Anthropic 官方地址照旧带着）。
- 经 **ChatGPT 订阅**这条通道的提示缓存，从 v0.23.0 起真正能命中：订阅通道还要两个条件——请求头里带会话标识、系统提示放在对话最前面的 developer 消息里（放在 instructions 里时对话一增长就整段失效）——以前缺这两条，Claude、dimensio 和可选的 Codex 经订阅通道用 GPT 模型时缓存命中一直是 0，现在长对话从第二步起 98% 以上命中。上游用真订阅号复测过，Muse 上还没实测。
- 套餐额度和这个账号在 ChatGPT、Codex 里的用量是同一份；免费账号用不了（登录时报「该账号无法使用套餐额度，需要付费套餐」）。
- 登录面板上写着这份额度也能给 Codex 用：Codex 在 Muse Bridge 上是**可选的、默认不装**（见 12-codex.md）。没装时去向只有 Claude 和 dimensio（装了 Antigravity 时多一个 Antigravity），这是正常的，不是改个设置就能打开——要用得让 Muse 跑 `set-agents <现在的名单>,codex` 加上；装了以后「添加到」里就多一个 Codex，勾上后 Codex 页的型号菜单里能选这些模型（见下面「给 Codex 用」）。
- 这里登录的 ChatGPT 账号和 Codex 号池里的账号是两处各登各的：Codex 页自己的号池在「设置 → Codex → 账号」里用设备码登录（见 12-codex.md「登录」）。同一个账号两边都登，用的是同一份套餐额度；能不能这样用以 OpenAI 的条款为准。
- **共享给成员**：多人模式下，管理员把这个服务账号一栏底下的 **「与成员共享」**（Share with members）开关拨开、保存，成员的 Claude 和 dimensio（装了 Codex 时还有 Codex）就能选它的模型；新添加的默认不共享。注意 ChatGPT 套餐的额度是这个账号所有应用一起用的，**成员用掉的也算在管理员这个 ChatGPT 账号上**，开之前先想好。把个人套餐给别人用是否符合 OpenAI 的使用条款，由用户自行确认。
- 账号行或总览页上的提醒：**「需要重新登录」**（Needs to sign in again）——登录凭据过期或作废了，点「重新登录」用**同一个账号**再登一次；**「未授权套餐额度」**（Plan usage not granted）——登录时没同意用套餐额度，重新登录并同意；「冷却中」——撞了限额，过一会自动再用（同「一把 Key 不行了会怎样」）。
- 登录凭据加密存在这台服务器上，界面和报错里不显示令牌。服务器会在后台自动访问 `auth.openai.com` 续期（长期不用的账号也会定期续一次）；不想再用某个账号，在账号行把它移除即可，凭据随之作废。
- 这条通道用的是 OpenAI 提供给第三方应用的「用 ChatGPT 登录」授权；账号能不能这样用、用量怎么算，以 OpenAI 的条款和账号设置为准。
- **在 Muse 上**，服务器要访问 `auth.openai.com`（登录与续期）和 `api.openai.com`（调模型）：登录时会弹这两个网站的审核卡，要用户批。加好之后让 Muse 跑一次 `allow-sites`（不带参数就会按配置把这两个算进去），各选项的后果见 `../MUSE.md` 2.0。

## 媒体模型的调用配置

给 Media Studio 用的图像、视频、配音、音乐模型，点行尾的 **「调用配置」**（Call settings）打开一个弹层，只对这一个模型生效，模型中心同步模型清单时也不会冲掉。改过的按钮上写「已自定义」。

- **补参数**：弹层列着这个模型能调的参数。可以给某个参数 **「添加取值」**（Add value）——比如给 gpt-image 补上 SVG 格式——或改它的默认值（选 **「不发送」**（Not sent）就是不发、按服务方自己的默认来）。下面还能写一段额外请求体（JSON，原样并进每次请求）。
- **「调用方式」**（Call method）：默认 **「按服务方言」**（Provider dialect），用 Muse Bridge 自带的适配；中转站的接口不标准、接不通时改用 **「调用配方」**（Call recipe）——用一段 JSON 写清怎么提交、怎么轮询、结果在哪，不用等适配。可以 **「从示例开始」**（Start from an example）（异步视频、OpenAI 式视频、同步出图、配音几种）。地址和 Key 仍用这个服务的。
- **「预演与试运行」**（Preview and trial）：都用当前草稿，不用先保存。**「预演」**（Preview）只把要发的请求拼出来给你看，不花钱；**「试运行」**（Run trial）真发一次（按这个模型的价格计费，视频按秒计），逐步记下原始请求和响应，出的作品照常存进 Media Studio。要素材（参考图、首帧）的模型请到 Media Studio 里试。
- **「清除配置」**（Clear settings）：补的参数、额外请求体和调用配方一起删掉，恢复按服务方言调用。
- **让 Claude 来配**：总览页「高级」里的「允许 agent 修改模型中心的媒体配置」开着（默认开）时，直接跟 Claude 说「帮我把某某中转站的视频模型接通」之类。它会去读那家的接口文档、写配方、试运行；写入配置和每次花钱的试运行之前都会先问你。**在 Muse 上**，它去读的文档网站、试运行访问的接口网站，第一次都可能弹审核卡，要用户批（选项见 `../MUSE.md` 2.0）。

## 加好之后在哪儿选

- **Claude Code 页**：模型菜单的「More models」里，按服务分组。
- **dimensio 页**：模型胶囊的菜单里；它的「模型服务」面板里对应多一张卡，卡片只管切换，添加和修改都回到模型中心。
- **Media Studio**：对应创作页的模型菜单里。
- **Antigravity 页**（装了 Antigravity 时）：模型菜单最后多出这家服务的一组，带服务的标（见下一节）。
- **Codex 页**（装了 Codex 时）：「模型与强度」菜单里的「模型中心」一组（见「给 Codex 用」）。
- 停用服务（总览页的开关，或详情里的 **「启用此服务」**（Enable this provider））后，它的模型在这几处都选不到；正在用它的对话会报这个服务已停用，换个模型再发。

### 和各页「子 agent 调用策略」的关系

模型中心管的是「有哪些模型、勾给谁」；派子 agent 时具体用哪个，由各页自己的调用策略按最难 / 难 / 常规 / 机械四档来选，候选就来自这里勾给那一页的模型：

| 哪一页的策略 | 会不会选到模型中心的模型 |
|---|---|
| **「设置 → Claude Code → 子 agent → 子 agent 调用策略」**（Settings → Claude Code → Subagents → Subagent dispatch policy） | **「调用非 Claude 模型」**（Use non-Claude models）开着时（默认开），勾给 Claude 的都算候选；关掉就只剩 Claude |
| **「设置 → dimensio → 子 agent → 子 agent 调用策略」**（Settings → dimensio → Subagents → Subagent dispatch policy） | 勾给 dimensio 的全都算候选，没有开关 |
| **「设置 → Codex → 子智能体调用策略」**（Settings → Codex → Subagent dispatch policy）（装了 Codex 时） | **「可用模型」**（Models）默认是 **「仅旗舰模型」**（Flagship only），用 ChatGPT 账号自己的；改成 **「含模型中心」**（Include Model Hub）后，勾给 Codex 的也算进来。只有管理员能用；Muse Bridge 更新到带这一项的版本之前就开着的对话用不了，要新建对话 |
| **「设置 → Antigravity → 子代理调用策略」**（Settings → Antigravity → Subagent dispatch policy）（装了 Antigravity 时） | 「可用模型」默认是 **「仅 Gemini」**（Gemini only）；改成 **「含外接模型」**（Include external）后，勾给 Antigravity 的也算进来 |

- 派到模型中心的模型上，花的是那家服务的 Key 和余额。
- 还没有评分的型号不会被自动选中，要用就在策略里给某一档手动指定。
- 在模型中心停用服务、或把某个型号的去向取消，策略就不再选它；原来手动指定了它的那一档改按评分选。Claude 里点名一个用不了的型号时会直接报错、说明还能选哪些，不会悄悄换成主模型。
- Claude Code、Codex、Antigravity 三家共用自己新建的那几套预设，在一处改了另外两处跟着变；各家的「默认」各自一份。dimensio 的策略是单独的，也可以设成跟随 Claude。

### 给 Antigravity 用（装了 Antigravity 时）

Antigravity 是可选的，默认不装（见 11-antigravity.md）。装了以后，文本模型的 **「添加到」** 里多一个 **Antigravity**：

- 勾上模型、在「添加到」里点亮 Antigravity、保存，Antigravity 页的模型菜单最后就多出这家服务的一组。
- 用的是这家服务自己的 Key 和余额，不占 Antigravity 登录的那个 Google 账号的额度；读写文件、跑命令、审批、看图都和平常一样。思考深度按这个模型自己的档位选，Antigravity 里切不了的档（比如关掉思考）会单独列成一个模型。
- 勾上或取消之后，Antigravity 会在没有对话在跑的时候自动重启一次来更新模型清单。
- 上下文窗口不到 4096、或模型 ID 不合格式的，加不进 Antigravity，行上会写明原因。
- 成员只看得到管理员共享给成员的服务。

### 给 Codex 用（装了 Codex 时）

Codex 是可选的，默认不装（见 12-codex.md）。装了以后，文本模型的 **「添加到」** 里多一个 **Codex**：

- 勾上模型、在「添加到」里点亮 Codex、保存，Codex 页「模型与强度」菜单里的「模型中心」一组就有这些模型。用的是这家服务自己的 Key 和余额，不占 Codex 号池里 ChatGPT 账号的额度（例外：这家服务是「ChatGPT 订阅」、登录的又是号池里的同一个账号时，用的是同一份套餐额度）；号池里一个账号都没有时，也能只用这些模型。
- Codex 只认 OpenAI 的 Responses 接口：服务的高级设置里多一项 **「Responses 接口」**（Responses API）——**「透传」**（Pass through）给自己就有这个接口的服务（OpenAI、OpenRouter），**「转换」**（Translate）由 bridge 把 Codex 的请求转成 Chat Completions 再转回来。不是 OpenAI 协议的服务一律由 bridge 转换。
- Gemini 协议的服务只有接的是 Google 官方接口才能给 Codex，行上会写明原因。
- 「ChatGPT 订阅」的模型也能勾给 Codex（见上面「ChatGPT 订阅」）。
- 选了模型中心的型号、那边却一个勾给 Codex 的都没有时，Codex 会报「模型中心里没有给 Codex 用的模型（模型中心 › 服务 › 去向勾上 Codex）」。
- 成员只看得到管理员共享给成员的服务。

### dimensio 有专门适配的几家

Anthropic、DeepSeek、Qwen（阿里云百炼）、智谱 GLM、Kimi（订阅端点 `api.kimi.com`）、小米 MiMo、Gemini 这七家，dimensio 对它们各有一套专门的调用方式。它们现在也是模型中心里的普通服务，以前「dimensio 内置厂商」那一组和 dimensio 设置里逐家填 Key 的地方都没有了：

- 添加时按接口地址认出是哪一家；把模型勾给 dimensio 后，dimensio 直连这家的官方接口，用第一把可用的 Key。
- 思考档位、型号规格、联网搜索这些都和以前一样，旧对话和默认模型不用重选。
- 同一家只认一个服务（排在前面的那个）。同一家加了两个服务时，dimensio 的专门适配只用第一个。

## 改一个服务：连接、多把 Key、测试、删除

点服务行打开详情，顶栏名字下面一行写着「域名 · 接口类型 · Key 尾号」。点 **「连接设置」**（Connection settings）展开连接面板：

- **「名称」**（Name）、**「接口地址」**（Base URL）。改了地址保存后会自动重新识别；只换 Key 的话页面会提示建议重新识别。接口类型建好后不能改，要换就删掉重加。
- **「API Key」** 一栏列着每一把 Key：标签（自己起名）、尾号、单独的启停开关、**「更换」**（Replace）、**「测试」**（Test）、移除。**「添加 Key」**（Add key）再挂一把。界面上只显示 Key 的末几位。
- **余额**：DeepSeek、OpenRouter、硅基流动、Kimi 开放平台、Vercel AI Gateway、Poe 这几家能用 API Key 查余额，每把 Key 下面一行写着「余额 …」和明细（充值、赠送、已用等；OpenRouter 写这把 Key 的限额还剩多少），**「刷新余额」**（Refresh balance）重查；总览页的服务行上也写着余额，用完了标 **「余额已用尽」**（Out of credit）。别的服务商没有能用 Key 查余额的接口，不显示。查余额访问的就是这个服务已经在用的接口网站，不新增要放行的站点。
- 有两把以上时出现 **「多 Key 使用策略」**（Key rotation）：**「按顺序」**（In order）总是先用第一把，它不行了才用下一把；**「轮询」**（Round robin）几把轮着用。
- **「测试」** 用这把 Key 真发一次很小的请求，通了显示「连接成功，… 毫秒」，不通写原因。要先添加过至少一个文本模型才能测。
- **「使用出站代理」**（Use outbound proxy）、**「启用此服务」**（Enable this provider）、**「与成员共享」**（Share with members）——最后这个只在多人模式下才有——三个开关。
- 改完点 **「保存连接」**（Save connection）；**「重新识别」**（Detect again）重拉一遍模型清单（新出的模型这样才看得到）。
- **「高级设置」**（Advanced settings）：兼容项（提示缓存、精简请求等，默认自动）、**「超时」**（Timeout）、**「失败重试」**（Retries）、**「鉴权方式」**（Authentication）和 **「自定义请求头」**（Custom headers）。一般不用动，接某些中转站报格式错误时再来调；**「全部恢复自动」**（Reset all to auto）改回默认。这里对这个服务的所有模型生效（单个模型的上下文、思考写法和调用参数在模型行的「调用配置」里改）；每项下面写着它用于哪些 agent、选「自动」时实际是开是关；只对别的接口协议有意义、这个服务用不上的几项默认收起。
- **「删除服务」**（Delete provider）：确认后，它已经添加到各处的模型一并移除，不能撤销；正在用它的对话要换模型。

### 一把 Key 不行了会怎样

请求发出去后，上游回「Key 无效 / 被拒绝」（401、403）、「余额不足」（402）、「限额」（429）或者连不上时，这把 Key 进入冷却，同一个请求自动换下一把重发；都不行才把最后的报错交回对话里。冷却时长大致是：限额约 1 分钟（上游给了重试时间就按它的），Key 无效或被拒约 30 分钟，余额不足约 6 小时。

- 冷却中的 Key 在连接面板里写着原因和大约多久后再试；充了值、换了额度不想等，点旁边的 **「立即恢复」**（Resume now）。
- 冷却状态只记在内存里，服务重启就清零。Claude 和 dimensio 共用同一份状态。
- 回答已经开始往回流之后不会再换 Key；流到一半断了，由对话自己重试。

## 共享给成员

多人模式下，管理员在服务的连接面板里打开 **「与成员共享」**（Share with members）。

- 成员的 Claude 模型菜单「More models」里出现这个服务的模型；他的模型中心页底下多一组 **「管理员共享的服务」**（Providers shared with you by the admin），只读。成员的 dimensio 里也能选到勾给了 dimensio 的那些模型。
- 用的是**管理员的 Key**，钱记在管理员在那家服务的账户上；同时计入这个成员在本站的额度（按轮数算，第三方模型的金额算不准，花费记 0）。
- 成员看不到接口地址和 Key，改不了、删不了、测不了。
- 关掉共享或停用服务后，成员那边立刻消失，正在用它的对话要换个模型再发。

## 成员看到的

成员没有总览，他的「模型中心」页是：

- **「服务」** 一节：他自己给 **Claude Code 页**接的模型服务，用自己的 Key、花自己的钱，不占本站额度；最多 10 个，只能填公网地址。**「添加服务」**（Add provider）先出一页预设（DeepSeek、Kimi、OpenRouter 等，只是填好地址和协议），或选 **「从头配置」**（Start from scratch）；编辑器里填 **「接口地址」**（Base URL）、**「接口协议」**（API protocol）和 Key，点 **「从服务拉取」**（Fetch from service）拿模型列表或 **「手动添加」**，**「检测连接」**（Check connection）能试出地址和协议对不对。成员的编辑器和管理员的不是同一个，没有「识别模型」和分栏。
- 页顶写着「此处仅可添加供 Claude 使用的服务。多个 agent 共用的服务暂不可用」：成员要有一份能给几个 agent 共用的模型中心，得开成员沙箱，而这台 VM 上开不了，属于正常。
- **「管理员共享的服务」**：见上一节。
- 开了 dimensio 的话还有一行 **「dimensio 模型服务」**（dimensio model providers），点了跳到 dimensio 里他自己那一份。
- 管理员可以在 **「设置 → 服务器 → 成员 → 注册与默认额度」**（Settings → Server → Members → Registration & default limits）里关掉 **「允许成员使用自己的 API Key」**（Let members use their own API keys）（默认开）：关掉后成员已经填的服务列着、只能删，重新打开就恢复。

管理员和每个成员的服务互相看不到。

## Vertex AI

总览页的 Vertex AI 一行是 Google 云上的 Gemini（Gemini Helium、Gemini 4 Neon、Gemini 4 Carbon、Gemini 4 Argon 等），给 Claude 和 dimensio 当对话模型用。模型中心与 Vertex AI 在线检测已支持 Google Gemini Helium（`gemini-helium`，兼容 `gemini-4-helium` 别名，1M 上下文、64K 输出、图像 / 视频 / 音频输入、minimal 至 xhigh 五档思考深度、默认 medium），搜索资源预设里的 Vertex AI 与 Gemini API 也已同步加入 `gemini-helium`。它要**用户自己的 Google 云项目和凭据，费用由 Google 按用量收**。两个入口打开的是同一张面板：总览页的这一行，或 **「添加服务」**（Add provider）快捷选择里的 Vertex AI 卡（从添加页进来时左上角是返回键，回到添加页）。Vertex 整台服务器只有一份凭据，不会因为从添加页进来就多出第二个 Vertex。面板上：

- 最上面是 **「Google 云凭据」**（Google Cloud credentials）卡：上传凭据 JSON、填项目 ID，存完立即生效。怎么拿凭据、测试报错怎么看、要放行哪几个 Google 的网站，都在 09-media-studio.md；Muse 要做的在 `../MUSE.md` 4.9。**凭据文件的内容别发在 Muse 的聊天里**，直接在这张卡上传。没配好之前，下面的型号不会出现在任何地方。
- **「启用」**（Enable）开关；多人模式下还有 **「与成员共享」**（Share with members）——打开后成员也能选这些型号，费用记在服务器这个 Google 云项目上，默认关。
- **「提供给」**（Available to）：勾 Claude、dimensio（装了 Antigravity、Codex 时还有它们）。
- **「模型」**（Model）：勾要列出的 Gemini 型号；列表里没有的，在下面的输入框填型号 ID 回车添加。
- **「检测」**（Detect）——「模型」标题右边的按钮，凭据配好后才能点：去 Google 那边查现在有哪些 Gemini 对话模型，并逐个确认在这个项目里能不能调用（只是确认、不生成，不收费），十几秒出结果。
  - 新查到的型号出现在列表里，名字后标 **「新」**（New），预览型号标 **「预览版」**（Preview）；在线检测同时识别 `gemini-helium` 这类不带代数段的元素代号对话模型；**不会自动勾上**，要用就勾上再点「保存」，之后 Claude 和 dimensio 里就能选。
  - 已经勾着、但现在调不通的型号标 **「不可用」**（Unavailable）——多半是这个项目没开通、没权限或型号下线了；只做标记，不会替你取消勾选。
  - 同一次也会查 Vertex 上的图像、视频、配音、音乐模型（开着 Media Studio 时），新出的放进下面「媒体模型」，默认关着。
  - 查完按钮下面写一句结论（新发现几个对话模型、媒体模型，或「未发现新模型」，或出错的原因），之后显示上次检测的时间。
  - 在 Muse 上它访问的是 Google 的 `us-central1-aiplatform.googleapis.com` 和对话所在区域的接口，用默认区域时都在 `allow-sites` 放行的那几个站点里；一直不出结果、报连不上时，先看 Muse 里有没有没批的审核卡。
- **「媒体模型」**（Media models）——开着 Media Studio 时才有：Vertex 上的图像、视频、配音、音乐模型在这里逐个开关，打开的出现在 Media Studio 里。还没有这一组时，点 **「添加 Vertex 媒体模型」**（Add Vertex media models）。
- 改完点底部「保存」。加好后 Claude Code 页在「More models」的 Vertex 一组里选。

## 搜索资源：agent 联网搜索走哪家（只有管理员）

总览页顶上切到 **「搜索资源」**（Search Resources）。这里是 Claude、dimensio（装了 Codex、Antigravity 时还有它们）联网搜索共用的一池搜索源：agent 要搜网页时，服务器按这里的顺序挑一家去搜，一家失败自动换下一家，把结果整理好交回 agent。

**第一次打开时已经列好**：模型中心里已有、自带搜索能力的服务（Vertex AI、智谱、小米 MiMo、Kimi Code、阿里云百炼、Gemini、DeepSeek、OpenAI）各一条，标着「复用 …」，用的是那个服务的 Key，不用重复填；最后是无需 Key 的 DuckDuckGo 兜底。什么都不改也能用。

页面从上到下：

1. **「搜索源」**（Search sources）一节，标题右边是 **「添加搜索源」**（Add search source）：
   - 顶上是 **「全部源」**（All sources）/ **「中文顺序」**（Chinese order）/ **「英文顺序」**（English order），看中文、英文搜索词各自按什么顺序走（搜索词是中文还是英文由服务器自动判断）。
   - 每个源一行，在「全部源」里按住左边的把手拖动调回退顺序；行上写凭据从哪来（「复用 …」「专用 Key」「无需 Key」）、语言偏好和上次的延迟，行尾开关启停。停用的排在最后、不参与搜索。点一行打开它的 **「搜索源配置」**（Search source settings）。
   - 列表下面两行：**「全部测速」**（Probe all）——对每个启用着的源发一次很小的探测查询，行上写延迟；**「测试搜索」**（Test search）——见下面。
2. **「各 agent 搜索接管」**（Agent search takeover）：Claude Code、Codex、Antigravity、dimensio 各一行（没装 Codex、Antigravity 时这两行也在，只是用不上）。
3. **「预算与抓取」**（Budget & fetching）：
   - **「单次返回结果上限」**（Max results per search）默认 6 条、**「单条摘要字数上限」**（Max snippet characters）默认 600 字、**「搜索总超时」**（Total search timeout）默认 25 秒；**「预估单次上下文消耗」**（Estimated context per search）按这几项估算每次搜索大约占多少上下文。
   - **「查询结果缓存」**（Result cache）：同一个搜索词在有效期内直接用上次的结果——关闭 / 5 分钟 / 15 分钟（默认）/ 1 小时。
   - **「网页正文抓取」**（Page content fetching）：**「仅用搜索摘要」**（Snippets only）——默认；**「摘要过短时抓取正文」**（Fetch as needed）——摘要不到 80 字时，服务器去打开结果里的网页（每次最多 2 个）补一段正文；**「交由侧边浏览器」**（Use side browser）——只给摘要，要深读时由浏览器打开。
   - **「与成员共享」**（Share with members），多人模式下才有：默认关。关着时成员的会话不走这里，用各家自己的搜索；打开后成员也用这一池搜索源，花的是管理员这些 Key 的钱。

**每家 agent 怎么接管**（点「各 agent 搜索接管」里的一行改；底下 **「当前生效路径」**（Active execution path）画出一次搜索会经过哪几步）：

| agent | 默认 | 意思 |
|---|---|---|
| Claude Code | **「仅非原生模型」**（Non-native models only）+ **「代理接管原生 WebSearch」**（Proxy intercepts native WebSearch） | 官方的 Claude（订阅号、Anthropic 官方 Key）照用 Anthropic 自带的搜索；模型中心里别家的模型发出的搜索由服务器拦下、走这一池。也可以改成 **「使用 MCP 工具，禁用原生搜索」**（Use MCP tool, disable native search） |
| Codex | 仅非原生模型 + **「使用动态工具，禁用内置 web_search」**（Use dynamic tool, disable built-in web_search） | ChatGPT 账号照用 Codex 自带的搜索；用模型中心的型号时，关掉内置搜索、换成 bridge 给的搜索工具 |
| Antigravity | 仅非原生模型 + **「保留原生 search_web，补充中文 MCP」**（Keep native search_web, add MCP for Chinese search） | 保留它自带的搜索，另外给它一个走这一池的搜索工具，中文检索时可以用。另两档：「PreToolUse 拦截并改用统一搜索」（拦下自带搜索、要它改用这一池）、「仅使用自带 search_web」 |
| dimensio | **「模型中心统一搜索」**（Model Hub unified search）开 + **「优先使用同厂商原生搜索，失败时回退到主链」**（Provider-native first, then fall back to chain） | 当前模型的厂商在这一池里有搜索源时先用它（比如用智谱模型时先用智谱的搜索），失败再按主链顺序；关掉接管就退回 dimensio 自带的搜索 |

前三家的 **「生效范围」**（Scope）可以选「仅非原生模型」「所有模型」或「关闭」（关闭就沿用这家自己的默认）；另有 **「优先使用上游自带搜索」**（Prefer upstream native search）——默认开，上游模型自己会搜时（比如 Gemini 的 Google 搜索）先用上游的；和 **「首选搜索源」**（Preferred search source）——**「跟随全局主链」**（Follow global chain），或钉住某一家先用。

**加一个搜索源**：「添加搜索源」分两组——

- **「复用模型中心服务」**（Reuse Model Hub services）：模型中心里自带搜索、还没列进来的服务，点 **「启用」**（Enable）。
- **「专用搜索 API」**（Dedicated search APIs）：Tavily、博查、Exa、Brave Search、Serper、SearXNG、DuckDuckGo、自定义接口（任何返回 JSON 结果列表的搜索服务）。要 Key 的填 Key；SearXNG 是自托管的，默认地址指向本机 `127.0.0.1:8888`，要换成你自己那台 SearXNG 的公网地址。

**改一个搜索源**（点那一行）：**「凭据来源」**（Credential source）——**「复用模型中心 Key」**（Reuse Model Hub key）或 **「使用专用 Key」**（Use dedicated key），专用的可以挂几把，一把被拒或限流时换下一把；**「使用 Bridge 出站代理」**（Use Bridge outbound proxy）；**「语言偏好」**（Language preference）——中英通用 / 中文优先 / 英文优先 / 仅中文 / 仅英文；**「搜索模式 / 型号」**（Search mode / model）；**「立即测试」**（Test now）用已保存的配置真发一次探测查询；**「移除此搜索源」**（Remove search source）只从搜索资源里拿掉，不动模型中心里的服务和 Key。

行上可能出现的标记：**「模型中心已停用」**（Disabled in Hub）/ **「原服务已删除」**（Hub service deleted）——复用的那个服务停了或删了，这一源暂时不参与；**「需专用 Key」**（Dedicated key needed）——小米 MiMo 的 Token Plan Key（`tp-` 开头）用不了联网搜索，点 **「改用专用 Key」**（Use dedicated key）填一把按量付费的 Key（对话照旧走 Token Plan）；**「连接异常」**（Connection error）——最近一次没连通，看行上写的原因。

**试搜**：输入一个搜索词，选 **「实际搜索」**（Live search）或 **「仅预演路由」**（Dry-run routing only），可以选 **「模拟来源 agent」**（Simulated agent），也可以点选几个源假装它们失败，看回退对不对；下面列出 **「路由轨迹」**（Routing trace）和结果。实际搜索、测速都会真的调用搜索服务。

**花钱**：专用搜索 API 按各家的价格计费；复用模型厂商的搜索（Gemini、Vertex 的 Google 搜索，OpenAI 网页搜索等）花的是那家服务的钱；DuckDuckGo 免费。

## 在 Muse 上要注意

- **先放行网站，再加服务**。这台 VM 只能经 Muse 的出站代理上网，每个新网站都要用户在 Muse 的审核卡上批（卡片在输入框上方或右侧「待审核」面板）。加服务之前让 Muse 跑 `allow-sites <接口地址>`，用户批了再回网页点「识别模型」。没放行时，识别、测试和之后的对话都会一直等到超时。审核卡有「允许一次」「总是允许此站点」和拒绝几种选法，各自的后果在 `../MUSE.md` 2.0——照实告诉用户，由他自己选：只选「允许一次」的话，服务以后在后台再访问这家时还会再弹卡，没人批对话就停在「等待模型回复」。
- **「使用出站代理」要保持打开**。这个开关默认开着；它是给本机或内网模型直连用的，而这台 VM 不能直连外网，关掉后这个服务的请求发不出去。看到识别 / 测试一直连不上，顺便看一眼它是不是被关了。
- **本机模型在 Muse 上没有**。Ollama 这类跑在自己电脑上的模型，地址是本机或局域网地址，这台 VM 连不到；总览里如果出现「本机图像模型」一行，也用不了（VM 没有显卡）。
- **Key 存在哪**：加密存在这台 VM 的数据目录里（`/home/hatch/bridge-srv/model-hub/`），不回传浏览器，界面和报错里都只出现末几位。
- **key 由用户自己在网页的模型中心里填**，key 不经过聊天。`bootstrap.sh set-api-key` 在模型中心接管之后（升级或新装后第一次启动就接管了）对管理员的 dimensio 不再生效，命令输出会照实说；它仍会先访问一次这家的接口网站、把审核卡弹出来，所以放行这一步 Muse 用 `allow-sites <接口地址>` 就行（`../MUSE.md` 4.5）。用户已经把 key 发在聊天里的话，提醒他删掉那条消息。
- 成员自己的服务一律经出站代理，编辑器里没有代理开关；成员加之前同样要先请管理员让 Muse 放行那个网站。
- **搜索资源也要先放行**：每个搜索源的接口网站第一次被访问时都会弹审核卡。DuckDuckGo（`html.duckduckgo.com`）`allow-sites` 总会带上；加了专用搜索源（Tavily、博查、Exa 等）或启用了新的复用源之后，让 Muse 跑一次 `allow-sites`（不带参数会把「搜索资源」里启用着的搜索源地址算进去），或者直接 `allow-sites <接口地址>`，用户批了再点「立即测试」。没批时这一源会一直等到超时，然后换下一家。
- **搜索源的「使用 Bridge 出站代理」要打开**：国内的几家（博查、智谱、小米 MiMo、Kimi、阿里云百炼、DeepSeek）以及 SearXNG、自定义接口，这个开关默认是关的（在国内直连更快）；这台 VM 不能直连外网，关着就连不出去（已知问题 `search-sources-direct-by-default`）。打开后请求改经平台的出站代理，没放行的网站照样会弹审核卡，并没有绕开审核。添加后点进去把它打开；第一次打开时自动列出来的复用源也逐个看一眼。
- **「摘要过短时抓取正文」在 Muse 上的后果**：它会去打开搜索结果里的任意网页，这些网站事先不知道是哪些、没法提前放行——每遇到一个新网站就会在 Muse 里弹一张审核卡；没人批时这次补抓大约 4 秒后放弃，只用摘要。不想频繁弹卡就保持默认的「仅用搜索摘要」，选哪个由用户决定。「交由侧边浏览器」在这台 VM 上和「仅用搜索摘要」效果一样（没有侧边浏览器）。
- **SearXNG 的默认地址在 VM 上没有**：`127.0.0.1:8888` 指的是这台 VM 自己，上面没装 SearXNG；要用就填用户自己那台的公网地址（同样先放行）。
- **dimensio 的 MiMo 搜索 key**：dimensio 的统一接管开着时（默认），它的搜索走「搜索资源」，`set-api-key` 配的 `MIMO_SEARCH_API_KEY` 只在关掉 dimensio 接管、退回它自带的搜索时才用得上；想用 MiMo 搜索，在「搜索资源」里小米 MiMo 那一行「改用专用 Key」填按量 Key 即可。

## 从旧版本升级上来

服务器更新到带模型中心的版本后，**第一次启动会自动把老配置并进来**，不用手动搬：

- **Claude 设置里的「自定义 API」**（管理员的那些）：地址、Key、模型照原样成为模型中心的服务；原来那份只是从模型菜单里藏起来，**正在用它的老对话照常能接着聊**，不用重选模型。
- **dimensio 自己加的模型服务**：同样照搬，原件留着给老对话用，从 dimensio 的「模型服务」面板里藏掉。
- **dimensio 那几家厂商的 Key**（网页里填的、以及以前用 `set-api-key` 写的）：每家变成模型中心里的一个服务，模型只勾给 dimensio，用法不变。
- **Media Studio 的媒体服务**（地址 + Key 的那种）：原地交给模型中心管，作品和任务历史不受影响。
- 模型中心里已经有同一个服务（同一个地址、同一把 Key）时并进那一个，不会多出一张重复的卡；名字撞了的会在后面标上来路。
- 一个服务的模型超过 100 个时，先添加前 100 个，其余留在模型列表里，勾上就能加。
- **成员自己的服务不动**，还在他自己的模型中心页里。
- 改动前留了备份：数据目录 `model-hub/` 下的 `services.pre-native.bak.json`、`services.pre-unify.bak.json`。

个别没并成的（比如 Key 存储当时读不出来）下次启动会再试；期间它在总览页标着 **「未接入模型中心」**（Not in Model Hub yet），点它会问一句 **「改为共用」**（Make shared）或 **「交由模型中心管理」**（Move to Model Hub），确认后照抄成模型中心的服务并打开它。从 dimensio 交过来的那种，原来那份会从 dimensio 里删掉，正用着它的对话要重新选一次模型。

升级后发现某个模型不见了：先到模型中心看那个服务是不是停用、缺 Key，或模型没勾给对应的 agent；都对还是没有，按 `../MUSE.md` 第 8 节判断要不要报告。
