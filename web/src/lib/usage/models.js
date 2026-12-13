// 模型原始 id → 用量页上的显示名。同一个模型在不同 agent 里写法不一样（claude-opus-5-5 / anthropic/claude-opus-5.5 /
// claude-opus-5-5-thinking），按显示名并成一个，「按模型」时才不会同一个模型出现两次。
import { modelLabel } from '../toolVerbs.js';
import { t } from '../i18n.js';

const BRAND = {
  gpt: 'GPT', oss: 'OSS', glm: 'GLM', deepseek: 'DeepSeek', qwen: 'Qwen', kimi: 'Kimi', minimax: 'MiniMax',
  grok: 'Grok', llama: 'Llama', mistral: 'Mistral', gemini: 'Gemini', gemma: 'Gemma', doubao: 'Doubao', ernie: 'ERNIE',
};
const DROP = new Set(['thinking', 'preview', 'latest', 'tiered', 'instruct', 'chat']);
const EFFORT = new Set(['minimal', 'low', 'medium', 'high', 'xhigh']);

function word(p) {
  const lo = p.toLowerCase();
  if (BRAND[lo]) return BRAND[lo];
  if (/^[a-z]\d+[a-z]?$/i.test(p)) return p.toUpperCase();        // k3 / v4 / o3 → K3 / V4 / O3
  if (/^\d+b$/i.test(p)) return p.toUpperCase();                    // 27b → 27B
  return p.charAt(0).toUpperCase() + p.slice(1);
}

export function modelName(raw) {
  let s = String(raw || '').trim();
  if (!s || /^(unknown|default|auto)$/i.test(s)) return t('未标注的模型');
  s = s.split('/').pop().replace(/\[[^\]]*\]$/, '').replace(/:.*$/, '');
  const lo = s.toLowerCase();
  if (/^(claude-)?(opus|sonnet|haiku|fable)\b/.test(lo) || /^claude-\d/.test(lo)) {
    return modelLabel(lo.replace(/-thinking$/, '').replace(/(\d)\.(\d)/g, '$1-$2')) || s;
  }
  let parts = lo.split(/[-_\s]+/).filter(Boolean);
  if (parts.length > 1 && /^\d{6,8}$/.test(parts[parts.length - 1])) parts.pop();   // 日期后缀
  parts = parts.filter((p) => !DROP.has(p));
  // 末尾的思考强度（gemini-4-neon-xhigh / gpt-5-6-sol-high）不是另一个模型；max 不去，Qwen3.8 Max 这类是型号本身
  while (parts.length > 2 && EFFORT.has(parts[parts.length - 1])) parts.pop();
  if (!parts.length) return s;
  // GPT-5.6 Sol：版本号紧跟在 gpt 后面、用连字符；别的品牌用空格
  if (parts[0] === 'gpt') {
    const nums = []; let i = 1;
    while (i < parts.length && /^\d+(\.\d+)?$/.test(parts[i])) nums.push(parts[i++]);
    return ['GPT' + (nums.length ? '-' + nums.join('.') : ''), ...parts.slice(i).map(word)].join(' ');
  }
  // glm-5-3 → GLM-5.3
  if (parts[0] === 'glm') {
    const nums = parts.slice(1).filter((p) => /^\d+(\.\d+)?$/.test(p));
    const rest = parts.slice(1).filter((p) => !/^\d+(\.\d+)?$/.test(p));
    return ['GLM' + (nums.length ? '-' + nums.join('.') : ''), ...rest.map(word)].join(' ');
  }
  // 其余：相邻的纯数字段并成一个版本号（gemini-3-5-flash → Gemini 3.5 Flash）
  const out = [];
  for (const p of parts) {
    if (/^\d+$/.test(p) && out.length && /^\d+(\.\d+)?$/.test(out[out.length - 1])) out[out.length - 1] += '.' + p;
    else out.push(p);
  }
  return out.map((p) => (/^\d/.test(p) ? p : word(p))).join(' ');
}
