// Codex 的官方正文：每个型号一份，就在它自己的型号资料表里（各号 home 的 models_cache.json、模型中心的 model_catalog.json），
// 直接读，不用起进程截。资料表里没有的型号由 Codex 用内置的通用正文，这里读不到，拿同系列的一份顶替。
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { listAccounts } from '../pool/accounts.mjs';
import { homeOf, hubHome, localHome } from '../pool/homes.mjs';
import { splitSpeedSlug } from '../models/speed.mjs';

const FILES = ['model_catalog.json', 'models_cache.json'];
const tables = new Map();   // 文件 → { sig, version, at, texts: Map(slug → 正文), windows: Map(slug → 窗口资料) }

const bodyOf = (m) => {
  const mm = m?.model_messages;
  const text = typeof mm?.instructions_template === 'string' && mm.instructions_template ? mm.instructions_template : m?.base_instructions;
  return typeof text === 'string' ? text.replaceAll('{{ personality }}', mm?.instructions_variables?.personality_default || '') : '';
};

function tableOf(file) {
  let st;
  try { st = statSync(file); } catch { tables.delete(file); return null; }
  const sig = st.mtimeMs + ':' + st.size;
  const old = tables.get(file);
  if (old?.sig === sig) return old;
  try {
    const d = JSON.parse(readFileSync(file, 'utf8'));
    const texts = new Map(), windows = new Map();
    for (const m of Array.isArray(d?.models) ? d.models : []) {
      const t = m?.slug && bodyOf(m);
      if (t) texts.set(m.slug, t);
      if (m?.slug) windows.set(m.slug, { window: Number(m.context_window) || 0, max: Number(m.max_context_window) || 0, percent: Number(m.effective_context_window_percent) || 0, limit: Number(m.auto_compact_token_limit) || 0 });
    }
    const t = { sig, version: String(d?.client_version || ''), at: Math.round(st.mtimeMs), texts, windows };
    tables.set(file, t);
    return t;
  } catch { return old || null; }   // Codex 正在写：先用上一次读到的
}

function tablesFor(home) {
  // 只看登记在号池里的（成员座位的目录不在其中）：成员的沙箱能写自己那份，混进来就成了主机账号的提示词
  const dirs = [localHome(), ...listAccounts().map(homeOf), hubHome()];
  const rest = [...new Set(dirs)].filter((d) => d && d !== home).flatMap((d) => FILES.map((f) => tableOf(path.join(d, f)))).filter(Boolean).sort((a, b) => b.at - a.at);
  // 对话所在的那个号排最前：它的程序用的就是这一份；其余按新旧
  return [...(home ? FILES.map((f) => tableOf(path.join(home, f))).filter(Boolean) : []), ...rest];
}

export const modelKey = (m) => String(m || '').trim();
/** 同一个型号的几种写法：原样 → 去掉速度后缀 → 去掉别的后缀 → 去掉模型中心的来源前缀 */
function namesOf(model) {
  const full = modelKey(model), base = splitSpeedSlug(full).model.replace(/@[\w-]+$/, '');
  return [...new Set([full, splitSpeedSlug(full).model, base, base.split('/').pop()])].filter(Boolean);
}

const item = (list, t, model) => {
  const text = t.texts.get(model);
  // 正文可能由服务端更新而程序版本不变，版本里带上内容指纹，按版本比对才靠得住
  const version = t.version || list.find((x) => x.version)?.version || 'codex';
  return { version: version.slice(0, 24) + '+' + createHash('sha1').update(text).digest('hex').slice(0, 6), model, text, at: t.at };
};

/** 这个型号的官方正文 { version, model, text, at } | null。home = 对话所在账号的目录。 */
export function officialFor(model, { home = null } = {}) {
  const list = tablesFor(home);
  for (const name of namesOf(model)) for (const t of list) if (t.texts.has(name)) return item(list, t, name);
  return null;
}

/** 资料表里这个型号的窗口：{ window, max, percent, limit } | null（没写的项是 0）。 */
export function windowInfoFor(model, { home = null } = {}) {
  const list = tablesFor(home);
  for (const name of namesOf(model)) for (const t of list) if (t.windows.get(name)?.window) return t.windows.get(name);
  return null;
}

/** 没有这个型号的就拿别的型号那份：微调过的对话改回官方正文时，总得有一份可以写回去。 */
export function anyOfficial(model, { home = null } = {}) {
  const exact = officialFor(model, { home });
  if (exact) return exact;
  const list = tablesFor(home);
  for (const t of list) { const slug = [...t.texts.keys()].find((s) => /^gpt-/.test(s)); if (slug) return item(list, t, slug); }
  return null;
}

export function _resetOfficialForTest() { tables.clear(); }
