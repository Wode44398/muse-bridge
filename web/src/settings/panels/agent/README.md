# 五个分页共用的几块

分页首页的头、额度、常用、全部设置、账号详情的头、冻结、运行组件。Claude Code 是第一家用的；加一家照这里接，不改这里的组件。

## 清单里怎么写

| 要什么 | 写 |
|---|---|
| 首页的头：品牌标、名字、总开关、一行状态、额度 | `hero: 'agent'`，有账号池的加 `wet: '<家>Pool.quota'` |
| 「账号」页的头（宽屏再画一次额度，手机不画） | `hero: 'accounts'`，`wet: '<家>Pool.quotaWide'` |
| 某个账号的头：套餐、状态、每个周期一条尺寸线 | `hero: 'account'` |
| 关着、没装时不出的页和节 | 条件里加 `usable('<家>')`，在 `manifest/make.js` |
| 首页顶上「没装、没登录」的几行 | `...agentSetup('<家>', 去处, 条件?, 标签?)`，在 `manifest/make.js` |
| 常用（别的页里的几行原样再画，最多六行） | `agentCommon('<家>', ['claude.permissionMode', …])`，在 `manifest/make.js`；写键不写行 id，外壳据此取数 |
| 全部设置（只在手机画，照清单里的子页列） | `{ type: 'panel', panel: 'AgentPages', props: { page: 'agents/<家>', values: { '<页>': '<适配层.键>' } } }`，单独一节放在最后，节上不写标题：宽屏不画它，放中间会空出一截 |
| 冻结 | `{ type: 'panel', panel: 'AgentFreeze', props: { pool: '<家>Pool' }, when: [{ is: '<家>Pool.many' }] }` |
| 运行组件 | `{ type: 'panel', panel: 'AgentRuntime', props: { agent: '<家>' }, find: [{ row: '<家>Runtime.current', … }, { row: '<家>Runtime.latest', … }] }` |
| 调用策略 | `{ type: 'panel', panel: 'Dispatch', props: { agent: 'claude' \| 'dimensio' } }`；入口那一行用 `state/dispatch-row.svelte.js` 造适配层 |

账号列表、「达到用量上限时」、运行中、最近的分派都是普通的行，照 `manifest/claude.js` 的「账号」页抄，换掉键的开头。
账号列表的 `items()` 用 `state/pool.js` 的 `itemOf(账号, '某个账号那一页')`，带用量条的自动排成账号明细那张表，点一行进详情。

## 每家先登记

`families.js` 加一行：账号池由哪个适配层给（没有就不写，头里只剩名字和开关）、版本号从哪个键来。
启用、装没装、差什么由 `adapters/agents.svelte.js` 统一答，键是 `on.<家>`、`need.<家>`、`words.<家>`，不用各写一份。

## 账号池适配层要答的键

一家一个适配层，id 是「家名 + Pool」（`codexPool`），在 `settings/ext/<家>/` 里登记。`adapters/claudePool.svelte.js`、`ext/codex/pool.svelte.js`、`ext/agy/pool.svelte.js` 是现成的例子；几样数据各记各的读取成败用 `state/reads.svelte.js`。

| 键 | 值 |
|---|---|
| `accounts` | `PoolAccount[]`（定义在 `state/pool.js`）。还没读到给 `undefined`，读取失败、手上是旧数据给 `load: 'stale'` |
| `quota`、`quotaWide` | 画不画额度。没有一个账号读得到用量就是假；后一个另要宽屏 |
| `size`、`routing`、`busy` | 页名下的字：几个账号、是不是智能分派、几个任务运行中。没有就空串 |
| `list`、`count`、`many` | 列表的读取状态；个数（`text` 写「5 个」）；是不是多于一个 |
| `name`、`exists`（带 `arg`） | 某个账号的名字、还在不在 |
| `freeze`（带 `arg`） | `{ frozen, at, until }`；写 `{ frozen, forMs }`，0 是直到手动解冻。要自己写 `same()`：重读回来的解冻时刻和要的差不到两分钟就算 |

`PoolAccount` 里几样容易错的：

- `uses[].p` 是 0 到 1，没有数给 `null`，不给 0。原因写在 `note`（「无限制」）。
- 哪一项是长周期、哪一项是短周期写 `span: 'long' | 'short'`：头上的几根照它排先后，也照它对上分页扇的左右两片。按型号另算的（Fable）不写。
- 头上写的名字和表里不一样时写 `name`、`group`（Antigravity：表里「Gemini 本周」，头上组名写一次、下面写「本周」）。
- 不设限的那一项 `p` 照样是 `null`，另写 `free: true`，头上画满、写「不限」。
- 只出现在某几处的写 `on`：`['head', 'table']`、`['detail']`。
- 重置的时刻写 `at`（毫秒）：几个账号合起来时，头上写最早的那个。
- 不能用、但状态看不出来的写 `out: true`；同一个账号登记了两遍的给同一个 `key`。合起来时不重复算，和首页的扇子对得上。
- 各账号的窗口不一样长时（Codex），列取全部账号的并集，表才对得齐。
- `times` 是套餐倍数，几个账号合起来时按它加权；认不出给 0，不猜。各账号没有倍数之分的家（Codex）全给 1。
- `st` 只有四种：`running` 使用中、`asleep` 备用、`suspended` 已冻结、`error` 用不了。
- `todo` 只放要人处理的，或说得出几点恢复的；`go` 是清单里的去处写法（弹层、页、网址），没有动作就不写 `act`。

周期（`uses` 的 `id` 与 `label`）由各家自己定。头上、账号明细、某个账号的头写的都是**还剩多少**；适配层里的 `p` 仍是用了几成，由 `state/pool.js` 换算。

## 成员自己的账号

成员能登录自己账号的那几家（Claude Code、Codex、Antigravity），账号页还是上面这一套，数从 `state/own-pool.svelte.js` 来：

- `createOwnPool('<家>', { page, sheet, usesOf, planOf, blockOf, again?, more? })` 造一份，键和服主的账号池相同，另有 `own`、`held`、`closed`、`source` 这几格（含义写在那个文件的头上）。
- 适配层里按身份分流：成员的读、写、动作都交给它，管理员那边给这几格固定的「没有」。样板是 `ext/codex/pool.svelte.js` 的 `mine()`。
- 清单里成员才有的节照 `manifest/codex.js` 的 `kept`、`some` 写条件；两边一样的行不写两遍。
- 登录弹层用 `panels/agent/OwnSignIn.svelte`，各家只给名字、哪几种方式、说明；流程里带 `code` 的是「给验证码去官方页面输入」，不带的是「把授权码贴回来」。
- 一家有几种账号、各归一个开关时（Codex 的 ChatGPT 登录与 API Key），`more` 里另给 `canAdd`、`editable`、`closed`：被停用的那种只剩移除。
