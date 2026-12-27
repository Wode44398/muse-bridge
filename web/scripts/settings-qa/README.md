# 设置页拨测（settings-qa）

实例由 `../preview-qa/dev.mjs` 起，两种：免鉴权的（`start`）看管理员那一面，要登录的（`start --auth`）看成员、完全信任、未登录和登录过程。用法与隔离规矩见 `../preview-qa/README.md`。

```bash
node web/scripts/settings-qa/env-check.mjs          # 环境自检，约 10 秒：起两个实例、走登录与配对、核对本机 Antigravity 没被碰到，跑完收掉
node web/scripts/settings-qa/env-check.mjs --keep   # 跑完留着实例，接着在浏览器里看
```

改了 `../preview-qa` 里起实例的脚本，跑一遍自检。

## 逐页拨测：run.mjs

```bash
node web/scripts/settings-qa/run.mjs --pages device/notify,device/general      # 不写 --pages 就是全部搬完的页；这几档里条件都不满足的（只在托管实例里有的）记成跳过、列在汇总里
node web/scripts/settings-qa/run.mjs --pages <页> --profiles phone,web --why   # 只跑两档，并写出没出的行差哪一条条件
node web/scripts/settings-qa/run.mjs --pages <页> --look --lang en --profiles web   # 只看画面，不改；--theme dark 看深色
node web/scripts/settings-qa/run.mjs --pages <页> --as member                  # 换身份，用带登录的实例
node web/scripts/settings-qa/run.mjs --selftest                                # 改了这个脚本以后跑：样例页里一页全对、一页故意接错，看它分不分得出来
```

没有在跑的实例就自己起、跑完收掉；已经起着的接着用。一档一个无头浏览器，挨个开。缺省四档：手机网页、安卓 App（桥是桩）、电脑网页、桌面客户端（`?dmock`），另有 `wide` 宽屏触屏。两页四档约四分钟，单跑一档约一分钟。写入记录（每行发了什么、写了哪个本机键）和截图在 `%TEMP%\bridge-preview-qa\settings-runs\`。

一页做三件事：

1. **对照**：先把管着别的行的开关都打开，再比清单此刻该出的行和画面上的行，多一行、少一行、次序不对都算失败，列表比到每一项；值没读到（读取失败、一直在加载）单独报。有标签的页逐个标签比。顺带看有没有溢出、标签被裁、控制台报错。
2. **真写**：只存本机的行和清单里写了 `qa: 'write'` 的行，在界面上改掉，看写到哪（本机存储写到整块 JSON 里的哪个字段），刷新整页再读，再改回去；要确认的先验取消不改，改回来也要问的照样答。列表里每一项的开关逐个拨。改一项时同一页别的项跟着变，算接错了键：读和写接到同一个错键上时，那一项自己看着全对，只有这里看得出来。
3. **夹具**：其余的行，写请求拦下来不发，核对地址和内容。该发什么写在 `fixtures/` 的 `writes`；没写会失败，并把实际发的打出来，核对过抄进去。本来就会联动的几项写进 `linked`。

一行拨不动只算它一次失败，整页重来接着测下一行。

不管的有：`qa: 'skip'` 的、动作、小动作（节标题旁、行尾、列表里的）、整表保存的行。都列在汇总里，要人点一遍。条件写反了而快照又被一起重写的，对照看不出来，要看 `--why`。

**夹具**：`fixtures/<批次>-<名字>.json`，写法见 `lib/fixtures.mjs` 开头。字段不许照代码手写，先录：

```bash
node web/scripts/settings-qa/run.mjs record --paths api/admin/service,api/admin/ping --pages server/health --to b10-health [--url http://127.0.0.1:端口]
```

只留字段名和类型，内容自己填中性的假数据；`fixtures.test.mjs` 核对两者对不对得上。地址要登录时把令牌放进环境变量 `SETTINGS_QA_TOKEN`。`/api/harness/*` 不许录。

## 外壳演练：shell.mjs

```bash
node web/scripts/settings-qa/shell.mjs --list               # 有哪些条
node web/scripts/settings-qa/shell.mjs --only push,edge     # 按前缀挑，写完一处改动先跑相关的
```

推入与返回、左缘手势、Esc、搜索、直达、新旧来回切、跨过 700 宽、没搬的页三条路、旧外壳认新地址、断线、写操作的五种结果、重启、各种身份。改了 `settings/` 根下、`shell/`、`web/src/look/` 里它用到的控件就跑。全跑约十分钟，分几次用 `--only` 跑。搬完一批以后「没搬的页」会自己变少，不用改。

两个脚本都从 `window.__settingsQa` 取东西（`web/src/settings/dev/qa.js`，只在开发构建里有）。

## 桌面客户端才有的设置

实例地址后面加 `?dmock`，装一只假的桌面客户端桥（只在开发构建里，`web/src/settings/dev/`），整个界面就按桌面客户端来：

| 地址 | 是什么 |
|---|---|
| `?dmock` | 新客户端，服务器装在这台电脑上 |
| `?dmock=remote` | 连着别处的服务器 |
| `?dmock=attach` | 连着本机工程的形态，没有软件更新与开机自启 |
| `?dmock=down` | 本机服务器停着 |
| `?dmock=control` | 「让 agent 操作此电脑」在「操作」档 |
| `?dmock=old` | 旧客户端，能力全去掉 |
| `?dmock=-desktop.updates` | 只去掉一项，名字见 `mockBridge.js` 的 `CLIENT_CAPS` |

几个词可以用逗号连着写。控制台里 `__dmock.calls` 是记下的写操作，`__dmock.push('updates', { state: 'ready' })` 模拟客户端那边自己变了。只看旧的桌面设置页、不进主界面用 `?dsettings&dmock`。

## 新设置外壳

| 地址 | 是什么 |
|---|---|
| `?settings=new`、`?settings=old` | 这一次用哪套外壳，不存下来 |
| `?settings-window` | 新外壳单开，不进主界面；可以再加 `&dmock` |
| `?settings-window&sampler` | 多一页「样例」：每种行、写操作的每种结果（保存中、被拒绝、仍在处理、尚未核实）、加载中、读取失败、空、旧数据、整表保存，数据都是假的 |

- 改过源码以后，浏览器控制台里 `import('/src/settings/…')` 拿到的可能是另一份模块（vite 热更新会给地址加 `?t=`），状态对不上。用脚本查状态之前先重起实例。
- 清单写错了键、少了适配层，开发构建在控制台报 `[设置清单] …`。
