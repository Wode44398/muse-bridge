// Antigravity 工具清单的体量账：bridge 给 agy 的全部工具（子进程本地的媒体 / 界面 / 手机文件 + 服务端中枢各组）
// 在这里精简、合并、按份额取舍。纯函数、不引服务端模块——stdio 子进程（agy-bridge-server.mjs）也引它。
//
// agy 对一个会话里的全部工具声明（自带工具 + 所有 MCP 服务的工具）有一个总上限，超了就从体量最大的工具开始整个丢掉，
// 不报错，模型根本不知道有这个工具。11-24 对照（会话库 gen_metadata 里 agy 自己记的每个工具的体量）：自带约 7400、
// context7 约 1800、bridge 约 23200，合计约 3.25 万时 device_browser（全场最大，约 2300）被丢；合计约 3.11 万时全都在——
// 上限在两者之间（多半是 3.2 万）。bridge 每加一个工具都往上挤，最先被挤掉的偏偏是最大、最常用的浏览器。所以三层：
//   1. 精简：体量大的工具只给一句话 + 精简参数表，完整说明经 tool_docs 现取（中枢与子进程本地工具同一口径）；
//   2. 合并：同族的几样小工具合成一个按 action 分派的工具（每个工具在 agy 那头另有约 110 的固定开销）；
//   3. 份额：bridge 自己的总量夹在 AGY_BRIDGE_SHARE 以内，超了按先后让出不常用的；浏览器 / 终端 / 工作区 / 电脑这几样永远不让。

export const AGY_DOCS_TOOL = 'tool_docs';

// ── 体量估算 ──────────────────────────────────────────────────────────────────
/** 粗估 token（中文按字计重）。 */
export function agyTokenEstimate(v) {
  const s = typeof v === 'string' ? v : JSON.stringify(v ?? '');
  const wide = (s.match(/[^\x00-\x7f]/g) || []).length;
  return Math.round((s.length - wide) * 0.25 + wide * 0.9);
}

/**
 * 一个工具在 agy 那头占的声明体量（agy 自己的计数口径）。用 11-24 那份会话记录的 45 个 bridge 工具标定：
 * agy 记的数 ≈ 1.31 × 粗估 + 110（固定开销：名字、包装），总量误差约 +1%（略偏大，偏保守）。
 */
export function agyDeclUnits(tool) {
  return Math.round(1.31 * (agyTokenEstimate(tool?.description || '') + agyTokenEstimate(tool?.inputSchema || {})) + 110);
}

// ── 精简 ────────────────────────────────────────────────────────────────────
const COMPACT_OVER = 450;   // 粗估超过这个数的工具才精简
// device_browser 与同场的 browser 参数完全同构：只留自身特有字段的短说明，其余字段走纯类型骨架，给全场最大的工具减重
const DEVICE_BROWSER_OWN_KEYS = new Set(['action', 'actions', 'device', 'browser']);
// Zod 转 JSON Schema 时附带的非语义校验元字段（如 z.int() 的 ±MAX_SAFE_INTEGER）：剥掉既省声明体积，也避免虚增份额估算
const DROP_SCHEMA_KEYS = new Set(['$schema', 'propertyNames']);
const isSafeIntBound = (k, v) => (k === 'minimum' || k === 'maximum') && typeof v === 'number' && Math.abs(v) >= 9007199254740991;

// 正则类关键字：agy 是 Go 写的，按 RE2 校验参数表里的正则，一条不认（先行断言 (?! 、反向引用、\uXXXX……）就整个工具箱
// 构建失败、整轮报 building toolbox（bridge#17 / #18：Cloudflare 官方连接器的 ^(?!\.\.?$)）。JS 正则和 RE2 的差异太多、
// 逐条判不全，所以一律不交给 agy：pattern 挪进该参数的说明里（模型照样知道格式），键本身就是正则的 patternProperties 整个去掉。
const PATTERN_HINT_MAX = 120;
function withPatternHint(node, pattern) {
  if (pattern.length > PATTERN_HINT_MAX) return;
  const hint = `pattern: ${pattern}`;
  node.description = typeof node.description === 'string' && node.description ? `${node.description} (${hint})` : hint;
}

export function stripSchemaNoise(schema) {
  let changed = false;
  const walk = (o) => {
    if (Array.isArray(o)) {
      const next = o.map(walk);
      return next.some((v, i) => v !== o[i]) ? next : o;
    }
    if (!o || typeof o !== 'object') return o;
    let dirty = false;
    let droppedPattern = null;
    let droppedPatternProps = false;
    const r = {};
    for (const [k, v] of Object.entries(o)) {
      if (DROP_SCHEMA_KEYS.has(k) || isSafeIntBound(k, v)) { dirty = true; changed = true; continue; }
      // 只认关键字位置上的（值是字符串 / 对象）；properties 里名叫 pattern 的参数是对象、走下面的正常递归，不受影响
      if (k === 'pattern' && typeof v === 'string') { droppedPattern = v; dirty = true; changed = true; continue; }
      if (k === 'patternProperties' && v && typeof v === 'object' && !Array.isArray(v)) { droppedPatternProps = true; dirty = true; changed = true; continue; }
      const nv = walk(v);
      if (nv !== v) dirty = true;
      r[k] = nv;
    }
    if (droppedPattern != null) withPatternHint(r, droppedPattern);
    // 去掉 patternProperties 后若还禁额外字段，原本靠它放行的键就成了「不允许」：一并放开
    if (droppedPatternProps && r.additionalProperties === false) delete r.additionalProperties;
    return dirty ? r : o;
  };
  const out = walk(schema);
  return changed ? out : schema;
}

// 精简版只留说明的第一段、最多这么长：合并工具的总说明（AGY_TOOL_FAMILIES）要写成一段且不超过它，不然会被截掉后半句
export const COMPACT_DESC_MAX = 260;
export const firstPara = (text, max = COMPACT_DESC_MAX) => {
  const p = String(text || '').split('\n').map((x) => x.trim()).find(Boolean) || '';
  return p.length > max ? p.slice(0, max).replace(/[，,；;。.\s]*$/, '') + '…' : p;
};
// batch 单步的字段骨架：只留字段名与类型（不带说明、不带枚举，单步 action 的枚举另留）。
// agy 把对象的 properties 当成封闭表：没列的字段一律「additional properties not allowed」，在 agy 那头就拒了，
// 根本到不了 bridge。所以字段名一个都不能省。
function fieldSkeleton(v) {
  if (!v || typeof v !== 'object') return {};
  if (Array.isArray(v.anyOf)) return { anyOf: v.anyOf.map(fieldSkeleton) };
  const out = {};
  if (v.type) out.type = v.type;
  if (v.type === 'array') out.items = fieldSkeleton(v.items);
  if (v.type === 'object' && v.properties) out.properties = Object.fromEntries(Object.entries(v.properties).map(([k, x]) => [k, fieldSkeleton(x)]));
  return out;
}
// 参数表精简：只留结构（类型、枚举、必填），参数说明只留 30 字以内的；batch 单步只留字段骨架（见上）
function compactSchema(schema, { keepDescKeys = null } = {}) {
  const walk = (o, depth, propKey = '') => {
    if (Array.isArray(o)) return o.map((x) => walk(x, depth, propKey));
    if (!o || typeof o !== 'object') return o;
    const r = {};
    for (const [k, v] of Object.entries(o)) {
      if (DROP_SCHEMA_KEYS.has(k) || isSafeIntBound(k, v)) continue;
      if (k === 'description') {
        const allowKey = !keepDescKeys || keepDescKeys.has(propKey);
        if (depth > 0 && allowKey && typeof v === 'string' && v.length <= 30) r[k] = v;
        continue;
      }
      r[k] = k === 'properties'
        ? Object.fromEntries(Object.entries(v || {}).map(([pk, pv]) => [pk, walk(pv, depth + 1, depth === 0 ? pk : propKey)]))
        : walk(v, depth, propKey);
    }
    return r;
  };
  const out = walk(schema, 0);
  // 单步能用哪些动作要留着：设备的批内动作和单步不是同一张表（批里能截图、不能 launch），不留模型只能撞校验
  const steps = schema?.properties?.actions;
  if (steps?.items?.properties) {
    const props = steps.items.properties;
    const stepActions = props.action?.enum;
    const fields = Object.fromEntries(Object.entries(props).map(([k, v]) => [k, fieldSkeleton(v)]));
    if (Array.isArray(stepActions)) fields.action = { type: 'string', enum: stepActions };
    out.properties.actions = {
      type: 'array',
      description: '多步：每步一个对象，字段同单步调用',
      items: { type: 'object', properties: fields, ...(steps.items.required ? { required: steps.items.required } : {}) },
      ...(steps.maxItems ? { maxItems: steps.maxItems } : {}),
    };
  }
  return out;
}
export function compactAgyTool(tool) {
  const cleanSchema = stripSchemaNoise(tool.inputSchema);
  const cost = agyTokenEstimate(tool.description) + agyTokenEstimate(cleanSchema);
  if (cost <= COMPACT_OVER) {
    return cleanSchema === tool.inputSchema ? tool : { ...tool, inputSchema: cleanSchema };
  }
  return {
    ...tool,
    description: `${firstPara(tool.description)}\n（精简版说明：动作、参数含义与注意事项先调 ${AGY_DOCS_TOOL}(name:"${tool.name}") 看完整说明。）`,
    inputSchema: compactSchema(cleanSchema, tool.name === 'device_browser' ? { keepDescKeys: DEVICE_BROWSER_OWN_KEYS } : undefined),
  };
}

// ── 合并 ────────────────────────────────────────────────────────────────────
// 合成一个工具的几族：对外只剩 name，action 映射回原工具名（同前缀族去 prefix，异名族走 actions 表）。
// 审批、手动允许、通知与界面文案一律先换回原工具名再判（memberToolName），口径与合并前完全一样。
// 成员自己也有叫 action 的参数时（manage_session 的 info / rename / delete…），合并工具里的 action 已经用来选成员，
// 那个参数换个名字露出来（renames：{ 成员: { 合并工具里的名字: 成员的参数名 } }），执行前换回去（expandFamilyCall）。
// 前端 web/src/lib/agy/logic.js 的 FAMILY_PREFIX / FAMILY_ACTIONS 是同一张表（改这里要一起改）。
export const AGY_TOOL_FAMILIES = Object.freeze([
  {
    name: 'pr',
    prefix: 'pr_',
    members: ['pr_status', 'pr_bind', 'pr_unbind', 'pr_sync_base', 'pr_set_monitor', 'pr_set_auto_merge'],
    description: '这个会话绑定的拉取请求（PR），按 action 分：status 看 PR 与 CI、评审、可否合并（别循环跑 gh pr checks）；bind / unbind 绑定或不再跟踪某个 PR（url）；sync_base 在本机把基线分支合进当前分支（不推送，有冲突解决后 commit，或 abort:true 放弃）；set_monitor 自动修复开关（auto_fix）；set_auto_merge 就绪后自动合并开关（enabled）。后两样用户没要求就别开，开时会先问用户。',
  },
  {
    name: 'project_memory',
    prefix: 'project_memory_',
    members: ['project_memory_read', 'project_memory_write', 'project_memory_delete'],
    description: '这个项目的共享记忆（同一个 Antigravity 项目或同一个文件夹里的会话共用，存在 bridge 里），按 action 分：read 不带 name 列出全部并读 MEMORY.md 索引、带 name 读一篇；write 整篇写入一篇（name 以 .md 结尾，content 为全文）；delete 删一篇。',
  },
  {
    name: 'phone_files',
    prefix: 'phone_',
    members: ['phone_list', 'phone_read', 'phone_write', 'phone_scan', 'phone_delete'],
    description: '发起这次对话的那台手机上【系统选择器已授权的文件夹】里的文件，按 action 分：list 列一层目录（path 留空列出已授权根位置 @rN）；read 读文件（默认 utf8，二进制用 encoding:"base64"）；write 覆盖写入；scan 递归找大文件（minSizeMB、limit）；delete 删除（不可撤回，先向用户列出路径与体积并得到确认）。访问不了 Android/data 等私有缓存。',
  },
  {
    name: 'media',
    prefix: 'media_',
    members: ['media_image', 'media_video', 'media_speech', 'media_music', 'media_result', 'media_models'],
    description: '使用 Bridge Media Studio 生成或查询媒体，按 action 分：image 生成或改图片（普通出一张图用自带 image-generator；改图/参考图用 inputs，续改用 continueFrom）；video 生成视频（按秒计费，用户未明说先确认）；speech 文字合成语音；music 生成音乐（按次计费，用户未明说先确认）；result 按任务 id（job）取尚未跑完的生成结果，勿重发；models 查询可用模型、支持素材与 params 参数表。',
  },
  {
    name: 'ui',
    prefix: 'ui_',
    members: ['ui_view', 'ui_open', 'ui_toast'],
    description: '查看或引导用户的 Bridge 界面，按 action 分：view 查看当前所在分页、打开的文件夹与预览文件；open 在用户要求引导或展示时打开分页、会话、文件或文件夹（page / session / file / folder 四选一；file / folder 相对当前会话工作目录，人在 Antigravity 页时于右侧文件卡打开）；toast 弹出底部短提示（text）。',
  },
  {
    name: 'sessions',
    prefix: '',
    actions: Object.freeze({
      start: 'start_session',
      send: 'send_message',
      list: 'list_sessions',
      read: 'read_session',
      dismiss: 'dismiss_task',
      configure: 'configure_session',
      stop: 'stop_session',
      manage: 'manage_session',
    }),
    members: ['start_session', 'send_message', 'list_sessions', 'read_session', 'dismiss_task', 'configure_session', 'stop_session', 'manage_session'],
    renames: Object.freeze({ manage_session: Object.freeze({ op: 'action' }) }),
    description: '开或管 Claude/Antigravity/Codex/dimensio 会话，按 action：start 开会话（仅用户要另开或并行时；看不到本对话，title/prompt/background 必填；汇报自动转回勿轮询）；send 发消息；list 列会话；read 读回复；dismiss 撤卡；configure 改设置（model/effort，权限等写 settings；只给 to 列可改项）；stop 停这一轮；manage 按 op：rename/archive/delete/answer 等。',
  },
]);
const FAMILY_BY_NAME = new Map(AGY_TOOL_FAMILIES.map((f) => [f.name, f]));
const FAMILY_OF_MEMBER = new Map(AGY_TOOL_FAMILIES.flatMap((f) => f.members.map((m) => [m, f])));

export const familyOf = (name) => FAMILY_BY_NAME.get(String(name || '')) || null;
export const familyOfMember = (name) => FAMILY_OF_MEMBER.get(String(name || '')) || null;

export function actionOfMember(fam, memberName) {
  if (!fam || !memberName) return '';
  if (fam.actions) {
    for (const [act, m] of Object.entries(fam.actions)) if (m === memberName) return act;
    return '';
  }
  return memberName.startsWith(fam.prefix) ? memberName.slice(fam.prefix.length) : '';
}

export function familyActions(fam, memberNames = fam?.members || []) {
  return memberNames.map((m) => actionOfMember(fam, typeof m === 'string' ? m : m?.name)).filter(Boolean);
}

/** 合并工具的一次调用 → { member: 原工具名（action 不认识时为 ''）, args: 去掉 action 的参数 }；不是合并工具返回 null。 */
export function expandFamilyCall(name, args = {}) {
  const fam = familyOf(name);
  if (!fam) return null;
  const a = args && typeof args === 'object' ? args : {};
  const { action, ...rest } = a;
  const act = String(action || '').trim().toLowerCase();
  const member = fam.actions
    ? (fam.actions[act] || '')
    : (act && fam.members.includes(fam.prefix + act) ? fam.prefix + act : '');
  const ren = member && fam.renames ? fam.renames[member] : null;
  if (ren) {
    for (const [outer, inner] of Object.entries(ren)) {
      if (!(outer in rest)) continue;
      rest[inner] = rest[outer];
      delete rest[outer];
    }
  }
  return { family: fam, member, args: rest };
}

/** 合并工具里露出来的参数名 → 成员自己的参数名（没改名的原样）。tool_docs 给成员说明补注用。 */
export function renamedArgsOf(fam, memberName) {
  return (fam && fam.renames && fam.renames[memberName]) || null;
}

/** 审批 / 文案用的工具名：合并工具按 action 换回原工具名，action 不认识就原样（按合并名判，偏保守）；其余原样。 */
export function memberToolName(name, args) {
  const x = expandFamilyCall(name, args);
  return x && x.member ? x.member : String(name || '');
}

/**
 * 把清单里同族的工具换成一个合并工具（放在族里第一个成员的位置）。参数表 = action 枚举 + 各成员参数的并集
 *（agy 把 properties 当封闭表，一个字段名都不能少）；成员各自的必填项由执行时的原工具校验。族里一个成员都没有就不出现。
 */
export function mergeFamilies(tools) {
  const out = [];
  const done = new Set();
  for (const t of tools) {
    const fam = familyOfMember(t.name);
    if (!fam) { out.push(t); continue; }
    if (done.has(fam.name)) continue;
    done.add(fam.name);
    const members = fam.members.map((n) => tools.find((x) => x.name === n)).filter(Boolean);
    const properties = { action: { type: 'string', enum: familyActions(fam, members) } };
    for (const m of members) {
      const clean = stripSchemaNoise(m.inputSchema);
      const outerOf = Object.fromEntries(Object.entries(renamedArgsOf(fam, m.name) || {}).map(([outer, inner]) => [inner, outer]));
      for (const [k0, v] of Object.entries(clean?.properties || {})) {
        const k = outerOf[k0] || k0;
        if (k !== 'action' && !(k in properties)) properties[k] = v;
      }
    }
    const { name: _n, description: _d, inputSchema: _s, annotations: _a, ...extra } = t;   // _group 这类内部字段沿用第一个成员的
    out.push({ ...extra, name: fam.name, description: fam.description, inputSchema: { type: 'object', properties, required: ['action'] }, _members: members });
  }
  return out;
}

// ── 份额 ────────────────────────────────────────────────────────────────────
export const AGY_DECL_LIMIT = 32_000;      // agy 单会话工具声明总上限（推定，见文件头）
// bridge 自己这一份：上限减去 agy 自带工具（约 7400，随 agy 版本涨）、用户自己的 MCP（context7 约 1800）再留约 1700 余量
export const AGY_BRIDGE_SHARE = 21_000;

// 永远不让的：缺了它们 agy 就做不成「看网页 / 动电脑 / 跑命令」这类主活
const NEVER_YIELD = new Set([
  'browser', 'device_browser', 'terminal', 'workspace', 'manual', 'call', AGY_DOCS_TOOL,
  'device_devices', 'device_inspect', 'device_act', 'device_shell', 'device_files', 'device_ports',
]);
// 成对才有用的，要让一起让（会话协作、媒体等同族工具已合并成一个，见上面 AGY_TOOL_FAMILIES）
const unitOf = (name) => (name.startsWith('visualize_') ? 'visualize' : name);
// 先让的排前面（媒体合并后整族一起让：让它之前先让掉插件与远程连接器）
const YIELD_ORDER = ['pr', 'project_memory', 'phone_files', 'ui', 'plugin_', 'ext_', 'media', 'visualize', 'sessions'];
function yieldRank(unit) {
  const i = YIELD_ORDER.findIndex((k) => (k.endsWith('_') ? unit.startsWith(k) : unit === k));
  return i < 0 ? YIELD_ORDER.length : i;
}

/**
 * 把清单夹进份额：总量（agyDeclUnits 之和）超了就按 YIELD_ORDER 整组让出（同一档里先让大的），直到不超。
 * 返回 { tools: 留下的（原顺序）, withheld: 让出的名字, total: 留下的总量 }。
 */
export function fitBridgeShare(tools, share = AGY_BRIDGE_SHARE) {
  let total = tools.reduce((a, t) => a + agyDeclUnits(t), 0);
  if (total <= share) return { tools, withheld: [], total };
  const units = new Map();
  for (const t of tools) {
    if (NEVER_YIELD.has(t.name)) continue;
    const u = unitOf(t.name);
    const e = units.get(u) || { unit: u, names: [], size: 0 };
    e.names.push(t.name);
    e.size += agyDeclUnits(t);
    units.set(u, e);
  }
  const order = [...units.values()].sort((a, b) => yieldRank(a.unit) - yieldRank(b.unit) || b.size - a.size);
  const withheld = new Set();
  for (const u of order) {
    if (total <= share) break;
    for (const n of u.names) withheld.add(n);
    total -= u.size;
  }
  return { tools: tools.filter((t) => !withheld.has(t.name)), withheld: [...withheld], total };
}
