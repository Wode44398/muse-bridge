// CLI 从环境变量里读的那几个型号名。没点名的子 agent、后台小请求带的就是它们，不能当成有人点错了名（subagent-target.mjs）。
// 两个入口共用——自定义服务会话（claude-providers-proxy）与官方订阅会话（claude-upstream）。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { claudeConfigDir } from './memory-graph.mjs';

const MODEL_ENV = ['ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL', ...['OPUS', 'SONNET', 'HAIKU', 'FABLE'].map((k) => `ANTHROPIC_DEFAULT_${k}_MODEL`)];
// CLI 发请求前会去掉窗口后缀
const bare = (name) => String(name).trim().replace(/\[1m\]$/i, '');

/** 一份环境变量里配了哪些型号名（已去掉窗口后缀）。 */
export function envModels(env) {
  const out = new Set();
  for (const k of MODEL_ENV) if (typeof env?.[k] === 'string' && env[k].trim()) out.add(bare(env[k]));
  return out;
}

const TTL_MS = 10_000;
let cached = { file: '', at: 0, names: new Set() };
/** 服主 Claude 用户设置（settings.json）的 env 里配的：由 CLI 自己读进去，bridge 给它的环境变量里没有。 */
function settingsModels() {
  const file = path.join(claudeConfigDir(), 'settings.json');
  if (cached.file === file && Date.now() - cached.at < TTL_MS) return cached.names;
  let env = null;
  try { env = JSON.parse(readFileSync(file, 'utf8')).env; } catch {}   // 没有这个文件、写坏了：当没配
  cached = { file, at: Date.now(), names: envModels(env) };
  return cached.names;
}

/** 型号名在不在 names（envModels 的结果）里；host = 这个会话是服主的，连他的用户设置一起看。 */
export const isEnvModel = (model, names, host) => typeof model === 'string' && (names.has(bare(model)) || (host && settingsModels().has(bare(model))));
