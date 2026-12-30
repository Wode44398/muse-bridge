// Antigravity 分页设置存储：手机与桌面设置页共用同一份 JSON 数据面，落盘在身份专属 agy 目录下。

import path from 'node:path';
import { readJson, writeJson } from '@bridge/core/jsonfile.mjs';
import {
  AGY_MODEL_DEFAULT, AGY_EFFORT_DEFAULT, AGY_MODE_DEFAULT,
} from '@bridge/core/config/capabilities.mjs';
import { normalizeAgyPath, foldAgyPath } from './paths.mjs';
import { agyDebugPrompt } from './debug-mode.mjs';

// 子进程本地工具（媒体 / 界面 / 手机文件）的系统提示：只留跨工具路由边界，操作与参数细节在常驻工具说明与 tool_docs 里。
// 不进用户可编辑文本，避免保存设置时锁死旧措辞或工具关闭后仍残留提示。
const LOCAL_TOOL_HINTS = Object.freeze({
  media: '- 【生成媒体】选模型、改图 / 参考图、调模型参数，或生成视频、配音、音乐时用 bridge 的 media 工具（进阶参数与素材角色先调 action:"models" 查；未跑完返回任务 id 时用 action:"result" 取，别重发以免重复计费）；普通出一张图仍用自带的生图。',
  ui: '- 【界面引导】仅在用户明确要求带去某页面、或帮他打开某文件/文件夹时用 bridge 的 ui 工具；平时边做边展示成品用 workspace(action:"preview")。',
  phone: '',
});
export function bridgeLocalToolsHint(categories = ['media', 'ui', 'phone']) {
  return ['media', 'ui', 'phone'].filter((c) => categories.includes(c)).map((c) => LOCAL_TOOL_HINTS[c]).filter(Boolean).join('\n');
}
export const BRIDGE_TOOLS_PROMPT_HINT = bridgeLocalToolsHint();
// 旧版默认提示里的那一行（任何一版措辞）：读设置时剥掉
const LEGACY_BRIDGE_HINT_RE = /^[ \t]*- 如当前会话挂载了 bridge 工具集：.*(?:\r?\n|$)/gm;
export function stripLegacyBridgeHint(text) {
  return String(text ?? '').replace(LEGACY_BRIDGE_HINT_RE, '').replace(/\s+$/, '');
}

// agy 自带的生图（image-generator 子代理）：经 bridge 接入时回报由 background.mjs 在轮末接力唤醒，
// 必须明说派出去就结束这一轮，否则模型会去轮询或让用户稍后再问。
// 交付链接写全，不指向可编辑追加提示里的交付规则：用户改掉或清空那段时这里照样成立。
// 附带图片的压缩说明不在这里：只在带图的轮次随附件清单行内标注（agents/agy/prompt-blocks.mjs）。
export const NATIVE_IMAGE_HINT = '- 【生成图片】普通出一张图用自带的 image-generator 子代理（invoke_subagent）：写清画面要求交给它后直接结束这一轮——回报会自动送回唤醒你（首行是图片绝对路径），不用轮询、也别请用户再发消息；产物原位保留不改名，回复里用 [文件名](绝对路径) 交付。';

export const DEFAULT_SYSTEM_PROMPT_APPEND = [
  '- 默认使用简体中文与用户沟通（代码标识符、命令行与专有名词保持原样）。',
  '- 当前会话的工作目录即用户的项目工作空间，读写代码与运行命令默认在此目录内进行；破坏性操作前先向用户确认。',
  '- 向用户交付生成的文档、图片、音视频、归档或网页文件时，在回复正文中附上标准 Markdown 文件链接（例如 [文件名](绝对路径)），以便界面自动提取并渲染可预览、可下载的附件卡片。',
].join('\n');

export const DEFAULT_BRIDGE_TOOLS = Object.freeze({
  enabled: true,
  media: true,
  ui: true,
  phoneFiles: true,
  // 服务端工具中枢（mcp/hub.mjs）各组
  bridgeOps: true,
  browser: true,
  terminal: true,
  workspace: true,
  device: true,
  visualize: true,
  search: true,
  sessions: true,
  phoneControl: true,
  pr: true,
  projectMemory: true,
  pluginTools: true,
  remoteConnectors: true,
});

export const BRIDGE_TOOL_KEYS = Object.freeze(Object.keys(DEFAULT_BRIDGE_TOOLS));

// 中枢各组的系统提示：MCP 工具在 agy 里全量常驻，这里只留跨工具分工边界与高危护栏，不重复抄写子动作与参数。
export const HUB_PROMPT_HINTS = Object.freeze({
  bridge: '- 【bridge 本身】查 app 功能或操作参数先用 manual（手册没有就当没有），操作 app 用 call；删除、花钱、不可撤回的先征得同意。sessions.* / chat.* 默认管 Claude 分页的会话，管 Antigravity 会话必须传 agent:"agy"，且别往当前正在跑的本会话发消息。排查 bridge 自身 bug 先 call feedback.diagnose，确认且用户同意后再 feedback.report。',
  browser: '- 【侧边浏览器】browser 驱动右侧「浏览器」卡片里的同屏实例；改了前端界面或样式必须主动用它打开、截图、查 console，并按手机 / 平板 / 桌面三档看布局，别只凭构建通过宣布完成。',
  terminal: '- 【共享终端】terminal 与用户右侧「终端」卡片共用同一个 shell（双方实时互见）；用户说「看我终端」直接 read，接管交互程序或需同屏演示时才用它，普通命令用你自己的命令工具。',
  workspace: '- 【工作区协同】用户指「我正在看的这个文件 / 帮我改这里」时先 workspace(action:"view")，若 dirty:true 先 draft 取未保存草稿再改；一轮做完有成品时可 preview 一次（别每改一下都弹）。',
  device: '- 【用户的电脑】你自带的读写与命令跑在 bridge 服务器上；操作用户本人的电脑一律走 device_*。这是用户的真实电脑：只做被要求的事，发送、删除、下单、改安全设置前先确认。',
  visualize: '',
  search: '- 【统一搜索】需要中文检索或使用模型中心配置的搜索链时，可直接调用 web_search（mcp_bridge_web_search），按优先级自动选路与故障回退。',
  sessions: '- 【会话协作】仅在用户明说要另开会话 / 并行处理时用 sessions(action:"start") 派活：默认开 Claude 会话，agent 可换成别的 agent（Antigravity / Codex / dimensio，能用哪几家看参数枚举）；它看不到当前对话，prompt 与 background 须写全；派完别轮询，汇报会自动转回唤醒你。已开出的子会话要换模型 / 思考档用 sessions(action:"configure")，要停下用 sessions(action:"stop")，不必停掉重开。',
  phone: '- 【手机操控】操作用户的安卓手机用 phone_control；发消息、下单、删除等不可撤回动作若用户原话未指明对象与内容，先 action:"confirm" 确认，绝不完成支付或转账。',
  pr: '- 【拉取请求】gh pr create 后单独一行写 <pr-created>PR链接</pr-created> 自动绑定；之后看状态用 pr(action:"status") 代替轮询 gh pr checks，把基线分支并进来用 pr(action:"sync_base")；用户没要求别开自动修复或自动合并。',
  project: '- 【项目记忆】project_memory 读写本项目（同一 Antigravity 项目或同一文件夹里的会话共用）的共享记忆：开工前可先读 MEMORY.md 索引；定下的决定、约定、用户的长期偏好、踩过的坑写进去，进度流水不写。',
  plugins: '',
  remote: '- 【远程连接器】ext_* 来自用户接的远程连接器；报「要求登录 / 已过期」时请用户去 设置 › 技能与连接器 › 连接器 重新授权。',
});

const VALID_MODES = new Set(['default', 'accept-edits', 'auto', 'plan', 'bypass']);
const VALID_THEMES = new Set(['azure', 'daylight', 'system']);
const VALID_FONT_SIZES = new Set(['sm', 'md', 'lg']);

const FONT_SCALE_BY_SIZE = { sm: 92, md: 100, lg: 110 };

export const DEFAULT_AGY_SETTINGS = Object.freeze({
  defaultModel: AGY_MODEL_DEFAULT,
  defaultThoughtLevel: AGY_EFFORT_DEFAULT,
  defaultMode: AGY_MODE_DEFAULT,
  defaultCwd: '',
  defaultProjectId: '',
  additionalDirectories: Object.freeze([]),
  systemPromptAppend: DEFAULT_SYSTEM_PROMPT_APPEND,
  bridgeTools: DEFAULT_BRIDGE_TOOLS,
  theme: 'system',
  particles: true,
  fontSize: 'md',
  fontScale: 100,
  // 自动压缩点（占官方压缩线的比例，用量弹层的滑块）；null = 官方那条线，也是最大值。只对主机账号生效（compact.mjs）
  compactFrac: null,
  // 调试模式：只对主机管理员生效（判定在 debug-mode.mjs 的 agyDebugOn）
  debugMode: false,
});

function settingsFile(agyDir) {
  return path.join(agyDir, 'settings.json');
}

function normalizeAdditionalDirs(rawDirs) {
  if (!Array.isArray(rawDirs)) return [];
  const seen = new Set();
  const out = [];
  for (const item of rawDirs) {
    if (typeof item !== 'string' || !item.trim()) continue;
    const norm = normalizeAgyPath(item.trim());
    if (!norm) continue;
    const key = foldAgyPath(norm);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(norm);
    if (out.length >= 16) break;
  }
  return out;
}

function inferFontSize(raw = {}) {
  if (VALID_FONT_SIZES.has(raw.fontSize)) return raw.fontSize;
  const scale = Number(raw.fontScale);
  if (Number.isFinite(scale)) {
    if (scale <= 95) return 'sm';
    if (scale >= 106) return 'lg';
  }
  return 'md';
}

function normalizeBridgeTools(raw) {
  const b = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    enabled: b.enabled !== false,
    media: b.media !== false,
    ui: b.ui !== false,
    phoneFiles: b.phoneFiles !== false,
    bridgeOps: b.bridgeOps !== false,
    browser: b.browser !== false,
    terminal: b.terminal !== false,
    workspace: b.workspace !== false,
    device: b.device !== false,
    visualize: b.visualize !== false,
    sessions: b.sessions !== false,
    phoneControl: b.phoneControl !== false,
    pr: b.pr !== false,
    projectMemory: b.projectMemory !== false,
    pluginTools: b.pluginTools !== false,
    remoteConnectors: b.remoteConnectors !== false,
  };
}

const DAEMON_PSEUDO_RE = /(?:^|[\\/])daemon-cwd(?:[\\/]|$)/i;

/**
 * 随会话带给 agy 的说明，按名字分段：[[段名, 文字]…]（段名见 prompt/sections.mjs）。
 * extensionInstructions 可以是一整段文字，也可以是已经带名字的几段。
 */
export function agyPromptParts(settings = {}, {
  hasBridgeTools = false,
  localCategories = null,
  hubGroups = [],
  extensionInstructions = '',
  cwd = '',
  additionalDirectories = [],
  // 这个会话带不带 agy 自带的工具（自带生图靠它的子代理）
  builtInTools = true,
  // 调试模式这一轮是否生效（调用方按身份判过，见 debug-mode.mjs 的 agyDebugOn）
  debug = false,
} = {}) {
  const parts = [];
  const put = (name, text) => { if (text) parts.push([name, text]); };
  const base = typeof settings?.systemPromptAppend === 'string'
    ? stripLegacyBridgeHint(settings.systemPromptAppend).trim()
    : DEFAULT_SYSTEM_PROMPT_APPEND;
  put('custom', base);
  if (builtInTools) put('nativeImage', NATIVE_IMAGE_HINT);
  if (hasBridgeTools) {
    // localCategories：这一轮子进程实际列出的本地工具类别（media / ui / phone）；没传按全开（老调用方）
    put('media', bridgeLocalToolsHint(Array.isArray(localCategories) ? localCategories : undefined));
  }
  if (hasBridgeTools) {
    for (const key of hubGroups) put(key, HUB_PROMPT_HINTS[key]);
    // 体量大的 bridge 工具给的是精简版定义，完整说明现取
    if (hubGroups.length) {
      put('toolDocs', '- 【工具说明】标有「精简版说明」的 bridge 工具，首次调用或参数拿不准时先调 tool_docs(name:"工具名")。');
    }
  }
  for (const [name, text] of Array.isArray(extensionInstructions) ? extensionInstructions : [['extensions', extensionInstructions]]) put(name, text);

  // agy acp 会在系统环境信息的 Active Workspaces 首位与 Command Working Directory 填入常驻进程 cwd（daemon-cwd），
  // 必须将本会话真实项目绝对路径明确注入提示词，避免模型首轮按 daemon-cwd 猜测文件位置。
  const cleanCwd = cwd ? normalizeAgyPath(cwd) : '';
  if (cleanCwd && !DAEMON_PSEUDO_RE.test(cleanCwd)) {
    put('cwd',
      `- 【当前会话工作目录】：\`${cleanCwd}\`（若环境信息中同时列出 \`daemon-cwd\`，它仅为常驻进程的只读空占位目录，严禁读写或进入 \`daemon-cwd\`）。所有文件读写、编辑、搜索及相对路径一律以 \`${cleanCwd}\` 为基准并使用其下的完整绝对路径；执行终端命令时以此目录为工作空间。`
    );
  }
  if (Array.isArray(additionalDirectories) && additionalDirectories.length > 0) {
    const cleanExtra = normalizeAdditionalDirs(additionalDirectories).filter((d) => !DAEMON_PSEUDO_RE.test(d));
    if (cleanExtra.length > 0) {
      put('dirs', `- 已授权附加工作目录：${cleanExtra.map((d) => `\`${d}\``).join('、')}。`);
    }
  }
  // 调试模式放最末尾：离对话最近、优先级最高
  if (debug) put('debug', agyDebugPrompt({ bridgeCall: hasBridgeTools && hubGroups.includes('bridge') }));
  return parts;
}

export const joinPromptParts = (parts) => parts.map(([, text]) => text).join('\n');
export const buildEffectiveAgySystemPrompt = (settings, o) => joinPromptParts(agyPromptParts(settings, o));

export function sanitizeAgySettings(raw = {}) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const defaultModel = typeof s.defaultModel === 'string' && s.defaultModel.trim()
    ? s.defaultModel.trim().slice(0, 120)
    : DEFAULT_AGY_SETTINGS.defaultModel;
  const defaultThoughtLevel = typeof s.defaultThoughtLevel === 'string' && s.defaultThoughtLevel.trim()
    ? s.defaultThoughtLevel.trim().slice(0, 40)
    : DEFAULT_AGY_SETTINGS.defaultThoughtLevel;
  const defaultMode = VALID_MODES.has(s.defaultMode) ? s.defaultMode : DEFAULT_AGY_SETTINGS.defaultMode;
  const defaultCwd = typeof s.defaultCwd === 'string' ? s.defaultCwd.trim().slice(0, 500) : '';
  const defaultProjectId = typeof s.defaultProjectId === 'string' ? s.defaultProjectId.trim().slice(0, 80) : '';
  const additionalDirectories = normalizeAdditionalDirs(s.additionalDirectories);
  const systemPromptAppend = typeof s.systemPromptAppend === 'string'
    ? stripLegacyBridgeHint(s.systemPromptAppend).slice(0, 8000)
    : DEFAULT_SYSTEM_PROMPT_APPEND;
  const bridgeTools = normalizeBridgeTools(s.bridgeTools);
  const theme = VALID_THEMES.has(s.theme) ? s.theme : DEFAULT_AGY_SETTINGS.theme;
  const particles = s.particles !== false;
  const fontSize = inferFontSize(s);
  const fontScale = FONT_SCALE_BY_SIZE[fontSize] || 100;
  const compactFrac = typeof s.compactFrac === 'number' && s.compactFrac > 0 && s.compactFrac < 1 ? s.compactFrac : null;
  const debugMode = s.debugMode === true;

  return {
    defaultModel,
    defaultThoughtLevel,
    defaultMode,
    defaultCwd,
    defaultProjectId,
    additionalDirectories,
    systemPromptAppend,
    bridgeTools,
    theme,
    particles,
    fontSize,
    fontScale,
    compactFrac,
    debugMode,
  };
}

export function loadAgySettings(agyDir) {
  if (!agyDir) return sanitizeAgySettings({});
  return sanitizeAgySettings(readJson(settingsFile(agyDir), {}));
}

export function saveAgySettings(agyDir, patch = {}) {
  const current = loadAgySettings(agyDir);
  const cleanPatch = patch && typeof patch === 'object' ? { ...patch } : {};
  if (cleanPatch.fontSize && VALID_FONT_SIZES.has(cleanPatch.fontSize) && cleanPatch.fontScale === undefined) {
    cleanPatch.fontScale = FONT_SCALE_BY_SIZE[cleanPatch.fontSize];
  }
  if (cleanPatch.bridgeTools && typeof cleanPatch.bridgeTools === 'object' && !Array.isArray(cleanPatch.bridgeTools)) {
    cleanPatch.bridgeTools = { ...current.bridgeTools, ...cleanPatch.bridgeTools };
  }
  const merged = sanitizeAgySettings({
    ...current,
    ...cleanPatch,
  });
  if (agyDir) writeJson(settingsFile(agyDir), merged, 2);
  return merged;
}
