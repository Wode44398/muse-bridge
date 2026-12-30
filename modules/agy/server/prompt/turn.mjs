// 预设怎么落到一条 agy 会话上：用哪套、正文换成什么、追加段拼成什么。真发消息、预挂载、预建与设置页预览共用。
//
// agy 只在建会话那一刻收正文，之后怎么续接都是那份；追加段则每次重新挂载都换成新的。所以：
//  · 会话记下预设与当时的正文是哪一种（promptPreset: { id, body }），续接时按它重算追加段，不再动正文；
//  · 换掉官方正文后 agy 不再自己带技能、规则与环境信息，由这里补，放在追加段里才能跟着变。
import { folderKeyFor } from '@bridge/core/runtime/permissions.mjs';
import { bodySegs, extraSegs, lengthOf, within } from '@bridge/core/runtime/prompt-presets/compose.mjs';
import { joinPromptParts } from '../settings.mjs';
import { FALLBACK_TOOLS } from './agent-file.mjs';
import { informationText, nativeRules, rulesText, skillsText } from './native-context.mjs';
import { anyOfficial, officialFor } from './official.mjs';
import { filterParts, sectionOf } from './sections.mjs';
import { assignedPreset, getPreset } from './store.mjs';

const OFFICIAL_WAIT_MS = 15_000;   // 第一次用自定义正文要现取工具清单与官方原文，等不到就用备用的

/** 只对主机账号自己的对话生效：成员的说明不能被预设换掉。 */
export const presetEligible = (ctx) => !!ctx && ctx.kind === 'admin' && !ctx.sandbox && !ctx.snap && !!ctx.dataDir;

/** 新对话的预设：请求点名的 → 文件夹指派 → 默认 */
export function presetForNew(ctx, { requested, cwd } = {}) {
  return getPreset(ctx, requested) || getPreset(ctx, assignedPreset(ctx, folderKeyFor(ctx, cwd || ctx.cwd))) || getPreset(ctx, 'default');
}
/** 会话记录 → 预设的最新内容；没有记录、或那套被删了，按默认 */
export const presetOfRecord = (ctx, record) => getPreset(ctx, record?.id) || getPreset(ctx, 'default');

/** 正文是哪一种：official 官方原文；custom 换过；bare 空正文（要的就是空白，规则与技能也不补） */
export const bodyKind = (p) => (p.body === 'official' ? 'official' : p.body === 'rewrite' && !p.text.trim() ? 'bare' : 'custom');
/** 写进会话记录的值；默认预设又用官方正文的不记 */
const recordOf = (p) => { const body = bodyKind(p); return p.id === 'default' && body === 'official' ? null : { id: p.id, body }; };

/** 换了正文的会话由 Bridge 补的几块；官方正文的 agy 自己带，空白的不要，都给空。规则逐个文件给，预览要分开显示。 */
async function nativeSegs(kind, { cwd, additionalDirectories, builtins }) {
  if (kind !== 'custom') return { skills: '', rules: [], information: '' };
  const [skills, rules] = await Promise.all([skillsText({ cwd, builtins }), nativeRules({ cwd })]);
  return { skills, rules, information: informationText({ cwd, additionalDirectories }) };
}

/** 追加段的全文。没有补充内容时与不用预设时的写法逐字相同；调试说明始终在最末。 */
function appendText(parts, preset, native, extra) {
  const kept = filterParts(parts, preset);
  const notes = joinPromptParts(kept.filter(([name]) => name !== 'debug'));
  const main = [notes, native.skills, rulesText(native.rules), native.information, ...extra.map((s) => s.text)].filter(Boolean).join('\n\n');
  return joinPromptParts([['main', main], ...kept.filter(([name]) => name === 'debug')].filter(([, t]) => t));
}

/**
 * 一条会话这次挂载要用的提示词 → null（不归预设管，走原路）| { preset, record, body, compose(parts) }。
 * record：已有会话记下的 promptPreset（没有给 null）；isNew 时忽略它，按 requested 与文件夹指派选。
 * body：建新会话时替换官方正文用的 { text, tools }；null = 官方正文。compose 是同步的，把 Bridge 各段拼成追加段。
 */
export async function resolveAgyPrompt(ctx, { isNew = false, record = null, requested = '', cwd = '', additionalDirectories = [] } = {}) {
  if (!presetEligible(ctx)) return null;
  const preset = isNew ? presetForNew(ctx, { requested, cwd }) : presetOfRecord(ctx, record);
  const kind = isNew ? bodyKind(preset) : record?.body || 'official';
  const current = () => within(OFFICIAL_WAIT_MS, officialFor(ctx).catch(() => null));
  // 续接只用得上里面的技能名单，旧一版的也行，不为它让人等
  const official = isNew ? (kind === 'official' ? null : await current()) : kind === 'custom' ? await anyOfficial(ctx) || await current() : null;
  const body = isNew && kind !== 'official'
    ? { text: bodySegs(preset, official).body.map((s) => s.text).join(''), tools: official?.tools || [...FALLBACK_TOOLS] }
    : null;
  const native = await nativeSegs(kind, { cwd, additionalDirectories, builtins: official?.builtins });
  const extra = await extraSegs(preset, { cwd, used: body?.text.length || 0 });
  return { preset, record: isNew ? recordOf(preset) : record, body, compose: (parts) => appendText(parts, preset, native, extra) };
}

/** 预览用的分段，先后与 appendText 一致。cwd 为空 = 只算各文件夹共有的部分。 */
export async function previewSegs(preset, { parts, cwd, additionalDirectories = [], exact, official }) {
  const kind = bodyKind(preset);
  const { body, conflicts } = bodySegs(preset, exact, official);
  const native = await nativeSegs(kind, { cwd, additionalDirectories, builtins: exact?.builtins });
  // 官方正文的会话由 agy 自己带规则，照样列出来：占了多少看得见
  const rules = kind === 'bare' ? [] : kind === 'official' ? await nativeRules({ cwd }) : native.rules;
  const kept = filterParts(parts, preset).map(([name, text]) => ({ src: 'bridge', kind: 'section', id: sectionOf(name) || name, part: name, text }));
  return {
    kind, conflicts,
    fixed: [native.skills, native.information].filter(Boolean).join('\n\n'),
    segs: [
      ...body.map((s) => ({ kind: 'body', ...s })),
      ...kept.filter((s) => s.part !== 'debug'),
      ...rules.map((r) => ({ src: 'local', kind: 'md', scope: r.scope === 'project' ? 'project' : 'user', path: r.path, text: r.text || r.when || '', ...(kind === 'official' ? { native: true } : {}) })),
      ...await extraSegs(preset, { cwd, used: lengthOf(body) }),
      ...kept.filter((s) => s.part === 'debug'),
    ],
  };
}
