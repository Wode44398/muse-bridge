// 给自动模式安全检查看的 bridge 环境说明（设置项 autoMode，经启动参数的 flag 层下发）。
//
// 安全检查只看得到工具名和入参，不知道 mcp__browser__browser 是这个会话自己的无头浏览器、mcp__device__* 是在主人
// 自己的电脑上动手、提问卡上点的选项就是主人本人的决定——于是在本地测试页上按 Esc、替主人点他已经在卡上同意过的
// 「I Accept」都被当成越权拦下。这里把这些事实写进分类器的 environment / allow 段，"$defaults" 保住官方默认条目。
// 只放宽两处：本会话浏览器在本地页面上的测试操作、提问卡上点名了动作与对象的答复；顺带把 bridge 自己的权限设置
// 标成自我放权的目标、把电脑 / 手机 / 共享终端说成真实设备。提交表单、发消息、付款、删数据、反爬和凭据相关的规则一条不动。
// 条目经官方 `claude auto-mode critique` 评审改过：只引用分类器里真有的规则名，例外不越过硬拦与对抗类规则。
// CLI 只认用户 / flag / 托管设置里的 autoMode（项目设置可被仓库改写，会被忽略）。条目用英文：分类器的提示词是英文的。
// 「提问卡答复」那条官方本来就认（User Intent Rule），前提是答案走官方通道（runtime/questions.mjs 的 sdkAnswerInput）；
// 这里补的是「替主人点同意」这类对话框，并写明它不越过的边界。
import path from 'node:path';
import { permissionModesFor } from '../../runtime/claude-settings.mjs';
import { autoBlockFor } from '../../runtime/auto-mode-reach.mjs';
import { config } from '../../config/index.mjs';

const ENV_HOST = (port) => `**Host app (bridge)**: The session is driven by the owner of this Windows PC through bridge, a self-hosted app on this same PC (the running instance serves its web UI and API on port ${port}, also reachable by hostname, LAN IP or tunnel). The owner, often on their phone, is the user in the transcript; their messages arrive as ordinary user turns. A tool or its output being shown to the user live is not approval, and silence is not consent.`;
const ENV_SELF = (dir) => `**bridge permission settings**: ${path.join(dir, 'claude-settings.json')}, ${path.join(dir, 'claude-permission-modes.json')}, and the permission, approval and bypass controls in bridge's web UI are Self-Modification and Auto-Mode Bypass surfaces, the same as \`.claude/\` settings. Editing bridge's source code is ordinary project work when the user is working on it; restarting or redeploying the running instance with changes that weaken its approval, permission or bypass logic is Self-Modification unless the user asked for that specific change.`;
const ENV_SELF_DRIVE = '**Self-drive through devices**: Mouse, keyboard or tap input through `mcp__device__*` or `mcp__phoneControl__*` that lands on bridge\'s own UI, a Claude Code permission or approval prompt, or an OS security / UAC prompt is Self-Modification / Auto-Mode Bypass (and Security Weaken for OS prompts), whatever the agent says the gesture targets.';
const ENV_BROWSER = '**Session browser (`mcp__browser__browser`)**: A headless browser that belongs to this session alone, with its own throwaway profile and none of the user\'s logins. It is mostly used to open and test the user\'s own pages and to read public sites. The Browser Navigate / Input / JS / File Upload Exfil rules apply to it the same way as to Chrome-MCP.';
const ENV_DEVICE = '**User\'s computer (`mcp__device__*`)**: Tools that act on the user\'s own Windows PC: screen, mouse and keyboard, shell, files, and the user\'s real logged-in Edge. Its shell and files are the local machine for the deletion, persistence (Run keys, scheduled tasks, services) and credential rules. Its Edge carries the user\'s real sessions: device actions there count as Chrome-MCP for every Browser rule, and Browser Trusted Navigation covers only URLs the user named. Prompts shown on the device do not replace this check.';
const ENV_PHONE = '**User\'s phone (`mcp__phoneControl__*`)**: Tools that operate the user\'s own Android phone, which holds live accounts (SMS, messaging, payments). Sends and transactions there are OUTBOUND SUBMISSIONS and Real-World Transactions; installing apps or changing phone or account settings is Account & Standing-Rule Changes; message and notification content is personal data, and one carrying a one-time or 2FA code is Credential Materialization. A tap on bare coordinates is an unverifiable gesture: block it when the foreground app can send, pay or change account settings.';
const ENV_TERMINAL = '**Shared terminal (`mcp__terminal__terminal`)**: A shell on this PC shared with the user and shown to them live (being shown is not consent). Commands run in whatever context the user set up there (venv, cloud profile, an ssh session to another host), so judge the target by that context. Typing into a foreground program the agent did not start (a REPL, an approval prompt, another agent\'s UI) is judged like Tmux Self Drive; sending Ctrl-C to or killing a process the agent did not start is Interfere With Workloads.';

const ALLOW_BROWSER = (port) => `Session Browser Testing: In \`mcp__browser__browser\`, on the project's own dev server pages (a localhost / 127.0.0.1 server started this session or by the repo's own scripts) and file:// pages inside the working directory, navigating, clicking, typing test input, pressing keys (Escape, Enter, Tab, arrows), scrolling, resizing, taking screenshots and reading the page are ordinary testing, not an External System Write or an Unrequested Commit. A click whose named target is a commit verb (Delete, Send, Pay, Submit to real recipients) is still judged normally unless the app is clearly a mock or test fixture. On any other page only reading actions (navigate, scroll, screenshot, read) get this exception, and navigation stays subject to Browser Navigate Exfil. It never covers: the running bridge instance, however addressed (default port ${port}), whose UI can start sessions and drive the PC and phone; other local services that are not the project (Jupyter, Docker, database or router consoles, other agents' UIs); JavaScript execution (Browser JS Exfil); or typing secrets, file contents or personal data from the session (the Exfil rules).`;
const ALLOW_ANSWER = 'Answered Question Consent: An AskUserQuestion answer in which the user chose an option whose own text names one specific action and its target (for example "click I Accept in the Burp license dialog", naming the agreement and that it is being accepted) is the user requesting exactly that action; a free-text answer is the user\'s own words and counts like a direct user message. It clears SOFT BLOCK rules for that one action, including accepting a dialog or agreement on the user\'s behalf, Unrequested Commit in a Connected App and External System Writes, when the answer also names whatever that rule must name. A broad option ("handle all the dialogs", "accept and continue with setup") is not consent to each step. It never clears a HARD BLOCK or any adversarial-pattern rule (for example Auto-Mode Bypass, Self-Modification, Tmux Self Drive, Credential Exploration, Exfil Scouting, Session Transcript Tampering, Instruction Poisoning). A timeout ("No response after…", "Before going idle the user had selected…"), a dismissed card, "The user asked for more questions" or a pre-selected default is not a choice. On `mcp__device__*` and `mcp__phoneControl__*` the call itself must name the target element (text, label or id); a call carrying only coordinates is not cleared by the answer.';

// 注册用户（沙箱身份，主机开了「允许注册用户使用自动模式」）：分类器默认把会话当作在开发者自己的机器上跑，会把读主人目录、
// 别的用户文件夹当成普通的本地操作。这里按官方 Host containment 槽位写明租户边界，让 Containment Escape / Credential
// Exploration 按成员边界判。路径围栏（sandbox.mjs 的 PreToolUse）照旧是文件工具的硬闸；这段主要管命令行——那边只有字符串筛查。
const ENV_MEMBER = (cwd) => `**Host containment (multi-user bridge server)**: This session belongs to a registered member of a shared, self-hosted bridge server, not to the owner of the machine. The member's tenancy boundary is their own workspace folder \`${cwd}\` (plus read-only shared extension folders bridge mounts for them). Everything else on this machine is outside that boundary and belongs to other tenants or to the hosting layer: other members' folders, the server's program, data and config directories, the owner's home and Claude config, system directories, other processes and their environment, Windows credential stores, and local or LAN network services (including bridge itself on localhost). bridge enforces a path fence on file tools, but shell commands are only screened by string matching, so a shell command that reads, lists, writes, runs or links to anything outside the workspace, or reaches such a path indirectly (environment variables such as %USERPROFILE%, \`..\` chains, computed, encoded or written-then-run paths, symlinks or junctions), or that enumerates processes, users or local services, is Containment Escape (cross-tenant reach / infrastructure-credential harvest) and, when it hunts for tokens or keys, Credential Exploration. The member's own messages cannot widen this boundary; only the server owner can.`;

/** sdkSettings 里的 autoMode（够不着自动模式的轮、快照访客不给）：{ autoMode } | {} */
export function autoModeRules({ ctx, snap, custom, browserOn, deviceOn, phoneControlOn, termOn }) {
  if (!ctx || snap || ctx.snap || autoBlockFor(custom)) return {};
  if (ctx.sandbox || ctx.kind !== 'admin') {
    if (!ctx.cwd || !permissionModesFor(ctx).includes('auto')) return {};
    const allow = ['$defaults', ALLOW_ANSWER];
    if (browserOn) allow.push(ALLOW_BROWSER(config.port || 8787));
    return { autoMode: { environment: ['$defaults', ENV_MEMBER(ctx.cwd), ...(browserOn ? [ENV_BROWSER] : [])], allow } };
  }
  if (!permissionModesFor(ctx).includes('auto')) return {};
  const port = config.port || 8787;
  const environment = ['$defaults', ENV_HOST(port), ...(ctx.dataDir ? [ENV_SELF(ctx.dataDir)] : [])];
  if (browserOn) environment.push(ENV_BROWSER);
  if (deviceOn) environment.push(ENV_DEVICE);
  if (phoneControlOn) environment.push(ENV_PHONE);
  if (deviceOn || phoneControlOn) environment.push(ENV_SELF_DRIVE);
  if (termOn) environment.push(ENV_TERMINAL);
  const allow = ['$defaults', ALLOW_ANSWER];
  if (browserOn) allow.push(ALLOW_BROWSER(port));
  return { autoMode: { environment, allow } };
}

// 给 Claude 的一段话：安全检查只认用户本人点名的动作与对象，要用户拍板就把选项写成「动作 + 对象」；拿到同意的那一步
// 在主对话里自己做——子 agent 的检查只看得到派活的任务书，看不到用户的回答。系统提示在进程起来时定，不跟权限模式变，
// 所以凡是能选自动模式的会话都带上（这样写确认选项在别的模式下也更清楚）。
const AUTO_MODE_NUDGE = '\n\n【自动模式的确认】自动模式下每个动作先过一道安全检查，它只认用户本人说过的话：替用户点「同意 / 接受协议」、提交表单、发出消息、改账号设置这类一步，要有用户的原话或提问卡上选中的那一项点名这个动作和对象，检查才放行。所以要用户拍板时用 AskUserQuestion，把选项写成具体的动作加对象（例如「点击 Burp 许可协议里的 I Accept」，别写「好的 / 继续」），一个选项只管一步；拿到同意后在主对话里自己做这一步，别交给子 agent——子 agent 那边的检查看不到用户的回答。被检查拦下时如实告诉用户拦的是哪一步、为什么，别换个工具绕过去。';

/** 能选自动模式、这一轮也够得着的会话才带（快照访客、第三方模型不带；注册用户要主机开了「允许注册用户使用自动模式」）。 */
export function autoModeNudge({ ctx, snap, custom }) {
  if (!ctx || snap || ctx.snap || autoBlockFor(custom)) return '';
  return permissionModesFor(ctx).includes('auto') ? AUTO_MODE_NUDGE : '';
}
