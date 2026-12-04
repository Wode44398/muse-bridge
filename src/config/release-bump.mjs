// 发版升号的纯逻辑（scripts/bump-version.mjs 用；不碰文件、不碰 git，方便单测）。
// versions.mjs 只放当前一版（号、版本名、说明），changelog.json 放每一版（新的在前，一版一行）。
// 两边的当前版本必须逐字一致：versions.mjs 的说明被客户端仓库的发布脚本按正则直接读，所以它仍是字面量，不从 json 派生。

const CODE_RE = /^export const APP_VERSION_CODE = (\d+);/m;
const NAME_RE = /^export const APP_VERSION_NAME = '([^'\\]+)';/m;
const NOTES_RE = /^export const APP_RELEASE_NOTES = '((?:[^'\\\r\n]|\\.)*)';/m;
// 老办法升号时留下的历史注释：「// v9.83 原 notes：……」
export const OLD_NOTE_RE = /^\/\/ v(\d+\.\d+) 原 notes：(.*)$/gm;

export const unescapeLit = (s) => s.replace(/\\(.)/g, '$1');
export const escapeLit = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

export function parseVersions(src) {
  const code = CODE_RE.exec(src), name = NAME_RE.exec(src), notes = NOTES_RE.exec(src);
  if (!code || !name || !notes) throw new Error('versions.mjs 里找不到 APP_VERSION_CODE / APP_VERSION_NAME / APP_RELEASE_NOTES（单引号字面量）');
  return { code: Number(code[1]), name: name[1], notes: unescapeLit(notes[1]) };
}

// 换号、换说明；三处都得真换上，换不上就抛错（别让后面的出包照跑）
export function renderVersions(src, { code, name, notes }) {
  const out = src
    .replace(CODE_RE, `export const APP_VERSION_CODE = ${code};`)
    .replace(NAME_RE, `export const APP_VERSION_NAME = '${name}';`)
    .replace(NOTES_RE, () => `export const APP_RELEASE_NOTES = '${escapeLit(notes)}';`);
  const back = parseVersions(out);
  if (back.code !== code || back.name !== name || back.notes !== notes) throw new Error('versions.mjs 没换上新的版本号或说明');
  return out;
}

// 9.84 → 9.85；9.99 → 10.0；7.0 → 7.01（历史上就是这么数的）
export function nextName(name) {
  const m = /^(\d+)\.(\d+)$/.exec(String(name));
  if (!m) throw new Error(`版本名 ${name} 不是「数字.数字」，用 --name 指定新版本名`);
  const major = Number(m[1]), minor = Number(m[2]);
  if (minor + 1 >= 100) return `${major + 1}.0`;
  return `${major}.${String(minor + 1).padStart(2, '0')}`;
}

// 没写标题时从说明里取：开头到第一个冒号 / 句号 / 分号那一段够短就用它，再长就在逗号处断开
export function deriveTitle(notes) {
  const n = String(notes || '').replace(/\s+/g, ' ').trim();
  const stop = n.search(/[：:。；]/);
  if (stop >= 4 && stop <= 32) return n.slice(0, stop);
  const head = stop > 0 ? n.slice(0, stop) : n;
  if (head.length <= 34) return head;
  const win = head.slice(0, 32);
  const k = Math.max(win.lastIndexOf('，'), win.lastIndexOf('、'), win.lastIndexOf('（'));
  return k >= 10 ? head.slice(0, k) : win + '…';
}

export const parseChangelog = (text) => JSON.parse(text);
// 一版一行：发版只多一行 diff，几条会话同时升号时冲突也只在最前面那一行
export const renderChangelog = (list) => '[\n' + list.map((e) => JSON.stringify({
  code: e.code, name: e.name, date: e.date, title: e.title, notes: e.notes,
})).join(',\n') + '\n]\n';

export function insertRelease(list, entry) {
  const rest = list.filter((e) => e.code !== entry.code);
  return [...rest, entry].sort((a, b) => b.code - a.code);
}

// 两边对不对得上；返回问题清单（空 = 对得上）
export function checkConsistency(versionsSrc, list) {
  const problems = [];
  let v;
  try { v = parseVersions(versionsSrc); } catch (e) { return [e.message]; }
  const codes = list.map((e) => e.code);
  if (codes.some((c, i) => i > 0 && codes[i - 1] <= c)) problems.push('changelog.json 没按版本号从新到旧排，或者有重复的版本号');
  for (const e of list) {
    if (!e.title || !e.notes || !/^\d{4}-\d{2}-\d{2}$/.test(e.date || '') || !e.name) { problems.push(`changelog.json 里 ${e.name || '?'}（${e.code}）缺标题、说明、日期或版本名`); break; }
  }
  const head = list[0];
  if (!head || head.code !== v.code) {
    problems.push(`versions.mjs 是 ${v.code}，changelog.json 最新一条是 ${head ? head.code : '空'}：这一版不是用 bump-version.mjs 升的号`);
  } else if (head.name !== v.name || head.notes !== v.notes) {
    problems.push(`${v.code} 这一版在 versions.mjs 和 changelog.json 里的版本名或说明不一样`);
  }
  if (new RegExp(OLD_NOTE_RE.source, 'm').test(versionsSrc)) problems.push('versions.mjs 里又有「原 notes」注释：历史说明应在 changelog.json 里');
  return problems;
}

export function today(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
