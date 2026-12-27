# 在 Linux 上部署 bridge 服务端（无界面）

适用于 Linux VPS、家里常开的 Linux 机器、自己的 Linux 电脑。一键脚本 `scripts/server/install.sh` 把服务端装成 systemd 服务：开机就跑、崩了自动拉起，「服务器管理 › 运行与网络」能重启、能一键更新。

- 支持：Debian 12 / Ubuntu 22.04 及以上（apt + systemd），x86_64 与 arm64。其它发行版用 Docker（[deploy-docker.md](deploy-docker.md)），或照第 9 节手动装。
- 机器配置：2 核 4G 起步；磁盘留 10 GB 以上（依赖、前端构建、Claude 会话记录）。安装脚本默认在本机构建前端，内存 2 GB 以下的机器构建不动：先加虚拟内存，前端在别处构建好传上来（第 12 节第 0 步）。
- 网络：要能连上 GitHub、npm 源与 Anthropic。出站只能走代理的，先 `export HTTPS_PROXY=http://代理:端口` 再跑脚本，代理会一并写进服务环境。

## 1. 两种装法

同一个脚本，按你用不用 `sudo` 自动选：

| | 系统服务（`sudo bash install.sh`） | 用户服务（`bash install.sh`，不带 sudo） |
|---|---|---|
| 适合 | VPS、专用服务器 | 自己的 Linux 电脑、家里的机器 |
| 以谁的身份跑 | 新建的系统用户 `bridge` | 你自己 |
| agent 能碰的文件 | 只有数据目录里的工作空间 | 你的文件、你的 Claude 登录（`~/.claude`） |
| 数据目录 | `/var/lib/bridge` | `~/.local/share/bridge/data` |
| 程序目录（脚本自己克隆时） | `/opt/bridge` | `~/.local/share/bridge/app` |
| 服务单元 | `/etc/systemd/system/bridge.service` | `~/.config/systemd/user/bridge.service` + `loginctl enable-linger`（不登录也跑） |
| 运维命令 | `sudo bridgectl …` | `bridgectl …`（在 `~/.local/bin`） |
| 默认监听 | `127.0.0.1`（对外走隧道 / 反代；装时会问要不要局域网直连） | 有图形界面：所有网卡（家里同一个 Wi-Fi 的手机直连）；没有：`127.0.0.1` |

用户服务要在你自己的登录会话里装（直接 ssh 登录这个用户，别用 `sudo -u` / `su`）；缺的系统包会用 `sudo` 装，届时问一次密码。

## 2. 安装

手上没有源码也行——脚本会先把公开仓库克隆下来，再用克隆里同一版本的脚本接着装：

```bash
curl -fsSL https://raw.githubusercontent.com/Wode44398/bridge/main/scripts/server/install.sh | sudo bash
```

已经克隆了（别放在 `/root` 底下，服务用户读不到）：

```bash
git clone https://github.com/Wode44398/bridge.git /opt/bridge
sudo bash /opt/bridge/scripts/server/install.sh
```

第一次安装会在终端里问两件事（`-y` 不问，按默认值）：

1. **这台服务器给谁用**：只给我自己（默认）/ 也给别人用。也可以直接给 `--solo` / `--shared`。
2. **手机怎么连**（系统服务）：只走公网隧道或反向代理（默认，VPS 选这个）/ 同一个 Wi-Fi 里直连（家里的机器选这个）。也可以直接给 `--local-only` / `--lan`。

装完会打印：

- **访问令牌**：只显示这一次（`config.json` 里只存它的哈希），请当场存好。它就是管理员身份，别外传。
- **访问信息**：本机 / 局域网 / 公网地址（同 `bridgectl access`）。
- **配对二维码**：手机 App 首屏点「扫码登录」扫它，就以管理员身份连上，不用抄地址和令牌；没装 App 用系统相机扫，直接在浏览器里打开。码 3 分钟内有效、只能用一次；`Ctrl+C` 跳过，以后随时 `sudo bridgectl pair` 再出一张。只听本机、又没开公网访问（VPS 选默认、也没给 `--quick-tunnel` / `--tunnel-token`）时手机连不上，脚本不出码，改为列出先做什么（加 `--quick-tunnel` 或 `--lan` 重跑，或经 `ssh -L` 登录后开公网访问）。

常用选项（`--help` 看全部）：

| 选项 | 作用 |
|---|---|
| `--solo` / `--shared` | 给谁用。重跑时不给就保持原样 |
| `--lan` / `--local-only` | 监听所有网卡 / 只听本机。重跑时不给就沿用上次的 |
| `--port N` | 端口（默认 8787） |
| `--quick-tunnel` | 公网访问用临时地址（trycloudflare，免注册；每次重启地址会变） |
| `--tunnel-token T` | 公网访问用 Cloudflare 命名隧道（地址固定，服务端自己托管 cloudflared） |
| `--claude-token T` | Claude 订阅令牌（`claude setup-token` 生成）；也可以装好后在「设置 › Claude › 订阅账号池」里加 |
| `--data DIR` / `--dir DIR` | 数据目录 / 克隆到哪 |
| `--repo URL` / `--ref REF` | 从哪个仓库、哪个分支或标签克隆（也可用环境变量 `BRIDGE_REPO` / `BRIDGE_REF`） |
| `--no-browser` | 不装浏览器（agent 的浏览器工具、网页截图用不了） |
| `--no-member-box` | 第一次安装时不启用成员沙箱（默认启用，见第 5 节） |
| `--no-build` | 不在本机构建前端，用已经放好的（内存小的机器，做法见第 12 节第 0 步） |
| `--no-pair` | 装完不出配对二维码 |
| `--no-feedback-relay` | 不带官方反馈中继地址，反馈只存在这台服务器。默认带上，但转发开关是关的（见 [COMPLIANCE.md](COMPLIANCE.md)）；从别的仓库克隆的一律不带。要恢复：删掉程序目录的 `bridge-build.json` 再重跑脚本 |
| `-y` | 不问任何问题 |

脚本可以重复执行：已有的数据、令牌、账号一概不动，只补齐依赖、重建前端、刷新服务单元与 `bridgectl`。

## 3. 连上它

- **手机**：`sudo bridgectl pair`，App 首屏「扫码登录」。没有相机就在 App 里填服务器地址和 8 位配对码。
- **浏览器**：打开 `bridgectl access` 列出的地址，选「用访问令牌登录」。服务器只听本机时，从自己电脑上用 `ssh -L 8787:127.0.0.1:8787 你的服务器` 转过来，再开 `http://127.0.0.1:8787`。
- **从外网**：登录后在「服务器管理 › 运行与网络 › 公网访问」（桌面客户端：设置 › 连接与更新 › 服务器管理；手机和浏览器：设置 › 服务器管理）里选临时地址、Cloudflare 隧道或自己的域名；反向代理要保留 `Host`、写上访客来源头（`X-Forwarded-For`、`X-Forwarded-Proto`），Nginx 与 Caddy 的写法见 README「从外网访问」。
- **手机 App 安装包**：手机浏览器打开 `<你的地址>/download/android`。

`config.json` 里只存了令牌哈希也不影响配对：`bridgectl pair` 在服务器本机用主机密钥（`config.json` 的 `remotePcSecret`，只对本机回环有效）出码。要以访问令牌出码时用 `sudo bridgectl pair --token-stdin`，粘贴令牌后按 `Ctrl+D`。

没开公网访问、手机在同一个 Wi-Fi 里直连时，码里放的是服务器的局域网地址（要先 `--lan`）；想指定别的地址就加 `--origin=http://<地址>:<端口>`。服务只听本机、又没开公网访问时，手机扫了也连不上：`pair` 照样打出票面（App 里手填地址 + 配对码 3 分钟内仍可用），写明「手机连不上」和怎么改，然后直接退出、不占着终端干等；确实有别的路能连上（比如自己知道的地址），加 `--force-wait` 让它照样等手机。

## 4. bridgectl

| 命令 | 作用 |
|---|---|
| `access` | 部署形态、给谁用、本机 / 局域网 / 公网地址、令牌与配对的取法 |
| `pair [--once] [--json]` | 终端里出配对二维码 + 8 位配对码，等到手机连上（`--ascii` 终端不认方块字；`--invert` 浅色背景的终端；码里的地址手机连不上时只打印改法就退出，`--force-wait` 照等） |
| `show-token` | 打印访问令牌（只存哈希时没有明文可打） |
| `token` | 换一个新的访问令牌（旧的作废、管理员登录全部下线；`sudo bridgectl restart` 后生效）。沿用现在的存法：install.sh 装的只存哈希，换完仍只存哈希、明文只显示这一次；`--plain` / `--hash` 显式改存法 |
| `invite [--days=N]` / `users` | 普通档邀请码（默认 7 天有效）/ 账号列表（要先打开「多用户模式」）。这两条要访问令牌：`config.json` 只存哈希时加 `--token-stdin`，粘贴令牌后按 `Ctrl+D` |
| `invite full --ack` | 完全信任档的邀请码：有命令行，等同管理员（能读到服务器上所有人的数据和全部凭据；开了成员沙箱的不在此列，见第 5 节），所以要加 `--ack` 表示知道这一点 |
| `status` / `logs` / `restart` / `stop` / `start` | 服务状态、跟日志、起停 |
| `update [--no-restart]` | 拉新代码、装依赖、重建前端，有新代码再重启（`--no-restart`：之后在「服务器管理 › 运行与网络」点「空闲时重启」，不打断在跑的对话） |

`bridgectl` 以服务用户的身份、带着服务的数据目录与端口去跑 `src/cli.mjs`；在源码目录里也可以直接 `BRIDGE_DATA_ROOT=<数据目录> node src/cli.mjs <命令>`。

**权限边界（系统服务）**：程序目录 `/opt/bridge` 归服务用户 `bridge`，agent（管理员的免确认会话、完全信任档用户的命令行）就以 `bridge` 的身份跑，改得动程序目录里的任何文件。所以 `sudo bridgectl`（它本身归 root，在 `/usr/local/bin`）从不以 root 执行程序目录里的代码：`access` / `pair` / `help` 这些都 `runuser` 到 `bridge` 去跑，`update` 也是以 `bridge` 拉代码、装依赖、构建，root 只做最后的 `systemctl restart`。反过来，**别**再 `sudo bash /opt/bridge/scripts/server/update.sh`——那是 root 直接执行一份 `bridge` 改得动的脚本。重跑 `install.sh` 同理要 root 执行程序目录里的脚本：重跑前先 `sudo -u bridge git -C /opt/bridge status` 看一眼有没有不认识的改动（或者删掉程序目录、用 `curl … | sudo bash` 重新克隆，数据目录不受影响）。

## 5. 给谁用：只给我自己 / 也给别人用

- **只给我自己**：只有管理员（访问令牌、扫码配对过的设备）和「服务账号」能登录；注册与邀请码关着。
- **也给别人用**：打开注册与邀请码，在「服务器管理 › 用户」发邀请码或直接建号，每个账号有自己的目录与对话，互相看不到。使用者需自行遵守所用服务的条款。
  - 你配的是 Anthropic API Key（`ANTHROPIC_API_KEY`）：成员直接共用。模型服务要先标为「与成员共享」，成员才看得到。
  - 你配的是 Claude 订阅：新装的服务器默认不给成员用，Anthropic 的条款规定个人订阅只限本人使用。要给的话，由你打开「允许成员使用服务器的 Claude 订阅」（设置 › 服务器 › 成员 › 注册与默认额度；旧版设置在「服务器管理 › 额度与注册」）。升级前就有成员的服务器保持原样，这个开关是开着的。
  - 你给 Codex 登录了 ChatGPT：规则同上，开关是同一页的「允许成员使用服务器的 ChatGPT 订阅」。OpenAI 不允许把 ChatGPT 登录用于商业或托管服务（[官方说明](https://developers.openai.com/codex/app-server)）。Codex 号池里共享的 OpenAI API Key 不受这个开关影响。
  - 你给 Antigravity 登录了 Google 账号，或往它的号池里加了号：规则同上，开关是同一页的「允许成员使用服务器的 Antigravity 账号」。Google 的条款不允许把个人额度分给多个用户。开着成员沙箱时这个开关不起作用，成员只能用自己的账号。

安装时选的会写进 `config.json` 的 `"features": { "multiUser": true | false }`，之后在「服务器管理 › 用户」的「多用户模式」随时改（改完重启生效）。

### 成员沙箱：把成员之间、成员与服务器隔开

默认的隔离只在 bridge 自己的接口和工具上：完全信任档有命令行，和服务跑在同一个系统用户下，读得到服务器上所有人的数据和全部凭据。打开成员沙箱后，每个成员的全部进程（对话、终端、浏览器、git、转码、解压）都在他自己的沙箱里跑，只看得到自己的目录、自己的进程和自己的网络，连不上本机端口、内网网段和云服务商的元数据地址。成员要登录自己的 Claude、ChatGPT 或 Google 账号，必须先打开它；打开以后默认就能登录，不用再逐项放行。

这套隔离只由作者自己的用例和假上游验过，没有请人独立攻击过。Claude 与 dimensio 另在真服务器的沙箱里走过正常使用，接的是假的模型服务；成员的真账号还没在上面试过。

底层是 bubblewrap（文件与进程）和 pasta（网络），服务照旧以普通用户运行，不按人建系统用户。要求：Linux；服务不以 root 运行；系统源里有 `bubblewrap` 与 `passt`（Debian 12、Ubuntu 23.04 起；Ubuntu 22.04 没有 `passt`，用不了；Docker 部署目前也用不了）。每个在用的成员多占约 30 MB 内存，空闲几分钟后收回；各家 agent 自己的进程另算（第 12 节第 0 步）。

**第一次用安装脚本装的，默认就启用**（系统服务，或带 `--shared` 的用户服务）：脚本装上这两个包，需要时加下面那条 AppArmor 规则，以服务用户的身份跑一遍和服务端相同的自检，通过才写进 `config.json`，并在最后写明自检结果。只给自己用时它不起作用，等开放给其他用户后生效。用不了的（Ubuntu 22.04、限制命名空间或没有 `/dev/net/tun` 的容器型 VPS、以 root 运行的）会写明原因并保持关着。Codex 与 Antigravity 随之默认向成员开放，所在地区不支持的要在「设置 › 服务器 › 成员」里关掉。不想要就带 `--no-member-box`。

重跑脚本、更新都不改已有服务器的这个设置。以前装的、手动部署的要自己打开，先照着做一次：

```bash
sudo apt install bubblewrap passt

# 只有 Ubuntu 23.10 及以上需要：系统默认禁止普通用户创建命名空间，给 bwrap 这一个程序放行。
# 先看两样：第一条输出 1、第二条没有输出，才需要加规则（后来的版本自带 bwrap 的规则）
sysctl kernel.apparmor_restrict_unprivileged_userns
ls /etc/apparmor.d | grep -i bwrap
sudo tee /etc/apparmor.d/bridge-bwrap >/dev/null <<'RULE'
abi <abi/4.0>,
include <tunables/global>
profile bridge-bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
}
RULE
sudo apparmor_parser -r /etc/apparmor.d/bridge-bwrap
```

然后在「设置 › 服务器 › 成员」打开「成员沙箱」，重启服务器。新服务器给别人用之前，照第 12 节的清单从头走一遍。

打开以后，「沙箱状态」写着自检结果：每次启动和每 6 小时，服务端会在沙箱里真去读一个外面的文件、找一个外面的进程、连一个外面的端口，三样都失败才算「运行正常」。自检不过时成员的进程一律不启动，原因写在状态下面，不会退回到不隔离地跑。

- 打开后，成员的命令行看不到自己目录以外的东西。装在 `/usr` 以外的工具（例如 `/opt/node`）要给成员用，把目录写进 `config.json`：`"memberBox": { "enabled": true, "readOnly": ["/opt/node"] }`。要让成员连得上内网，加 `"lan": true`（元数据地址始终封着）。
- Linux 服务器上新建的成员默认五家都有：Claude、Media Studio、Codex、Antigravity、dimensio，不想给谁就在他的「可用分页」里关掉。没有沙箱时，Codex 与 Antigravity 只有完全信任档用得上。以前建的成员保持原样，dimensio 仍要逐人勾选。
- 在设置里启用沙箱时，Codex 与 Antigravity 会一并放开；早先就开着沙箱、没放开过的服务器升级后保持关着（停用再启用沙箱时会一并放开，不要的话在重启前关掉），用 `BRIDGE_MEMBER_BOX=1` 或直接改 `config.json` 启用的也不会自动放开，要用就手动打开。Antigravity 登录后的对话还没在正式服务器上走通过，给真实成员用之前先照第 12 节用测试成员走一遍。两家各有一个开关，在「设置 › 服务器 › 成员」的「成员沙箱」下面：「向成员开放 Codex」「向成员开放 Antigravity」，改完重启服务器生效；对应 `config.json` 的 `memberBox.agents`（放开的写在里面），直接改文件也行。放开以后成员默认就有这一页，普通档也有，不用逐人勾选；不想给谁，就在他的页面里关掉，正在跑的当场停下。没放开时，成员的页面写着「尚未在成员沙箱中开放」。管理员自己不受影响。
- 成员的 Codex：每个在用的账号一个进程，在他自己的沙箱里，空闲后收回。用服务器共享的账号时，沙箱里只有占位凭据，真凭据由服务端在转发时换上；对话进行期间，成员的命令行也能拿占位凭据去用这个账号，用量照样记在他名下、受他的额度限制。Codex 自带的命令沙箱在成员沙箱里建不起来，所以命令能动他自己的整个目录，出不了成员沙箱。
- 成员的 Antigravity：每个在用的账号一个官方程序的进程，只能用成员自己的账号（他的 Google 账号，或他自己的 Gemini API Key）。服务器的 Google 账号给不了：那要由服务端改写每个请求，Google 的条款不允许。模型中心接给 Antigravity 的外接模型在沙箱里也用不了，原因相同。
- 成员登录自己的账号有四个开关，都在「设置 › 服务器 › 成员 › 注册与默认额度」，默认都开着：「允许成员登录自己的 Claude 账号」「允许成员登录自己的 ChatGPT 账号」「允许成员登录自己的 Google 账号」「允许成员使用自己的 API Key」。前三个只在沙箱正常运行时起作用。请先看过各家的条款，不允许你这样用的就关掉那一个：Anthropic 的条款写着第三方不得收集或保存用户的登录凭据，OpenAI 不允许把 ChatGPT 登录用于商业或托管服务。关掉时正在用的对话停下，已登录的账号留着、但取不出来，重新打开就恢复。以前关过的，升级后保持关着。
- 打开后，成员在「设置 › 模型中心」有自己的一份，可以填自己的 API Key 给 Claude 和 Media Studio 用（开放了 Codex、dimensio 的话也能给它们用）。没开沙箱时成员只能在 Claude 与 Media Studio 各自的页面里填：那时完全信任档的成员有命令行，读得到服务器上的文件，包括别人加密存着的 Key 和解密用的钥匙。
- 关掉沙箱时，成员自己登录的账号、存在自己模型中心里的 Key 会一并删除。Antigravity 的对话会搬回原来的地方，照样能看、能接着聊；沙箱开着期间的 Codex 对话还能看到文字，要接着聊得重新打开沙箱。
- 环境变量 `BRIDGE_MEMBER_BOX=1|0` 压过设置里的开关。只有管理员一个人用的部署，这一节不起作用。
- 不用了：先在设置里停用成员沙箱并重启，再 `sudo apparmor_parser -R /etc/apparmor.d/bridge-bwrap && sudo rm /etc/apparmor.d/bridge-bwrap`（加过这条规则的话），最后 `sudo apt remove bubblewrap passt`。

## 6. 部署形态与默认值

服务端的几项默认值按**部署形态**定，而不是按操作系统（`src/config/deploy-profile.mjs`）：

| | 本机桌面 `desktop` | 无界面服务器 `server` | Docker `docker` |
|---|---|---|---|
| 怎么认出来 | 桌面客户端托管、Windows / macOS 上源码直跑、有图形界面的 Linux | systemd / Windows 计划任务启动器 / pm2 托管、没有图形界面的 Linux | 容器（镜像里写死） |
| 给谁用 | 只给我自己 | 只给我自己 | 只给我自己 |
| 监听地址 | 所有网卡 | `127.0.0.1` | 所有网卡（对外由端口映射决定） |
| Claude in Chrome | 开（仅 Windows） | 关 | 关 |
| 保持唤醒（有轮在跑时不让机器空闲睡眠） | Windows：系统唤醒请求；Linux：`systemd-inhibit` | Linux：`systemd-inhibit`（没有它就不做） | 不做 |
| 启动日志 | 简短 | 打印访问地址、令牌与配对的取法 | 同左 |

保持唤醒用的是 logind 的睡眠锁，要 polkit 点头：在图形桌面上登录着的用户能拿到；系统服务的 `bridge` 用户、退出登录后靠 linger 跑的用户服务一般拿不到——那时服务端在日志里说一句「没拿到睡眠锁」，十分钟后再试，不影响别的功能。VPS 本来就不睡眠，不用管。

install.sh 在单元里写明 `BRIDGE_DEPLOY=server`（用户服务在有图形界面时写 `desktop`，重跑时沿用上次写的）。显式设置一律优先：

| 想改 | 怎么改 |
|---|---|
| 形态 | 环境变量 `BRIDGE_DEPLOY=desktop\|server\|docker`，或 `config.json` 的 `"deploy"` |
| 给谁用 | `config.json` 的 `features.multiUser`（「多用户模式」开关写的就是它）；环境变量 `BRIDGE_AUDIENCE=self\|shared` 只定默认值 |
| 监听地址 | 环境变量 `BRIDGE_HOST`（install.sh 写在单元里，`--lan` / `--local-only` 改的就是它） |
| Claude in Chrome | `config.json` 的 `"claudeInChrome"`，或 `BRIDGE_CLAUDE_IN_CHROME=1\|0` |

**老部署升级不变**：这套默认值只用于新生成的 `config.json`（里面带 `"defaultsVersion": 2`）。之前生成的配置照旧按老规矩：Linux / Docker 默认开多用户、一律听所有网卡，Windows 默认单人。想换成新默认值，在 `config.json` 里加 `"defaultsVersion": 2`（或直接写明 `features.multiUser`）后重启；删掉这一行就回到老规矩。老版本 install.sh 写在单元里的 `BRIDGE_EDITION=server` 仍然认（等同于打开多用户）；重跑新版脚本时单元换成 `BRIDGE_DEPLOY`，原来的多用户开关写成 `config.json` 里的显式 `features.multiUser`（已经写过的不动），照旧开着。

## 7. 更新

```bash
sudo bridgectl update                # 以服务用户拉代码、装依赖、重建前端；有新代码再重启
sudo bridgectl update --no-restart   # 只更新；再到「服务器管理 › 运行与网络」点「空闲时重启」
```

系统服务别直接 `sudo bash scripts/server/update.sh`（见第 4 节「权限边界」）；用户服务就是 `bridgectl update`，或在程序目录里 `bash scripts/server/update.sh`。

「服务器管理 › 运行与网络」的「检查并更新」做的是同一件事（`--no-restart` 模式 + 空闲时重启）。用户服务不带 `sudo`。

反馈页显示「未配置中继地址」的老部署：更新到新版后再跑一次 `sudo bridgectl update`，然后 `sudo bridgectl restart`，转发开关就会出现（默认关闭）。

代码从仓库的 origin 拉，公开仓库不需要任何凭据；换成自己的 fork 或私有远端时，服务用户要能 `git pull`（给它配一把只读的部署密钥，或用带令牌的 https 远端）。

## 8. 目录与日志

```
<数据目录>/config.json        服务端配置（令牌哈希、端口、功能开关），可手改，改完重启
<数据目录>/workspace/         管理员的工作空间（Claude 的工作目录）
<数据目录>/users/             注册用户各自的目录与账号数据
<数据目录>/dimensio/          dimensio 的会话、记忆、工作区
<数据目录>/home/              系统服务用户的 HOME（~/.claude 会话记录等；用户服务用你自己的 HOME）
<数据目录>/.bin/              服务端自己下载的 cloudflared、Claude Code 运行组件
/etc/bridge/bridge.env        系统服务的环境变量（Claude 令牌、代理；只有 root 可读）
~/.config/bridge/bridge.env   用户服务的同一个文件
```

日志：`sudo bridgectl logs`（= `journalctl -u bridge -f`；用户服务是 `journalctl --user -u bridge -f`），「服务器管理 › 运行与网络 › 最近日志」也能看最近几百行。

备份：停服务后打包数据目录（`sudo systemctl stop bridge && sudo tar czf bridge-data.tgz -C /var/lib/bridge .`）。换机器见 [migrate-server.md](migrate-server.md)。

## 9. 不用脚本，手动装

需要 Node.js ≥ 22.6（推荐 24）、git，以及编译 node-pty 用的 `python3 make g++`。可选：chromium（agent 浏览器）、ffmpeg、7z、ripgrep。

```bash
npm ci --omit=dev
npm --prefix harness ci --omit=dev
npm --prefix harness/web ci && npm --prefix harness/web run build
npm --prefix web ci && npm --prefix web run build
BRIDGE_DATA_ROOT=$HOME/bridge-data BRIDGE_DEPLOY=server npm start
```

首次启动在数据目录生成 `config.json`（带明文令牌）；`BRIDGE_DATA_ROOT=… node src/cli.mjs show-token` 取令牌，`… node src/cli.mjs pair` 出配对码。在前台终端里第一次启动时，服务端自己会打一张配对二维码。长期运行请交给 systemd 之类的进程管理器，并以非 root 用户运行（Claude Code 不允许 root 跑免确认会话）。

## 10. 卸载

```bash
sudo systemctl disable --now bridge
sudo rm /etc/systemd/system/bridge.service /usr/local/bin/bridgectl && sudo systemctl daemon-reload
# 数据（令牌、账号、会话）在 /var/lib/bridge，确认不要了再删；程序在 /opt/bridge
```

用户服务：`systemctl --user disable --now bridge`，删 `~/.config/systemd/user/bridge.service` 与 `~/.local/bin/bridgectl`；数据在 `~/.local/share/bridge`。

## 11. 常见问题

- **90 秒内没起来**：`sudo bridgectl logs` 看原因。常见的是端口被占（`EADDRINUSE`，`--port` 换一个）、npm 源连不上（配代理再重跑）。
- **手机在同一个 Wi-Fi 也连不上**：服务只听本机（`bridgectl access` 会写明）。`sudo bash install.sh --lan` 重跑；再确认防火墙放行了端口（`sudo ufw allow 8787/tcp`）。局域网直连是明文 http，只在自己家里的网络用。
- **用户服务一退出登录就停**：没打开 linger。`sudo loginctl enable-linger $USER`。
- **Claude 不回话**：没配认证。登录后在「设置 › Claude › 订阅账号池」里加订阅令牌，或在 `bridge.env` 里写 `ANTHROPIC_API_KEY` 后重启。Claude Code 运行组件随 `npm ci` 装好；状态在「设置 › Claude」。
- **/etc 重启后不保留的沙箱机器**：重启后重跑一次本脚本即可，数据在数据目录里不受影响。

## 12. 新服务器验收清单（给多人用、开着成员沙箱）

装好以后、真实成员进来之前，照顺序走一遍。用一个专门的测试成员，只走正常使用。每一步写着做什么、应该看到什么、怎么撤回；哪一步对不上就停在那里，按那一步的「撤回」退掉，再看 `sudo journalctl -u bridge -n 300 --no-pager` 找原因。

几条约定：

- 按「系统服务」的装法写：程序在 `/opt/bridge`，数据在 `/var/lib/bridge`，服务用户是 `bridge`。命令都在服务器的终端里执行。
- 「管理员」和「测试成员」各用一个浏览器，或者一个普通窗口、一个隐私窗口。服务只听本机时，先在自己电脑上跑 `ssh -L 8787:127.0.0.1:8787 你的服务器`，再打开 `http://127.0.0.1:8787`。
- 页面上的位置按新版设置写。打开是旧版设置的，点「使用新版设置」：手机和网页在设置首页最下面，桌面客户端在「连接与更新」。
- 改 `config.json` 之前先留一份：`sudo cp -p /var/lib/bridge/config.json /root/bridge-config.bak`。退回去：`sudo cp -p /root/bridge-config.bak /var/lib/bridge/config.json && sudo bridgectl restart`。

### 第 0 步：这台服务器用得了哪几家、装不装得下

**先查各家支不支持服务器所在的地区。** 名单会变，以打开时看到的为准；下面是 2026-12-23 查到的：

| 要用的 | 官方名单 | 香港 | 日本、新加坡、台湾 |
|---|---|---|---|
| Claude（订阅与 API Key） | <https://www.anthropic.com/legal/supported-regions> | 没有 | 有 |
| Codex（ChatGPT 登录与 OpenAI API Key） | <https://developers.openai.com/api/docs/supported-countries> | 没有 | 有 |
| Antigravity（Google 账号） | <https://antigravity.google/docs/faq> | 有 | 有 |
| Gemini API Key | <https://aistudio.google.com/docs/available-regions> | 没有 | 有 |
| 模型中心里的其他服务 | 各家自己的说明 | | |

Antigravity 看的是 Google 账号所属的地区，不是服务器的位置，成员自己也要查一下。不支持的那一家就不要在这台服务器上用，下面对应的那一步跳过，并且：

- Claude：管理员打开「设置 › 服务器 › 成员 › 注册与默认额度」，关掉「允许成员登录自己的 Claude 账号」；也不给服务器配 Claude 订阅或 Anthropic API Key。
- Codex、Antigravity：「设置 › 服务器 › 成员」里的「向成员开放 …」要关着。启用沙箱时两家会一并放开，照第 2 步在重启之前关掉。
- API Key：不在模型中心里填那一家的。

**再算内存。** `free -m` 看机器有多少，按下面的数加起来，留出几百 MB 余量：

| 谁 | 约占 | 在哪量的 |
|---|---|---|
| Bridge 自己，空闲时 | 200 MB | 真服务器 |
| 服务器自己的 Antigravity 进程（装了才有） | 210 MB | 真服务器 |
| 每个在用的成员，沙箱本身 | 30 MB | 真服务器 |
| 每个在用 dimensio 的成员 | 再加 135 MB | 真服务器 |
| 每个在用 Antigravity 的成员 | 再加 220 MB，每个开着的对话再加 136 MB | Windows 开发机 |
| 每个在用 Claude 或 Codex 的成员 | 没有量过，走到那一步时用 `free -m` 前后各看一次 | |

**内存 4 GB 以下，先加 2 GB 虚拟内存：**

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

撤回：`sudo swapoff /swapfile && sudo rm /swapfile`，再删掉 `/etc/fstab` 里那一行。

**内存 2 GB 以下，前端在别处构建好再传。** 在一台内存够的电脑上（要有 git 和 Node 24），用和服务器同一个提交构建：

```bash
# 服务器上：先只把代码放好，看清是哪个提交
sudo apt-get update && sudo apt-get install -y git
sudo git clone https://github.com/Wode44398/bridge.git /opt/bridge
sudo git -C /opt/bridge rev-parse HEAD

# 自己电脑上：换成上面那个提交
git clone https://github.com/Wode44398/bridge.git && cd bridge && git checkout <提交>
npm ci --omit=dev && npm --prefix harness ci --omit=dev
npm --prefix harness/web ci && npm --prefix harness/web run build
npm --prefix web ci && npm --prefix web run build
tar czf front.tgz public/app harness/web/dist
scp front.tgz 你的服务器:/tmp/

# 服务器上：解到程序目录里，安装时带 --no-build
sudo tar xzf /tmp/front.tgz -C /opt/bridge
sudo bash /opt/bridge/scripts/server/install.sh --shared --local-only --no-build
```

以后更新也这样做：`sudo -u bridge git -C /opt/bridge pull --ff-only`，用新的提交重新构建、传上去、解开，再带 `--no-build` 重跑安装脚本。`bridgectl update` 和设置里的「检查更新」会在本机构建，这种机器上不要用。

### 第 1 步：以 root 要装什么、改哪些文件

动手之前先把这张表过一遍，每一行都是要 root 的：

| 做什么 | 装了什么、改了哪里 | 撤回 |
|---|---|---|
| 跑安装脚本 `install.sh --shared --local-only` | 系统包：`git` `ripgrep` `python3` `make` `g++` `ffmpeg` `p7zip-full` `libarchive-tools` `unzip` 和中文字体；Node 24（加 NodeSource 软件源）；Chrome 或 Chromium（加 Google 软件源，不要就带 `--no-browser`）。新建系统用户 `bridge`、`/opt/bridge`、`/var/lib/bridge`、`/etc/bridge/bridge.env`、`/etc/systemd/system/bridge.service`、`/usr/local/bin/bridgectl` | 第 10 节 |
| 装沙箱用的两个包（安装脚本默认会装） | `bubblewrap`、`passt` | `sudo apt remove bubblewrap passt` |
| 放行 bwrap（只有 Ubuntu 23.10 及以上、而且系统没有自带规则时；安装脚本默认会加） | 新建 `/etc/apparmor.d/bridge-bwrap`，内容见第 5 节 | `sudo apparmor_parser -R /etc/apparmor.d/bridge-bwrap && sudo rm /etc/apparmor.d/bridge-bwrap` |
| 虚拟内存（第 0 步加过才有） | `/swapfile`、`/etc/fstab` 加一行 | 见第 0 步 |

不改防火墙、sshd、已有的网站。安装时 `npm ci` 可能提示 node-pty 的安装脚本没有执行，不影响使用。

应该看到：脚本最后打印访问令牌（只显示这一次，存好）；`sudo bridgectl status` 写着 `active (running)`；浏览器打得开页面，用访问令牌能登录成管理员。

### 第 2 步：打开成员沙箱，看自检

安装脚本最后写着「成员沙箱 已启用」的，第 1 步不用做，第 2 步里沙箱已经开着，只看「向成员开放 Codex」「向成员开放 Antigravity」要不要关，关了才需要第 3 步。

1. 照第 5 节「成员沙箱」装 `bubblewrap` 和 `passt`；Ubuntu 23.10 及以上按那里的两条命令看一眼，需要才加规则。
2. 管理员：「设置 › 服务器 › 成员」，确认「轻量共享」开着，打开「成员沙箱」，看完确认框再点「启用」。下面会多出「向成员开放 Codex」「向成员开放 Antigravity」，这时已经是开的：地区不支持的，或者服务器上已经有真实成员、还没走过第 7、8 步的，先关掉。
3. `sudo bridgectl restart`。
4. 应该看到：同一页「沙箱状态」是「运行正常」，「隔离等级」是「进程隔离」；`sudo journalctl -u bridge -n 300 --no-pager | grep member-box` 里有 `自检通过，成员的进程将在各自的沙箱里运行`。

写着「不可用」时，状态下面有原因：「缺少系统软件包」照第 5 节装上；「系统禁止普通用户创建命名空间」是 Ubuntu 那条规则没加；「服务以 root 身份运行」要改成普通用户跑。改完点「重新检查」。**这一步没有「运行正常」，后面都不要做**：成员的进程一个也不会启动。

撤回：在同一处停用成员沙箱，重启。成员已经登录的账号和存在自己模型中心里的 Key 会一并删除，沙箱开着期间的 Codex 对话也接不上了（这时都还没有）。

### 第 3 步：建一个测试成员

1. 管理员：「设置 › 服务器 › 成员 › 新建账号」，用户名 `test1`，权限选「普通」，其余不动。
2. 测试成员：另一个浏览器里用这个账号登录。

应该看到：主页底部有 Claude、Media Studio、Codex 和 dimensio（没装的扩展、第 2 步关掉的不出现）；Antigravity 要等第 8 步装好官方程序。

撤回：成员列表里点进 `test1`，「停用或删除账号」，选「删除并清除数据」。

### 第 4 步：Claude

没有自己的 Claude 账号可试、但服务器配了 Anthropic API Key 的，跳过第 1 条，直接发消息。

1. 测试成员：打开 Claude。输入框上方写着「尚未登录 Claude 账号」，点「登录账号」，到「账号」页点「添加账号」，选「官方登录」、「开始登录」，在新开的页面里登录并同意，把授权码贴回来，点「完成登录」。应该看到：账号出现在列表里（套餐写着「套餐未知」是正常的，可以在「名称与套餐」里自己选）；回到 Claude，那行提示没有了。
2. 发「新建 a.txt，写一行今天的日期，再读出来」，弹出审批就同意。应该看到：读出了刚写的那一行；「工作空间」里有这个文件。
3. 发一个长任务（例如「写一篇两千字的短文」），中途点停止，应该马上停下；刷新页面，原来的对话还在，再发一句能接着聊。
4. `sudo bridgectl restart`，再接着同一个对话发一句，应该照常回答。
5. 测试成员的「设置 › 账户 › 用量」里有刚才这几轮。管理员的成员列表里，他的「今日轮次」没有增加：用自己的账号不占服务器额度。（用的是服务器的 API Key 时会增加。）

撤回：测试成员在「账号」页移除账号。整台服务器都不想开放的，关掉「允许成员登录自己的 Claude 账号」。

### 第 5 步：模型中心

第 4 步因为地区跳过了的，这里也不用 Claude 试：先做第 6 步的第 1 条，下面的「Claude」都换成「dimensio」。

1. 测试成员：「设置 › 模型中心」，加一个服务，填一把余额很少的 API Key，识别模型，勾上「Claude」去向，保存。应该看到：Key 只显示末四位。
2. 回到 Claude，在模型菜单里选这个服务的模型，发一句话。应该看到：正常回答；管理员的成员列表里，他的「今日轮次」没有增加。
3. 管理员：自己的「设置 › 模型中心」里看不到测试成员加的服务。

撤回：测试成员删掉这个服务。整台服务器都不想开放的，关掉「允许成员使用自己的 API Key」。

### 第 6 步：dimensio

1. 测试成员的主页应该已经有 dimensio。没有的，管理员在 `test1` 的「可用分页」里勾上。
2. 测试成员：第 5 步那个服务也勾上「dimensio」去向。打开 dimensio，选那个模型，发「新建 b.txt，写一行字，再读出来」。应该看到：正常跑完，文件在他自己的工作空间里。
3. 停止、刷新后接着聊、重启服务后接着聊，和第 4 步一样各试一次。

撤回：取消勾选 dimensio，他的 dimensio 进程随即退出。

### 第 7 步：Codex

地区支持，才做这一步；「设置」里没有 Codex 这一页的版本也跳过。Codex 一放开，所有成员都会看到这一页，所以要趁还没有真实成员时做；已经有真实成员的，挑没人用的时候放开，重启后马上在他们各自的「可用分页」里关掉 Codex，走通了再打开。

1. 管理员：「设置 › Codex」里应该写着运行组件的版本。没有的话等几分钟：服务端第一次启动时在后台下载。
2. 「设置 › 服务器 › 成员」里「向成员开放 Codex」应该开着，「沙箱状态」是「运行正常」。关着的，打开后重启服务器。
3. 测试成员：主页应该有 Codex，不用管理员勾选。打开它，输入栏上方写着「尚未登录 Codex 账号」，点「登录账号」、「添加账号」。选「官方登录」的，要先在 ChatGPT 网页版「设置 › 安全」里开启设备码登录，再复制验证码、打开验证页面、输入；选「API Key」的直接粘贴。
4. 发「新建 c.txt，写一行字，再读出来」，弹出审批就同意。应该看到：正常跑完，文件在他的工作空间里。停止、刷新后接着聊、重启服务后接着聊，各试一次。
5. 账号页应该有这个账号的用量与重置时间（API Key 的没有）。

没走通：关掉「向成员开放 Codex」并重启服务器；测试成员的 Codex 随即消失，已经登录的账号留着，等修好再打开就能接着用。

### 第 8 步：Antigravity

地区支持，才做这一步。同样趁还没有真实成员时做；已经有的，做法同第 7 步。

1. 装官方程序。它装在服务用户自己的目录里，不用 root 权限，只是要以 `bridge` 的身份跑：

   ```bash
   sudo -u bridge -H bash -c 'curl -fsSL https://antigravity.google/cli/install.sh | bash'
   sudo -u bridge -H /var/lib/bridge/home/.local/bin/agy --version
   sudo bridgectl restart
   ```

   应该看到：管理员的「设置 › Antigravity」里写着版本。服务器自己不用登录 Google 账号。
2. 「设置 › 服务器 › 成员」里「向成员开放 Antigravity」应该开着，「沙箱状态」是「运行正常」。关着的，打开后重启服务器。
3. 测试成员：主页应该多出 Antigravity。打开它，点「账号设置」、「添加账号」，选「官方登录」，在新开的页面里登录 Google 并同意，把授权码贴回来。
4. 发「新建 d.txt，写一行字，再读出来」，弹出审批就同意。应该看到：正常跑完，文件在他的工作空间里。停止、刷新后接着聊、重启服务后接着聊，各试一次。
5. 账号页应该有两组用量（Gemini、Claude 与 GPT）和重置时间。
6. 隔一小时再发一句，应该照常回答：登录是官方程序自己续期的，这一条看续期后的登录有没有存好。

走通了：开关留着。没走通：关掉，重启服务器。不想要官方程序了：`sudo rm /var/lib/bridge/home/.local/bin/agy`。

### 第 9 步：收尾

1. 管理员：在成员列表点进 `test1`，停用他。应该看到：他那边马上退出登录；没有别的成员在用时，过几秒 `pgrep -u bridge -a bwrap` 没有输出。
2. 重新启用，让测试成员再登录一次。应该看到：他登录过的账号还在，旧对话接着能聊（停用不删凭据）。
3. 删除 `test1`，选「删除并清除数据」。应该看到：`sudo ls /var/lib/bridge/users` 里没有以 `test1` 开头的目录。
4. 「设置 › 服务器 › 成员 › 注册与默认额度」再看一遍：哪几个开关开着、默认额度是多少，是不是你想要的。
5. 删掉备份 `/root/bridge-config.bak`。

到这里才让真实成员进来。从别的服务器搬成员见 [migrate-server.md](migrate-server.md)「只搬几个成员到另一台服务器」。
