// CLI 启动就失败的那一轮（result 带 startup_failure_reason）：按原因给错误卡，认出要号池记账的几种。
// 原因表见 SDK 的 SDKStartupFailureReason；旧 CLI 不带这个字段，这里的函数一律回空，调用方照旧走通用分类。
// 带出这条 result 要靠 CLAUDE_CODE_STARTUP_FAILURE_RESULTS（runtime/claude-account.mjs CLI_COMPAT_ENV）；
// resume_target_not_found 与 org_signin_ended 等几种不开也会写。

import { listAccounts } from '../../runtime/claude-account.mjs';

// 错误卡里点名的号：号池里不止一个号时才点名（只有一个号时说「账号「默认账号」」没有信息量）。
export function poolLabel(acct) {
  const all = listAccounts();
  if (!acct || all.length < 2) return '';
  const a = all.find((x) => x.id === acct);
  return a ? a.label : '';
}

// 某个号还没回应更新后的消费者条款：换号能接着跑，这个号要人去处理。
export const TERMS_REASONS = new Set(['consumer_terms_review_in_terminal', 'consumer_terms_accept_on_web']);
// 这个号的登录本身不能用了（组织登录结束 / 组织拒绝这个号）：同 401，按 token 失效换号。
const AUTH_REASONS = new Set(['org_signin_ended', 'org_config_refused']);

export function startupReason(msg) {
  const r = msg && msg.startup_failure_reason;
  return typeof r === 'string' && r ? r : '';
}

// 号池该怎么记这一轮：'terms' | 'auth' | ''（与额度墙的 'rate_limit' 同一个口子，account-router noteLimitHit 的 kind）。
export function startupLimitKind(msg) {
  const r = startupReason(msg);
  return TERMS_REASONS.has(r) ? 'terms' : AUTH_REASONS.has(r) ? 'auth' : '';
}

export const isResumeMissing = (msg) => startupReason(msg) === 'resume_target_not_found';

function errorsText(msg) {
  return (Array.isArray(msg && msg.errors) ? msg.errors : []).filter((s) => typeof s === 'string' && s.trim()).join('\n').trim();
}

// claude.ai 上同意条款的地址在 errors 里（只认 https 的 claude.ai / claude.com / anthropic.com，别的当正文）
export function termsUrl(msg) {
  const m = errorsText(msg).match(/https:\/\/(?:[a-z0-9-]+\.)*(?:claude\.ai|claude\.com|anthropic\.com)(?:\/[^\s<>()"'，。]*)?/i);
  return m ? m[0].replace(/[.,;:!?)]+$/, '') : '';
}

const clip = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);

// 原因 → { kind, title, hint }。label：出事的号在号池里的名字（只给看得到号池的人；空 = 不点名）。own：是成员自己登录的号。
// 返回 null = 不是启动失败（旧 CLI / 普通出错），调用方照旧分类。
export function startupFailureCard(msg, { label = '', own = false } = {}) {
  const r = startupReason(msg);
  if (!r) return null;
  const raw = errorsText(msg);
  const who = label ? `账号「${label}」` : 'Claude 账号';
  switch (r) {
    case 'consumer_terms_accept_on_web': {
      const url = termsUrl(msg) || 'https://claude.ai';
      return { kind: 'terms', title: `${who}尚未同意更新后的消费者条款`, hint: `请使用该账号登录 ${url} 同意条款，然后重新发送此消息。` };
    }
    case 'consumer_terms_review_in_terminal':
      return { kind: 'terms', title: `${who}尚未同意更新后的消费者条款`, hint: '请使用该账号在终端运行 claude 查看并同意条款，然后重新发送此消息。' };
    case 'resume_target_not_found':
      return { kind: 'session', title: '未找到此会话的记录', hint: '会话记录可能已被删除、移动或暂时无法读取。请新建对话后继续。' };
    case 'org_signin_ended':
      return { kind: 'auth', title: `${who}的组织登录已结束`, hint: own ? '请在设置 › Claude Code › 账号中重新登录此账号。' : '请重新运行 claude setup-token，并在「设置 › Claude Code › 账号（旧版为『订阅账号池』）」中更新该账号的令牌。' };
    case 'org_config_refused':
      return { kind: 'auth', title: label ? `组织拒绝了账号「${label}」使用 Claude Code` : '组织拒绝了此账号使用 Claude Code', hint: '登录可能已过期或被撤销，或组织未允许该账号使用 Claude Code。请重新登录或联系组织管理员。' };
    case 'org_config_required_unavailable':
      return { kind: 'network', title: '无法加载组织要求的策略设置', hint: '请检查服务器的网络与代理设置后重试。' };
    case 'sideload_flags_disabled':
      return { kind: 'config', title: '组织策略禁止加载额外的插件、agent 或 MCP 服务器', hint: '组织的托管设置开启了 disableSideloadFlags，bridge 启动 Claude Code 时附带的 MCP 服务器被拒绝。请联系组织管理员调整该设置。' };
    case 'session_held_by_background':
      return { kind: 'session', title: '此会话正在后台运行', hint: '请等待后台会话结束或将其停止后重试。' };
    case 'cwd_unavailable':
      return { kind: 'config', title: '工作目录不可用', hint: '项目目录已被删除、移动或无法读取。请检查项目路径。' };
    case 'shell_tool_missing':
      return { kind: 'config', title: '服务器缺少命令行工具', hint: '未找到 Git Bash，且 PowerShell 不可用。请在服务器所在电脑上安装 Git for Windows。' };
    case 'cli_version_too_old':
      return { kind: 'engine', title: 'Claude Code 版本过低', hint: '当前版本低于 Anthropic 要求的最低版本。请更新 bridge。' };
    case 'config_file_invalid': {
      const p = msg.invalid_config_file && typeof msg.invalid_config_file.path === 'string' ? msg.invalid_config_file.path : '';
      return { kind: 'config', title: 'Claude Code 配置文件格式错误', hint: p ? `${p} 不是有效的 JSON，修复前无法启动。` : clip(raw || '配置文件不是有效的 JSON，修复前无法启动。', 400) };
    }
    case 'proxy_invalid':
      return { kind: 'network', title: '代理设置无效', hint: '代理地址不是完整的 URL。请检查服务器的 HTTPS_PROXY 等环境变量。' };
    case 'temp_dir_unusable':
      return { kind: 'config', title: '临时目录不可用', hint: '服务器的临时目录不安全或无法创建。' };
    case 'worktree_unverified':
      return { kind: 'session', title: '暂时无法验证此会话的工作树', hint: '请重试。' };
    case 'bypass_root':
      return { kind: 'config', title: '以 root 身份运行时无法使用绕过权限模式', hint: '请切换到其他权限模式后重试。' };
    default:
      // 组织策略类（pin、托管设置、网关、沙箱要求）与以后新增的原因：CLI 的原话最准，照录
      return { kind: 'config', title: 'Claude Code 启动失败', hint: clip(raw || r, 400) };
  }
}
