#!/usr/bin/env bash
# Muse Bridge 服务端安装（Linux + systemd，Debian / Ubuntu）。
# 在 Muse 的 VM 上请用 deploy/muse/bootstrap.sh（它会处理代理、隧道、重启自愈，再调用本脚本）；
# 普通 Linux 服务器可以直接用本脚本。
#
#   sudo bash deploy/muse/install.sh [选项]
#
# 做的事（可以重复执行：已有的数据、令牌、账号一概不动，只补齐依赖、重建前端、刷新服务单元）：
#   1. 装系统依赖与 Node 24（缺才装）
#   2. 建系统用户 bridge，数据目录 /var/lib/bridge（config.json、账号、工作空间、Claude 会话都在这里）
#   3. 以服务用户装 npm 依赖、构建前端
#   4. 第一次安装时生成访问令牌：config.json 只存它的哈希，明文只在这里显示一次——请当场存好
#   5. 写 systemd 单元 bridge.service（Restart=always：网页「设置 → 服务器 → 运行状况」里的重新启动靠它拉起）并启动
#
# 选项：
#   --agents LIST       要启用的 agent：claude / dimensio / claude,dimensio（默认 claude,dimensio）。
#                       没选 dimensio 就不装它的运行依赖（省时间和磁盘；以后可以重跑本脚本加上）。
#                       可以再加 agy（Antigravity，实验性、默认不开）：以服务用户身份运行 Google 官方的安装脚本
#                       （https://antigravity.google/cli/install.sh），把 Antigravity CLI 装到服务用户的 ~/.local/bin/agy；
#                       Google 账号要之后在网页终端里跑一次 agy 登录。不能只选 agy。
#                       也可以再加 codex（Codex，实验性、默认不开）：以服务用户身份从 GitHub Releases 下载 OpenAI 官方的
#                       Codex 运行组件（独立的 codex-app-server，约 150 MB）到 <数据目录>/.bin/codex/，按固定 sha256 校验；
#                       ChatGPT 账号（设备码）或 API key 之后在网页的 Codex 页里登录。不能只选 codex
#   --solo              只自己用：关掉注册和邀请码（只有管理员令牌能登录）
#   --multi             多人用：打开注册和邀请码（默认）
#   --port N            监听端口（默认 8787）
#   --public            监听 0.0.0.0（默认只听 127.0.0.1：对外请走隧道或反代，别把明文端口直接暴露到公网）
#   --data DIR          数据目录（默认 /var/lib/bridge）
#   --user NAME         运行服务的系统用户（默认 bridge）
#   --claude-token T    Claude 订阅令牌（claude setup-token 生成）；也可以之后写进 /etc/bridge/bridge.env 再重启
#   --tunnel-token T    Cloudflare 命名隧道的令牌：顺带装 cloudflared、起 bridge-tunnel.service（出站能直连的机器用）
#   --no-restart        只装依赖、构建、写单元，不重启正在跑的服务（由调用方决定什么时候切换，比如等空闲）
#
# 出站只能走代理的机器：先 export HTTPS_PROXY=http://代理:端口 再跑，脚本会把代理带进服务环境。
set -euo pipefail

PORT=8787
HOST=127.0.0.1
DATA=/var/lib/bridge
SVC_USER=bridge
AGENTS=""
USERS_MODE=""
CLAUDE_TOKEN=""
TUNNEL_TOKEN=""
RESTART=1

while [ $# -gt 0 ]; do
  case "$1" in
    --agents) AGENTS="$2"; shift 2 ;;
    --solo) USERS_MODE=solo; shift ;;
    --multi) USERS_MODE=multi; shift ;;
    --port) PORT="$2"; shift 2 ;;
    --public) HOST=0.0.0.0; shift ;;
    --data) DATA="$2"; shift 2 ;;
    --user) SVC_USER="$2"; shift 2 ;;
    --no-browser) shift ;;   # 旧选项：本产品不装浏览器，留着只为兼容旧命令
    --claude-token) CLAUDE_TOKEN="$2"; shift 2 ;;
    --tunnel-token) TUNNEL_TOKEN="$2"; shift 2 ;;
    --no-restart) RESTART=0; shift ;;
    -h|--help) sed -n '2,34p' "$0"; exit 0 ;;
    *) echo "不认识的选项：$1（--help 看用法）" >&2; exit 2 ;;
  esac
done

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[33m[!] %s\033[0m\n' "$*" >&2; }
die() { printf '\033[31m[x] %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "请用 root 跑：sudo bash $0"
command -v systemctl >/dev/null || die "这台机器没有 systemd。"
command -v apt-get >/dev/null || die "目前只支持 Debian / Ubuntu（apt）。"

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
[ -f "$REPO/src/server.mjs" ] || die "找不到 $REPO/src/server.mjs——请在仓库里运行本脚本"
ARCH="$(dpkg --print-architecture)"

# agent 选择：没给就沿用上次装的（config.json 的 agents 键），第一次装默认两个都要
agents_from_config() {
  [ -f "$DATA/config.json" ] || return 0
  # claude / dimensio 没写明关掉就算开；agy、codex 是可选的，写明开着（true）才算
  node -e 'const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const a=c.agents||{};const on=["claude","dimensio"].filter(id=>a[id]!==false);if(a.agy===true)on.push("agy");if(a.codex===true)on.push("codex");process.stdout.write(on.join(","))' "$DATA/config.json" 2>/dev/null || true
}
if [ -z "$AGENTS" ] && command -v node >/dev/null; then AGENTS="$(agents_from_config)"; fi
AGENTS="${AGENTS:-claude,dimensio}"
WANT_CLAUDE=0; WANT_DIMENSIO=0; WANT_AGY=0; WANT_CODEX=0
for a in ${AGENTS//,/ }; do
  case "$a" in claude) WANT_CLAUDE=1 ;; dimensio) WANT_DIMENSIO=1 ;; agy|antigravity) WANT_AGY=1 ;; codex) WANT_CODEX=1 ;; *) die "--agents 只认 claude / dimensio / agy / codex，收到：$a" ;; esac
done
[ "$WANT_CLAUDE$WANT_DIMENSIO" != 00 ] || die "--agents 里 claude、dimensio 至少要选一个（agy、codex 不能单独选）"

# 代理：安装时的代理原样带进服务环境（net-proxy 读 HTTPS_PROXY）
PROXY_LINES=""
for v in HTTPS_PROXY HTTP_PROXY NO_PROXY https_proxy http_proxy no_proxy; do
  [ -n "${!v:-}" ] && PROXY_LINES+="$v=${!v}"$'\n'
done

# ── 1. 系统依赖 ────────────────────────────────────────────────────────────────
say "装系统依赖"
export DEBIAN_FRONTEND=noninteractive
# 开机时系统自己的 apt（unattended-upgrades / 平台的 apt-get update）可能正占着锁：排队等，别直接失败。
# （apt 自带的 DPkg::Lock::Timeout 管不到 update 用的 lists/lock，实测照样秒失败）——锁错就自己隔 10 秒重试，最多 10 分钟
apt_wait() {
  local out rc i
  for i in $(seq 1 60); do
    rc=0; out="$(apt-get "$@" 2>&1)" || rc=$?
    printf '%s\n' "$out"
    [ $rc -eq 0 ] && return 0
    printf '%s' "$out" | grep -q 'Could not get lock\|Unable to lock\|Unable to acquire the dpkg frontend lock' || return $rc
    [ "$i" = 1 ] && echo "apt 正被别的进程占着（开机时系统自己的更新），排队等它……"
    sleep 10
  done
  return $rc
}
apt_wait update -y
# git / ripgrep：Claude Code 自己要用；python3 make g++：node-pty 现场编译；ffmpeg：视频缩略图与转码；
# 7z / bsdtar / unzip：解压；fonts-noto-cjk：中文文档预览不出豆腐块；jq：部署脚本改配置
apt_wait install -y --no-install-recommends \
  ca-certificates curl gnupg git ripgrep python3 make g++ jq \
  ffmpeg p7zip-full libarchive-tools unzip fonts-noto-cjk fonts-noto-color-emoji

node_major() { command -v node >/dev/null && node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }
if [ "$(node_major)" -lt 24 ]; then
  say "装 Node 24（NodeSource）"
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt_wait install -y nodejs
fi
[ "$(node_major)" -ge 24 ] || die "Node 24 没装上（现在是 $(node -v 2>/dev/null || echo 无)）"
NODE_BIN="$(command -v node)"

# ── 2. 用户与数据目录 ──────────────────────────────────────────────────────────
say "服务用户 $SVC_USER，数据目录 $DATA"
if ! id -u "$SVC_USER" >/dev/null 2>&1; then
  useradd --system --home-dir "$DATA/home" --create-home --shell /bin/bash "$SVC_USER"
fi
install -d -m 0750 -o "$SVC_USER" -g "$SVC_USER" "$DATA"
install -d -o "$SVC_USER" -g "$SVC_USER" "$DATA/home" "$DATA/dimensio" \
  "$DATA/dimensio/sessions" "$DATA/dimensio/memory" "$DATA/dimensio/knowledge" "$DATA/dimensio/workspace"
[ -f "$DATA/dimensio/.env" ] || install -m 0600 -o "$SVC_USER" -g "$SVC_USER" /dev/null "$DATA/dimensio/.env"

# 代码归服务用户：以它的身份装依赖 / 构建，root 不在仓库里留文件
chown -R "$SVC_USER:$SVC_USER" "$REPO"
runuser -u "$SVC_USER" -- test -r "$REPO/src/server.mjs" \
  || die "服务用户读不到 $REPO（放在 /root 底下了？）——请把代码放到 /opt/muse-bridge 这类位置再跑"

as_svc() { runuser -u "$SVC_USER" -- env HOME="$DATA/home" ${PROXY_LINES:+$(printf '%s' "$PROXY_LINES" | tr '\n' ' ')} "$@"; }

# ── 3. 依赖与前端 ──────────────────────────────────────────────────────────────
say "装 npm 依赖、构建前端（第一次要几分钟）"
cd "$REPO"
as_svc npm ci --omit=dev --no-audit --no-fund
# bridge 前端依赖要最先装：dimensio 的界面直接引用 bridge 前端的共享模块（web/src/lib/widgetShell.js 等），
# 这些模块的依赖（dompurify 等）从 web/node_modules 解析——没装就先编 dimensio，会报 failed to resolve import "dompurify"
as_svc npm --prefix web ci --no-audit --no-fund
# 前端会把 dimensio 的界面源码一起编进去，所以它的前端依赖总是要装；运行依赖只在选了 dimensio 时装
as_svc npm --prefix harness/web ci --no-audit --no-fund
if [ "$WANT_DIMENSIO" = 1 ]; then
  as_svc npm --prefix harness ci --omit=dev --no-audit --no-fund
  as_svc npm --prefix harness/web run build
else
  rm -rf "$REPO/harness/node_modules"   # 没选就别留着
fi
# 没选的扩展 bridge 当它没装：dimensio（它的「能跑」判定不看 node_modules）、agy（Antigravity）、codex（Codex）——
# 后两个可选、默认不开；当它没装，Codex 也就不会在启动时自己去下运行组件
SKIP_LIST=""
[ "$WANT_DIMENSIO" = 1 ] || SKIP_LIST=dimensio
[ "$WANT_AGY" = 1 ] || SKIP_LIST="${SKIP_LIST:+$SKIP_LIST,}agy"
[ "$WANT_CODEX" = 1 ] || SKIP_LIST="${SKIP_LIST:+$SKIP_LIST,}codex"
MODULES_SKIP_LINE=""
[ -z "$SKIP_LIST" ] || MODULES_SKIP_LINE="Environment=BRIDGE_MODULES_SKIP=$SKIP_LIST"
as_svc npm --prefix web run build

# 选了 agy：装 Antigravity CLI（Google 官方安装脚本，以服务用户身份装到 $DATA/home/.local/bin/agy，跟数据目录一起持久；
# 已经装过就不重装——CLI 自己会在后台自动更新）。装不上只警告：Claude / dimensio 照常可用，Antigravity 页会提示没装 CLI
if [ "$WANT_AGY" = 1 ]; then
  if [ -x "$DATA/home/.local/bin/agy" ]; then
    echo "Antigravity CLI 已装：$DATA/home/.local/bin/agy"
  else
    say "装 Antigravity CLI（Google 官方安装脚本 antigravity.google/cli/install.sh，约 270 MB）"
    grep -qw aes /proc/cpuinfo 2>/dev/null || warn "这台机器的 CPU 没报告 AES 指令：Antigravity CLI 可能起不来（Illegal instruction）"
    agy_tmp="$(as_svc mktemp)"
    if as_svc curl -fsSL --max-time 60 -o "$agy_tmp" https://antigravity.google/cli/install.sh        && as_svc bash "$agy_tmp" && [ -x "$DATA/home/.local/bin/agy" ]; then
      echo "Antigravity CLI 装好了：$DATA/home/.local/bin/agy"
    else
      warn "Antigravity CLI 没装上（网络、站点没放行或平台不支持）。Claude / dimensio 不受影响；之后可以重跑本脚本再装"
    fi
    rm -f "$agy_tmp"
  fi
fi

# 选了 codex：装 Codex 运行组件（OpenAI 官方的独立 codex-app-server 发行包；版本、包名、大小、sha256 固定在
# src/runtime/codex-cli/release.mjs）。以服务用户身份用 curl 从 GitHub Releases 下到 $DATA/.bin/codex/<包名>（curl 认 HTTPS_PROXY），
# 再交给 bridge 自己的安装器按固定 sha256 校验、解开、跑 --version 自检——关掉自动下载时它只认这个本地压缩包，不自己联网；
# 装好后压缩包被清掉。已经装好就不重装。装不上只警告：Claude / dimensio 照常可用，bridge 每次启动时会自己再下
# （Muse 上 bootstrap 写的 BRIDGE_CODEX_CLI_SOURCES 让它也先走 GitHub）
if [ "$WANT_CODEX" = 1 ]; then
  codex_cli() { as_svc env BRIDGE_DATA_ROOT="$DATA" BRIDGE_CODEX_CLI_DOWNLOAD=0 "$NODE_BIN" --input-type=module -e "$1" "$REPO/src/runtime/codex-cli.mjs"; }
  codex_js='import { pathToFileURL } from "node:url"; const m = await import(pathToFileURL(process.argv[1]).href);'
  codex_st="$(codex_cli "$codex_js const s = m.codexCliStatus(); process.stdout.write([s.supported ? 1 : 0, s.installed ? 1 : 0, s.version || '-', s.asset || '-', s.size || 0, s.path || '-'].join(' '));" 2>/dev/null || true)"
  read -r c_sup c_inst c_ver c_asset c_size c_path <<<"${codex_st:-0 0 - - 0 -}"
  if [ "$c_sup" != 1 ]; then
    warn "这台机器的平台没有对应的 Codex 运行组件（只有 Linux x64 / arm64 的包）：Codex 用不了，Claude / dimensio 不受影响"
  elif [ "$c_inst" = 1 ]; then
    echo "Codex 运行组件已装：$c_path"
  else
    say "装 Codex 运行组件（OpenAI 官方 codex-app-server $c_ver，从 GitHub Releases 下载约 $((c_size / 1048576)) MB）"
    c_dir="$DATA/.bin/codex"
    as_svc mkdir -p "$c_dir"
    if as_svc curl -fsSL --retry 2 --connect-timeout 30 --max-time 1800 -o "$c_dir/$c_asset.part" \
         "https://github.com/openai/codex/releases/download/rust-v$c_ver/$c_asset" \
       && as_svc mv -f "$c_dir/$c_asset.part" "$c_dir/$c_asset" \
       && c_path="$(codex_cli "$codex_js const p = await m.ensureCodexCli(); process.stdout.write(p || '');")" && [ -n "$c_path" ]; then
      echo "Codex 运行组件装好了：$c_path"
    else
      rm -f "$c_dir/$c_asset.part" "$c_dir/$c_asset"
      warn "Codex 运行组件没装上（网络、站点没放行，或校验没过）。Claude / dimensio 不受影响；bridge 每次启动时会自己再下，也可以之后重跑本脚本"
    fi
  fi
fi

# ── 4. 配置与访问令牌 ──────────────────────────────────────────────────────────
TOKEN_OUT=""
if [ ! -f "$DATA/config.json" ]; then
  say "生成访问令牌（config.json 只存哈希）"
  TOKEN_OUT="$(as_svc env BRIDGE_DATA_ROOT="$DATA" "$NODE_BIN" src/gen-token.mjs --hash | tail -n 2 | head -n 1)"
fi
# agent 开关与多用户开关写进 config.json（只改这两个键）
as_svc "$NODE_BIN" -e '
const fs = require("fs"); const [file, claude, dimensio, mode, agy, codex] = process.argv.slice(1);
const c = JSON.parse(fs.readFileSync(file, "utf8"));
c.agents = { ...(c.agents || {}), claude: claude === "1", dimensio: dimensio === "1", agy: agy === "1", codex: codex === "1" };
if (mode) c.features = { ...(c.features || {}), multiUser: mode === "multi" };
fs.writeFileSync(file, JSON.stringify(c, null, 2));
' "$DATA/config.json" "$WANT_CLAUDE" "$WANT_DIMENSIO" "$USERS_MODE" "$WANT_AGY" "$WANT_CODEX"

install -d -m 0750 /etc/bridge
if [ ! -f /etc/bridge/bridge.env ] || [ -n "$CLAUDE_TOKEN" ] || [ -n "$PROXY_LINES" ]; then
  {
    echo "# Muse Bridge 服务环境（只有 root 可读）。改完：systemctl restart bridge"
    if [ -n "$CLAUDE_TOKEN" ]; then echo "CLAUDE_CODE_OAUTH_TOKEN=$CLAUDE_TOKEN"
    elif [ -f /etc/bridge/bridge.env ]; then grep -E '^(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY)=' /etc/bridge/bridge.env || true
    else echo "# CLAUDE_CODE_OAUTH_TOKEN=（claude setup-token 生成的订阅令牌；也可以在网页「设置 → Claude Code → 账号」里加）"; fi
    [ -f /etc/bridge/bridge.env ] && grep -E '^BRIDGE_PUBLIC_ORIGIN=' /etc/bridge/bridge.env || true
    printf '%s' "$PROXY_LINES"
  } > /etc/bridge/bridge.env.new
  install -m 0600 /etc/bridge/bridge.env.new /etc/bridge/bridge.env
  rm -f /etc/bridge/bridge.env.new
fi

# ── 5. systemd 单元 ────────────────────────────────────────────────────────────
say "写 systemd 单元并启动"
cat > /etc/systemd/system/bridge.service <<UNIT
[Unit]
Description=Muse Bridge server
After=network-online.target
Wants=network-online.target
# 不设启动频率上限：崩溃重启已由 RestartSec 限速；撞上上限会被锁成 failed，之后看门狗的重启也全被拒
StartLimitIntervalSec=0

[Service]
Type=simple
User=$SVC_USER
Group=$SVC_USER
WorkingDirectory=$REPO
Environment=NODE_ENV=production
Environment=BRIDGE_DEPLOY=server
# 构建渠道：公开版（bridge 的 modules/registry.mjs）；没选的可选扩展由下面的 BRIDGE_MODULES_SKIP 当它没装
Environment=BRIDGE_EDITION=public
${MODULES_SKIP_LINE}
Environment=BRIDGE_SUPERVISED=systemd
Environment=BRIDGE_DATA_ROOT=$DATA
Environment=HOME=$DATA/home
Environment=PORT=$PORT
Environment=BRIDGE_HOST=$HOST
Environment=SESSIONS_DIR=$DATA/dimensio/sessions
Environment=MEMORY_DIR=$DATA/dimensio/memory
Environment=KNOWLEDGE_DIR=$DATA/dimensio/knowledge
Environment=DIMENSIO_CONFIG_FILE=$DATA/dimensio/runtime-config.json
Environment=DIMENSIO_QUICK_FILE=$DATA/dimensio/quick.json
Environment=PROJECTS_FILE=$DATA/dimensio/projects.json
Environment=WORKSPACE_DIR=$DATA/dimensio/workspace
Environment=HARNESS_ENV_FILE=$DATA/dimensio/.env
Environment=DIMENSIO_CUSTOM_PROVIDERS_DIR=$DATA/dimensio/custom-providers
EnvironmentFile=-/etc/bridge/bridge.env
ExecStart=$NODE_BIN src/server.mjs
Restart=always
RestartSec=3
TimeoutStopSec=30

[Install]
WantedBy=multi-user.target
UNIT

if [ -n "$TUNNEL_TOKEN" ]; then
  say "装 cloudflared，起 bridge-tunnel.service"
  if ! command -v cloudflared >/dev/null; then
    tmp="$(mktemp -d)"
    curl -fsSL -o "$tmp/cloudflared.deb" "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-$ARCH.deb"
    dpkg -i "$tmp/cloudflared.deb"; rm -rf "$tmp"
  fi
  install -m 0600 /dev/null /etc/bridge/tunnel.env
  { echo "TUNNEL_TOKEN=$TUNNEL_TOKEN"; printf '%s' "$PROXY_LINES"; } > /etc/bridge/tunnel.env
  cat > /etc/systemd/system/bridge-tunnel.service <<UNIT
[Unit]
Description=Muse Bridge Cloudflare tunnel
After=network-online.target bridge.service
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=/etc/bridge/tunnel.env
ExecStart=$(command -v cloudflared) --no-autoupdate tunnel run
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
fi

systemctl daemon-reload
systemctl enable bridge.service >/dev/null
[ -n "$TUNNEL_TOKEN" ] && systemctl enable bridge-tunnel.service >/dev/null
if [ "$RESTART" = 1 ]; then
  systemctl restart bridge.service
  [ -n "$TUNNEL_TOKEN" ] && systemctl restart bridge-tunnel.service

  printf '等服务起来'
  for _ in $(seq 1 60); do
    if curl -fsS --noproxy '*' "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1; then echo ' ✓'; UP=1; break; fi
    printf '.'; sleep 1
  done
  [ "${UP:-0}" = 1 ] || { echo; warn "60 秒内没起来，看日志：journalctl -u bridge -n 100 --no-pager"; }
else
  say "--no-restart：新单元已写好，正在跑的服务没动；下次重启时切到这份代码"
fi

cat <<DONE

────────────────────────────────────────────────────────────────────
 Muse Bridge 已安装
   地址      http://$HOST:$PORT$( [ "$HOST" = 127.0.0.1 ] && echo '（只听本机：对外请配隧道或反代）' )
   agent     $AGENTS
   数据      $DATA
   服务      systemctl status bridge · 日志 journalctl -u bridge -f
DONE
if [ -n "$TOKEN_OUT" ]; then
cat <<DONE
   访问令牌  $TOKEN_OUT
             ↑ 只显示这一次（config.json 里只存哈希）。用它在网页里「用访问令牌登录」成为管理员。
DONE
fi
cat <<DONE
 下一步
   · Claude 认证：/etc/bridge/bridge.env 写 CLAUDE_CODE_OAUTH_TOKEN，或登录后在「设置 → Claude Code → 账号」里添加
   · dimensio 的模型 key：写进 $DATA/dimensio/.env（如 ANTHROPIC_API_KEY=…），再 systemctl restart bridge
DONE
if [ "$WANT_AGY" = 1 ]; then
cat <<DONE
   · Antigravity：管理员登录网页后在终端里跑一次 agy，按提示在自己的浏览器里完成 Google 授权、把授权码贴回终端
DONE
fi
if [ "$WANT_CODEX" = 1 ]; then
cat <<DONE
   · Codex：管理员登录网页后在「设置 → Codex → 账号」里添加——ChatGPT 账号走设备码（先在 ChatGPT「设置 › 安全」里打开设备码登录），或填 API key
DONE
fi
cat <<DONE
   · 给朋友开账号：网页「设置 → 服务器 → 成员」发邀请码 / 直接建号；额度在同一页的「注册与默认额度」
────────────────────────────────────────────────────────────────────
DONE
