# Muse Bridge — 给编码 agent 的说明

这个仓库是 Muse Bridge：在 Muse（muse.ai）的 agent VM 上一键部署的 Claude Code / dimensio 网页工作台。
用户侧的说明见 `README.md`；Muse 部署时读的说明书是 `deploy/muse/MUSE.md`。

## 结构：bridge 公开版 + Muse 专属目录

代码主体就是 **bridge 公开版**，用 `deploy/muse/sync/sync-from-bridge.mjs` 从公开版的导出树整体同步过来
（上一次同步的 bridge 提交记在 `deploy/muse/sync/LAST_SYNC`）：

- `src/`（服务端，Node 24 ESM，零构建）、`web/`（前端，Vite + Svelte 5，产物进 `public/app/`）、
  `harness/` 与 `modules/dimensio/`（dimensio）、`scripts/`、`docs/` 等，**一律以 bridge 公开版为准**。
  不要在这里改它们：下次同步会整体覆盖。要改就改 bridge 本体，再同步过来。
- Muse 专属、同步时原样保留的只有脚本里 `KEEP` 列出的位置：
  - `deploy/muse/`：
    - `bootstrap.sh`（Muse 上的一键部署与运维入口）、`install.sh`（装机）、`ops/`（隧道、看门狗等运维件模板）；
    - `plugin/`（Muse 插件：设置里「插件 › 安卓 App」面板、apk 下载（App 用的是 bridge 的安卓 App）、旧版 Muse App 的换装提示、项目手册的「Muse 部署」一章）；
    - `feedback/`（`bootstrap.sh report` 与看门狗用的问题报告：白名单收集、脱敏、出草稿、发送、补发、自动上报）；
    - `sync/`（同步脚本）；
    - `MUSE.md`（给 Muse 看的部署运维说明书）、`guide/`（使用说明书：Muse 回答「怎么用」、带用户上手的依据）、
      `known-issues.json`（已知问题，随更新频道下发）、`NOTES.md`（Muse VM 平台笔记）、`test/`；
  - `feedback-worker/`：反馈中继（Cloudflare Worker，以 GitHub App 身份开 Issue），和 `deploy/muse/feedback/` 共用格式与脱敏代码，改那边要两边都测；
  - `.github/`、`README*.md`、`LICENSE`、`AGENTS.md`、`CLAUDE.md`。
- 同步时还会剔除公开版里 Muse 不带的部分（脚本里的 `DROP`：Windows 客户端源码、bridge 的离线 apk 工程、Docker 件等）。Vertex 扩展随代码带着（默认关）。

## Muse 和 bridge 的差别只经声明表达

不改公开版的代码，而是由 `deploy/muse/bootstrap.sh` 的 `apply_bridge_declarations` 在装机 / 更新时写：

- `config.json` 的 `distro`：品牌 Muse Bridge、没选过语言时跟浏览器、反馈的真实去向 `feedback`（公开 GitHub Issue，`public: true`：
  网页表单和 `feedback.*` 操作据此说清去向并提醒公开、图片不公开）；顺手删掉早期写的 `edition` 对象；
- `config.json` 的 `feedbackRelay`：bridge 的反馈推送发到 Muse 的反馈中继（`feedback-worker/`），带 `distro: "muse"`，中继转成本仓库的 Issue；
  推送开关 `feedbackUpstream` 不写（默认关，管理员在网页里自己开）；
- 服务单元的环境变量：`BRIDGE_AUDIENCE_HINT`（控制台的多人开关只读，提示在 Muse 里说）、`BRIDGE_PROXY_FORCED`（模型服务一律走出站代理）、
  `BRIDGE_MODULES_HIDE`（没选的可选 agent：codex / agy）、选了 Codex 时 `BRIDGE_CODEX_CLI_SOURCES`（运行组件先走 GitHub）、第一次带上 Media Studio 时写 `agents.studio=false`（stamp `ops/vertex-offered`；早期写的 `agents.gemini` 服务端读的时候换成 studio）、`DIMENSIO_BROWSER=off`、`BRIDGE_MEMBER_BOX=0`（VM 起不了成员沙箱）、`BRIDGE_UPDATE_HINT`、小内存旋钮等；
- `plugins.json`：登记 Muse 插件，第一次对齐时关掉 VM 上用不了的内置功能（phone-control、phone-files、browser、edge、keep-awake）；
- Muse 插件 `deploy/muse/plugin/`。

需要新的差别时，优先在 bridge 本体里加一个声明（环境变量 / config 字段 / 插件接口），再在 `bootstrap.sh` 里写它，不要 fork 公开版的代码。

## 约定

- **改了界面（bridge 同步带来的也算），同一个提交里改 `deploy/muse/guide/` 对应的章节**；界面名字用 **「中文」**（English）写，
  `deploy/muse/test/guide.test.mjs` 会核对中文在前端源码里、英文在英文字典里（Muse 插件页的文案在 `deploy/muse/plugin/web/`，英文在页面脚本的 `EN` 对象里，也算），
  写到的「设置 → …」要对得上现行设置清单（`web/src/settings/manifest/`，查法见 `deploy/muse/test/settings-paths.mjs`），清单里每个顶层页，设置那一章都要讲到。说明书只写这台 Muse 上真有的东西。
- Muse 上的 agent 是 `claude` 与 `dimensio`；bridge 的 Media Studio 扩展（`modules/studio/`，接替了 Gemini · Vertex，Gemini 对话已下线）带着但默认关（管理员在「功能扩展」里打开、在「设置 → 模型中心」接模型）；Antigravity（`agy`）和 Codex（`codex`）是可选 agent，默认不装、实验性，安装时 `--agents …,agy,codex` 才带（`install.sh` 对没选的写 `BRIDGE_MODULES_SKIP`）。
- 模型服务统一在 bridge 的模型中心（数据目录 `model-hub/`）。模型中心接管 dimensio 自带适配的厂商之后，管理员的 dimensio 不再读 `dimensio/.env` 里的厂商 key，所以 `bootstrap.sh set-api-key` 只对 `MIMO_SEARCH_API_KEY` 还起作用，其余会照实提示去网页模型中心里填；`allow-sites` 不带参数时会把模型中心里启用着的服务地址一并算进去。
- 部署目标是 Linux 服务端形态，数据目录与程序目录分开（`BRIDGE_DATA_ROOT`）。
- Muse VM 的限制（只能经 HTTP CONNECT 代理出站、`/etc` 重启不保留、没有浏览器沙箱、不能跑 Docker）都包在 `deploy/muse/bootstrap.sh` 里；
  通用修复去 bridge 本体做，不要写进 Muse 专用脚本。
- 在 Linux 上执行的脚本和单元文件必须是 LF（见 `.gitattributes`）。
- 文档、注释、提交信息用中文；不要在代码、注释或测试里写任何个人信息（真实姓名、邮箱、个人路径、私有域名、账号）。
- `MUSE.md`、`guide/`、脚本打印给 Muse 看的话（结果块、hook 的 prompt）要经得起 Muse 的安全检查：照实说明会做什么、访问哪些网站、各选项的后果，
  选择留给用户；不要劝用户选「总是允许此站点」这类放宽权限的选项，不要写「给你自己看的」「不用告诉用户」这种像对用户隐瞒的话
  （v0.3.0 因此被新装的 Muse 拒装，Issue #7）。
- 问题报告只收 `deploy/muse/feedback/schema.mjs` 白名单里的字段；要往报告里加东西，先加进白名单并想清楚它会不会带出隐私（报告是公开的 GitHub Issue）。
  网页里 bridge 自带的「提交反馈」和 Claude 诊断上报（`feedback.*`）先落在服务器本地（数据目录 `feedback/`）；管理员开了推送、提交人同意时，
  经 bridge 的推送通道发到中继的 `/v1/cb/report`，中继按 `distro: "muse"` 转成 Muse 的报告（`feedback-worker/src/cb-muse.mjs`），
  再走同一套白名单、脱敏、限流、建 Issue；图片不进 Issue。Muse 自己的报告工具的数据在 `muse-feedback/`，两边不共用目录。

## 界面多语言（简体中文 / English）

界面文字的写法（`t('中文原文')` + 英文分区字典、`tr()`、`i18n-check.mjs`）见 `web/src/i18n/GUIDE.md`，那是 bridge 公开版的规矩，改前端去 bridge 本体改。
Muse 自己的界面只有插件面板 `deploy/muse/plugin/web/index.html`：中文写在页面里，英文写在同一页脚本的 `EN` 对象里，两份一起改。
默认语言跟浏览器；设置 → 通用 → 语言 可以切换。

## 测试

```bash
node --test deploy/muse/test/guide.test.mjs                 # 使用说明书的静态检查（界面名字、设置分区、子命令、链接；发版前必过）
node deploy/muse/test/guide-qa/run.mjs                      # 说明书问答测试（用本机 claude -p，发版前跑一次）
node --test deploy/muse/feedback/*.test.mjs                 # Muse 的问题报告
bash deploy/muse/test/muse-env.test.sh                      # 回写 muse.env 时保留自有服务和 cloudflared 路径（ops/muse-env-lib.sh）
npm --prefix feedback-worker test                           # 反馈中继（不联网）
node web/scripts/i18n-check.mjs                             # 同步后核对字典（bridge 自带）
node deploy/muse/sync/sync-from-bridge.mjs --from <公开版导出树> --check   # 看一次同步会动哪些文件
```

服务端、前端、dimensio 的测试（`src/` 下的各个 `.test.mjs`、`harness/`、`web/`）随 bridge 公开版一起来，改动和测试都在 bridge 本体里做。
