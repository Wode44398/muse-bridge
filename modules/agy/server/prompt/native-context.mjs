// 用了自定义正文的会话里，agy 不再自己带技能清单、用户规则与环境信息：这里照官方的写法补一份，随追加段发出去。
// 放在追加段而不是正文里，是因为正文在建会话时就固定，而技能与规则会变——追加段每次重新挂载都会更新。
// 官方的查找范围：用户级 ~/.gemini 下几处，加上从 git 根到工作目录的每一级；git 根以上与子目录都不看。
import path from 'node:path';
import { existsSync, promises as fsp } from 'node:fs';
import { parseFrontmatter } from '@bridge/core/extensions.mjs';
import { readJson } from '@bridge/core/jsonfile.mjs';
import { agyDataDir } from '../acp/binary.mjs';

const RULE_CAP = 24_000;
// swarm 这两个是给原生 swarm 会话用的，而自定义正文里声明不了 swarm 工具：列出来只会引模型去试
const NOT_USABLE = /^swarm[_-]/;
export const FALLBACK_BUILTINS = Object.freeze(['agy-customizations', 'antigravity_guide']);

const read = async (p) => { try { return (await fsp.readFile(p, 'utf8')).replace(/^\uFEFF/, '').replaceAll('\r\n', '\n'); } catch { return ''; } };
const list = async (dir) => { try { return await fsp.readdir(dir); } catch { return []; } };
const FRONT = /^---\n([\s\S]*?)\n---(?:\n|$)/;
const field = (text, key) => new RegExp(`^${key}\\s*:\\s*["']?([^"'\\n]*)`, 'm').exec(FRONT.exec(text)?.[1] || '')?.[1].trim() || '';
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/** git 根到工作目录的每一级（从上往下）；不在 git 仓库里只有工作目录自己 */
function levels(cwd) {
  const out = [];
  for (let d = path.resolve(cwd); ; d = path.dirname(d)) {
    out.unshift(d);
    if (existsSync(path.join(d, '.git'))) return out;
    if (path.dirname(d) === d) return [path.resolve(cwd)];
  }
}

async function enabledPlugins(gemini) {
  const base = path.join(gemini, 'config', 'plugins');
  const said = readJson(path.join(gemini, 'config', 'config.json'), null)?.plugins || {};
  return (await list(base)).filter((name) => {
    const manifest = readJson(path.join(base, name, 'plugin.json'), null);
    return manifest && (said[manifest.name || name]?.enabled ?? !manifest.disabled);
  }).map((name) => path.join(base, name));
}

async function skillsIn(dir, names) {
  const files = (names || await list(dir)).map((n) => path.join(dir, n, 'SKILL.md'));
  const got = await Promise.all(files.map(async (file) => {
    const text = await read(file);
    const meta = parseFrontmatter(text);
    if (!meta?.name || field(text, 'disable-model-invocation') === 'true') return null;
    return { name: meta.name, file, description: oneLine(meta.description) };
  }));
  return got.filter(Boolean);
}

const rule = async (scope, file) => {
  const text = (await read(file)).replace(FRONT, '').trim();
  return text ? { scope, path: file, text: text.slice(0, RULE_CAP) } : null;
};

async function dirRules(level) {
  const rulesDir = path.join(level, '.agents', 'rules');
  const names = (await list(rulesDir)).filter((n) => /\.md$/i.test(n)).sort();
  return Promise.all([
    ...['AGENTS.md', 'GEMINI.md', path.join('.agents', 'AGENTS.md')].map((n) => rule('project', path.join(level, n))),
    ...names.map(async (n) => {
      const file = path.join(rulesDir, n);
      const text = await read(file);
      const trigger = field(text, 'trigger');
      if (trigger === 'always_on') return rule('project', file);
      if (trigger !== 'model_decision') return null;
      const when = oneLine(parseFrontmatter(text)?.description);
      return when ? { scope: 'project', path: file, when, text: '' } : null;
    }),
  ]);
}

/** agy 会自己收进来的规则文件。没给 cwd 只看用户级的。 */
export async function nativeRules({ cwd = '' } = {}) {
  const gemini = path.dirname(agyDataDir());
  const all = await Promise.all([
    ...['AGENTS.md', 'GEMINI.md', path.join('config', 'AGENTS.md'), path.join('config', 'GEMINI.md')].map((n) => rule('user', path.join(gemini, n))),
    ...(await enabledPlugins(gemini)).map((dir) => rule('plugin', path.join(dir, 'rules', 'AGENTS.md'))),
    ...(cwd ? levels(cwd) : []).map(dirRules),
  ]);
  return all.flat().filter(Boolean);
}

/** 技能清单段；builtins = 官方正文里列过的内置技能的文件夹名 */
export async function skillsText({ cwd = '', builtins = null } = {}) {
  const data = agyDataDir();
  const gemini = path.dirname(data);
  const found = (await Promise.all([
    skillsIn(path.join(data, 'builtin', 'skills'), (builtins || FALLBACK_BUILTINS).filter((n) => !NOT_USABLE.test(n))),
    skillsIn(path.join(gemini, 'config', 'skills')),
    skillsIn(path.join(gemini, 'skills')),
    ...(await enabledPlugins(gemini)).map((dir) => skillsIn(path.join(dir, 'skills'))),
    ...(cwd ? levels(cwd) : []).map((level) => skillsIn(path.join(level, '.agents', 'skills'))),
  ])).flat().sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (!found.length) return '';
  return '<skills>\n\nIf a skill seems relevant to your current task, you MUST read its `SKILL.md` instructions before proceeding. You may skip this step only if you are delegating the skill-related task to a subagent that will read and follow the instructions itself.\n\n'
    + 'When viewing these skill files, always use the exact path provided in the "Available skills" list below.\n\nAvailable skills:\n'
    + found.map((s) => `- ${s.name} (${s.file}): ${s.description}`).join('\n') + '\n</skills>';
}

export function rulesText(rules) {
  if (!rules.length) return '';
  const always = rules.filter((r) => !r.when).map((r) => { const tag = r.scope === 'user' ? 'user_global' : r.path; return `<RULE[${tag}]>\n${r.text}\n</RULE[${tag}]>`; });
  const maybe = rules.filter((r) => r.when).map((r) => `- file:///${r.path.replaceAll('\\', '/').replace(/^\//, '')}: ${r.when}`);
  return '<user_rules>\n' + [
    ...(always.length ? ['The following are user-defined rules that you MUST ALWAYS FOLLOW WITHOUT ANY EXCEPTION. These rules take precedence over any other instructions.\nReview them carefully and always take them into account when you generate responses and code:', ...always] : []),
    ...(maybe.length ? ['The following are conditional rules, formatted as: - [absolute path]: [description].\nThe description provides conditions under which the rule applies. If you believe a rule should apply, view the file for further instructions.\n' + maybe.join('\n')] : []),
  ].join('\n') + '\n</user_rules>';
}

/** 环境信息。会话号在建会话之前拿不到，指给它环境变量。没给 cwd（通用预览）不列目录。 */
export function informationText({ cwd = '', additionalDirectories = [] } = {}) {
  const data = agyDataDir();
  return ['<user_information>',
    `The USER's OS version is ${process.platform === 'win32' ? 'windows' : process.platform}.`,
    ...(cwd ? ['Active Workspaces:', ...[...new Set([cwd, ...additionalDirectories])].map((d) => `- ${d}`), `Command Working Directory: ${cwd}`] : []),
    "Files relating to the user's requests should be written in the locations listed above. Avoid writing project files to tmp, in the .gemini dir, or directly to the Desktop and similar folders unless explicitly asked.",
    `App Data Directory: ${data}`,
    'Conversation ID: see the environment variable ANTIGRAVITY_CONVERSATION_ID',
    `Artifact Directory Path: ${path.join(data, 'brain', '<conversation-id>')}`,
    '</user_information>'].join('\n');
}
