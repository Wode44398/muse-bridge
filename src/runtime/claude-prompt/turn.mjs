// 预设怎么落到一轮上：这一轮用哪套（会话记着的 → 请求选的 → 文件夹指派 → 默认）、拼出来是什么、给 SDK 换哪些参数。
//
// 两条道：
//  · 工具照旧（tools = 'all'）：普通一轮，只换系统提示词与几样开关。CLAUDE.md 与记忆索引由 CLI 自己载入。
//  · 工具收窄（write / read / none）：走净室（claude-modes.mjs 的 cleanQueryOptions），CLI 什么都不载入，
//    提示词里该有的全由这里拼。
// 设置页的全文预览与真正发出去的提示词用同一个 composePrompt，不会两边对不上。
import path from 'node:path';
import { createHash } from 'node:crypto';
import { claudeInstructionFiles, claudeMemoryDir } from '../../plugins/claude-memory.mjs';
import { claudeConfigDir } from '../memory-graph.mjs';
import { chatPrefsFor } from '../chat-prefs.mjs';
import { folderKeyFor } from '../permissions.mjs';
import { isLegacyBlank, isModeShape } from '../claude-modes.mjs';
import { contextBlocks, inlineFiles } from '../prompt-presets/context.mjs';
import { bodySegs, within } from '../prompt-presets/compose.mjs';
import { MEMORY_DIR_TOKEN, anyOfficial, officialFor } from './official.mjs';
import { filterParts, SECTION_OF_PART } from './sections.mjs';
import { assignedPreset, getPreset, isPlain, TOOLS, TOOLSETS } from './store.mjs';

const OFFICIAL_WAIT_MS = 15_000;   // 微调合到官方版上最多等这么久；等不到先用改的时候那份，下一轮再合
const ATTACH_CAP = 400_000;
const KIT_TOOLS = ['Skill', 'Agent', 'Task', 'Workflow'];

export const officialFile = (ctx) => path.join(ctx.dataDir, 'claude-official-prompts.json');

/** 预设只对主机账号自己的对话生效：成员的沙箱说明、插件沙箱都不能被它换掉。 */
export const presetEligible = (ctx) => !!ctx && ctx.kind === 'admin' && !ctx.sandbox && !ctx.snap && !!ctx.dataDir;

/** 会话条目里那条记录规范化：{ id, tools, skills } | null */
export function presetRecord(v) {
  if (!v || typeof v !== 'object' || typeof v.id !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(v.id)) return null;
  return { id: v.id, tools: TOOLS.includes(v.tools) ? v.tools : 'all', skills: v.skills !== false };
}
/** 默认且工具照旧的不用记。 */
const recordOf = (p) => (p.id === 'default' && p.tools === 'all' && p.skills ? null : { id: p.id, tools: p.tools, skills: p.skills });

/**
 * 会话记录 → 这一轮用的预设。工具与技能按会话开始时的算（对话里已经有工具记录，中途换不干净），其余跟着预设的最新内容。
 * 预设被删了：工具收窄的退回「空白」并保持原来的工具，其余退回默认。
 */
export function presetFromRecord(ctx, rec) {
  const r = presetRecord(rec) || { id: 'default', tools: 'all', skills: true };
  const p = getPreset(ctx, r.id) || getPreset(ctx, r.tools === 'all' ? 'default' : 'blank');
  return { ...p, tools: r.tools, skills: r.skills };
}

/**
 * 新对话的预设：请求点名的 → 文件夹指派 → 默认。
 * auto = 自动开出来的（子会话、讨论串、定时任务）：它们是派去干活的，文件夹指派的那套要是收窄了工具就用默认，点名的照给。
 */
export function presetForNew(ctx, { requested, cwd, auto = false } = {}) {
  const named = getPreset(ctx, requested);
  if (named) return named;
  const p = getPreset(ctx, assignedPreset(ctx, folderKeyFor(ctx, cwd || ctx.cwd)) || 'default');
  return auto && p.tools !== 'all' ? getPreset(ctx, 'default') : p;
}

/** 会话条目 → 预设记录。还记着旧「空白」运行模式的按那套预设算。 */
export const sessionRecord = (ctx, prefs) => (isLegacyBlank(ctx, prefs?.shape) ? { id: 'blank', tools: 'none', skills: false } : presetRecord(prefs?.promptPreset));
/** 这个会话归不归预设管：项目对话、插件自己的运行模式不归。 */
export const presetFixed = (ctx, prefs) => !!prefs && (prefs.shape === 'project' || (isModeShape(prefs.shape) && !isLegacyBlank(ctx, prefs.shape)));

/** 已有对话能不能换成这套：工具与技能要和它开始时一样。 */
export function canSwitchTo(ctx, sessionId, p) {
  const cur = presetFromRecord(ctx, sessionRecord(ctx, chatPrefsFor(ctx, sessionId)));
  return cur.tools === p.tools && cur.skills === p.skills;
}
export const recordForSwitch = recordOf;
/** 接着这个会话另开一个（清空上下文后执行计划）点名哪套。那套后来改了工具范围就用默认：新会话按改后的开，没有工具执行不了计划。 */
export function carriedPreset(ctx, prefs) {
  const rec = sessionRecord(ctx, prefs);
  const now = rec && getPreset(ctx, rec.id);
  return now && now.tools === rec.tools && now.skills === rec.skills ? rec.id : 'default';
}

/**
 * 主聊天这一轮的预设 → null（不归预设管：成员、插件沙箱、项目对话、别的插件的运行模式）
 * | { preset, record, narrow, plain }。record 要写进会话条目（null = 默认，不记）。
 */
export function resolvePresetTurn(ctx, { sessionId, shape, requested, auto } = {}) {
  if (!presetEligible(ctx)) return null;
  const prefs = sessionId ? chatPrefsFor(ctx, sessionId) : null;
  if (presetFixed(ctx, sessionId ? prefs : { shape })) return null;
  const preset = sessionId ? presetFromRecord(ctx, sessionRecord(ctx, prefs)) : presetForNew(ctx, { requested: isLegacyBlank(ctx, shape) ? 'blank' : requested, auto });
  const narrow = preset.tools !== 'all';
  return { preset, record: recordOf(preset), narrow, plain: !narrow && isPlain(preset) };
}

/** 工具收窄时交给净室那一套的参数；owner 不可能是真插件的 id，插件自己的工具因此一个都不挂。提示词拼好后再填。 */
export const presetClean = (pr) => ({ shape: 'preset:' + pr.preset.id, owner: '@preset', label: pr.preset.name, systemPrompt: '', tools: [...TOOLSETS[pr.preset.tools]], ownTools: false });

/** 正文里「# Memory」那一段的范围 [起, 止) | null */
export function memorySection(text) {
  const m = /(^|\n)# Memory\n/.exec(text);
  if (!m) return null;
  const from = m.index + m[1].length;
  const next = text.indexOf('\n# ', from + 1);
  return [from, next < 0 ? text.length : next + 1];
}
function cutSegs(segs, [from, to]) {
  const out = [];
  let at = 0;
  for (const s of segs) {
    const a = at, b = at + s.text.length;
    at = b;
    if (b <= from || a >= to) { out.push(s); continue; }
    const text = s.text.slice(0, Math.max(0, from - a)) + s.text.slice(Math.min(s.text.length, to - a));
    if (text) out.push({ ...s, text });
  }
  return out;
}

/**
 * 按顺序拼出这一轮的系统提示词。parts = planTurn 的 Bridge 说明分段 [[名字, 文字]…]（没筛过的）。
 * → { segs, official, conflicts }。conflicts：[{ n: 第几处（settleTweak 按它选）, at: segs 下标, base, mine, theirs }]。segs 里每段：
 *   { src: 'official' | 'bridge' | 'custom', kind, text, id?, was?, path?, scope?, note?, native? }
 *   kind：body / section / append / file / md / mem；
 *   native：由 CLI 自己载入，不在我们拼的这段里。
 * common：只要各项目都一样的部分（设置页没选项目时的预览）。项目自己的 CLAUDE.md、记忆一概不读，cwd 只拿来找用户级的那份。
 * official 为 null 且预设要用官方正文 → body 段缺席，由调用方决定怎么办。
 */
export async function composePrompt(ctx, { preset, parts = [], cwd, model, memoryOff = false, wait = OFFICIAL_WAIT_MS, retry = false, common = false, capture } = {}) {
  const narrow = preset.tools !== 'all';
  const file = officialFile(ctx);
  const exact = preset.body === 'rewrite' ? null : await within(wait, officialFor(file, model, { retry, ...(capture ? { capture } : {}) }));
  const official = exact || (preset.body === 'official' ? anyOfficial(file, model) : null);
  const memDir = common ? null : await claudeMemoryDir(cwd, { who: ctx });
  const mem = memoryOff ? 'none' : preset.mem;

  let { body, conflicts } = bodySegs(preset, exact, official);
  if (preset.body !== 'rewrite' && (mem === 'none' || (narrow && preset.tools !== 'write'))) {
    // 记忆不带、或没有写文件的工具：教它怎么记的那一段也不带
    const range = memorySection(body.map((s) => s.text).join(''));
    if (range) body = cutSegs(body, range);
  }
  // 切掉一段后下标会变；落在切掉那段里的冲突这一轮用不上，不提
  conflicts = conflicts.map((c) => ({ ...c, at: body.findIndex((s) => s.i === c.at) })).filter((c) => c.at >= 0);
  const dirText = common ? '<项目的记忆目录>' : memDir || path.join(claudeConfigDir(ctx), 'memory');
  body = body.map(({ i: _i, ...s }) => ({ kind: 'body', ...s, text: s.text.replaceAll(MEMORY_DIR_TOKEN, dirText), ...(s.was ? { was: s.was.replaceAll(MEMORY_DIR_TOKEN, dirText) } : {}) }));

  const sections = filterParts(parts, preset).filter(([, t]) => t).map(([name, text]) => ({ src: 'bridge', kind: 'section', id: SECTION_OF_PART[name] || name, part: name, text }));
  const append = preset.append.trim() ? [{ src: 'custom', kind: 'append', text: preset.append.trim() }] : [];
  const used = [...body, ...sections, ...append].reduce((n, s) => n + s.text.length, 0);
  const instructionFiles = preset.md === 'none' ? [] : await claudeInstructionFiles(cwd, { who: ctx }) || [];
  const blocks = await contextBlocks({ cwd: common ? '' : cwd, files: preset.files, md: preset.md, mem, instructionFiles: common ? instructionFiles.filter((f) => f.scope === 'user') : instructionFiles, memoryDir: memDir, used });
  const context = blocks.map((b) => ({ src: 'custom', ...b, ...(!narrow && (b.kind === 'md' || (b.kind === 'mem' && path.basename(b.path) === 'MEMORY.md')) ? { native: true, text: bare(b.text) } : {}) }));

  return { segs: [...body, ...sections, ...append, ...context], official, conflicts };
}

/** CLI 自己载入的那几份没有我们加的 <document> 外壳，给人看的也不带 */
const bare = (text) => text.replace(/^<document [^\n]*>\n/, '').replace(/\n<\/document>$/, '');

export const joinText = (segs) => {
  // 正文各段、Bridge 说明各段原样相接（说明自带换行），块与块之间空一行
  const group = (f, sep) => segs.filter(f).map((s) => s.text).filter(Boolean).join(sep);
  return [group((s) => s.kind === 'body', ''), group((s) => s.kind === 'section', ''), group((s) => ['append', 'file', 'md', 'mem'].includes(s.kind) && !s.native, '\n\n')]
    .map((t) => t.trim()).filter(Boolean).join('\n\n');
};
const posix = (p) => p.replace(/\\/g, '/');

/**
 * 这一轮给 SDK 换的参数。
 * → { error } | { systemPrompt（字符串 = 整段自定义；null = 仍用官方预设 + append）, append（接在 Bridge 说明后面的部分）, settings, env, deny, kit, sig }
 */
export async function applyPreset(ctx, { pr, parts, cwd, model, memoryOff }) {
  const { preset, narrow } = pr;
  // 正文就是官方的、工具照旧：交给 CLI 自己的预设，不用等截取，Git 状态这些也照旧
  const native = !narrow && preset.body === 'official';
  const r = native
    ? await composePrompt(ctx, { preset: { ...preset, body: 'rewrite', text: '' }, cwd, model, memoryOff })
    : await composePrompt(ctx, { preset, parts, cwd, model, memoryOff });
  if (narrow && preset.body === 'official' && !r.official) return { error: '未能读取 Claude Code 的官方正文。请稍后重新发送，或在「设置 › Claude Code › 系统提示词」中改用其他预设。' };
  const settings = {};
  const env = {};
  if (!narrow) {
    if (preset.md === 'none') settings.claudeMdExcludes = ['**/CLAUDE.md', '**/CLAUDE.local.md', '**/.claude/rules/**'];
    else if (preset.md === 'project') { const dir = posix(claudeConfigDir(ctx)); settings.claudeMdExcludes = [dir + '/CLAUDE.md', dir + '/rules/**']; }
    if (preset.mem === 'none') env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
  }
  const deny = narrow || preset.skills ? [] : KIT_TOOLS;
  const text = joinText(r.segs);
  const out = { systemPrompt: native ? null : text, append: native ? text : '', settings, env, deny, kit: preset.skills, attach: preset.attach };
  // 进程启动参数签名里的一段；接在说明后面的文字由 appendText 那一段管
  out.sig = createHash('sha256').update(JSON.stringify([out.systemPrompt, settings, env, deny, out.kit])).digest('hex').slice(0, 16);
  return out;
}

/** 文本附件展开进消息：→ { message, attachments（剩下没展开的） }。图片、文件夹照旧当附件；放不下的说明原因。 */
export async function expandAttachments(cwd, message, attachments) {
  const list = Array.isArray(attachments) ? attachments : [];
  if (!list.length) return { message, attachments: list };
  const pathOf = (a) => (typeof a === 'string' ? a : a && a.path) || '';
  const r = await inlineFiles(list.map(pathOf), { cwd, cap: ATTACH_CAP, tag: 'attachment' });
  if (!r.used.length && !r.skipped.length) return { message, attachments: list };
  const used = new Set(r.used);
  const left = r.skipped.filter((x) => !['是图片', '是文件夹'].includes(x.why));
  const note = left.length ? '\n\n（以下附件没有展开：' + left.map((x) => `${path.basename(x.path)}（${x.why}）`).join('、') + '）' : '';
  return { message: [message, r.text].filter(Boolean).join('\n\n') + note, attachments: list.filter((a) => !used.has(path.resolve(cwd || '.', pathOf(a)))) };
}
