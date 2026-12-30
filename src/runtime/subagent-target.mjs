// 子 agent（Agent 工具、动态工作流的 agent({ model })）点名的型号能不能用。
//
// 用不了就在这里说清是哪个、为什么、还能选哪些，请求不发出去：换成会话的主模型接着跑看似能用，花的却是另一个型号的钱，
// 任务卡上写的又是点名的那个，用户无从得知。两个入口共用——自定义服务会话（claude-providers-proxy）与官方订阅会话（claude-upstream）。
import { customClosedReason, customModelId, isCustomModelId, isMemberOwner, parseCustomModel, resolveCustomModel, subagentCandidates, subagentModelCatalog } from './claude-providers.mjs';
import { isAutoModel } from './model-ratings.mjs';
import { isClaudeName } from './claude-names.mjs';

export { isClaudeName };
const INHERITS = /^(default|inherit)$/i;
const MAX_NAMES = 5;

const bare = (name) => String(name).trim().replace(/\[1m\]$/i, '');
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const shown = (name) => String(name).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 120);

function sharedPrefix(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}
/** 还能选哪些：点名了服务就先列它的，再按名字相近排，一样近时会话自己的服务在前。 */
function available(name, owner, provider) {
  const asked = parseCustomModel(name);
  const want = (asked ? asked.mid : name).toLowerCase();
  return subagentModelCatalog(owner)
    .map((m) => ({ name: m.name, home: asked && m.pid === asked.pid ? 1 : 0, own: m.pid === provider?.id ? 1 : 0, near: sharedPrefix((parseCustomModel(m.name)?.mid || m.name).toLowerCase(), want) }))
    .sort((x, y) => y.home - x.home || y.near - x.near || y.own - x.own)
    .slice(0, MAX_NAMES).map((m) => m.name);
}

function refuse(why, name, { owner, provider, names, reason = '' }) {
  const model = shown(name), member = isMemberOwner(owner);
  const at = (todo) => (member ? '请更换模型名称。' : `请在「设置 › 模型中心」中${todo}。`);   // 成员改不了服务器的服务
  const text = {
    missing: () => `指定的模型「${model}」不存在，请求未发送。${at('核对模型名称')}`,
    disabled: () => `指定的模型「${model}」已停用，请求未发送。${at('启用')}`,
    kind: () => `模型「${model}」不支持对话，请求未发送。`,
    format: () => `模型标识「${model}」格式无效，请求未发送。正确格式为 custom:p-<服务标识>:<型号>。`,
    closed: () => `指定的模型「${model}」无法使用，请求未发送。原因：${reason}。`,
    auto: () => `「${model}」不是有效的档位，请求未发送。可用档位：auto:top、auto:hard、auto:normal、auto:light。`,
    ambiguous: () => `多个服务提供模型「${model}」，请求未发送。请指定其中一个：${names.join('、')}`,
  }[why]();
  const more = why === 'auto' || why === 'ambiguous' ? [] : available(bare(name), owner, provider);
  return { ok: false, why, message: more.length ? `${text}可用模型包括：${more.join('、')}。` : text };
}

// 没有一个能用时，说最贴近的那个原因
const whyNone = (found) => (found.some((x) => x.kind === 'chat') ? 'disabled' : found.length ? 'kind' : 'missing');

/**
 * 请求里的型号名 → { ok: true, name }（name = 该用的写法）或 { ok: false, why, message }。
 * provider / mainId = 这个会话自己的服务与主模型（官方订阅会话没有）。
 * background = 这个名字不是子 agent 点的：主循环、后台标题与摘要、环境变量里配好的小任务型号。它们的裸名字一律照旧，
 * 只有 custom: 与 auto: 仍然报错——这两种写法是 bridge 自己的，别处不会产生。
 */
export function checkSubagentTarget(name, { owner, provider = null, mainId = '', background = false } = {}) {
  const keep = { ok: true, name };
  if (typeof name !== 'string' || !name.trim()) return keep;
  const want = bare(name);
  const mine = (provider?.models || []).filter((m) => m.enabled);
  const own = mine.find((m) => m.id === name) || (mainId && same(want, mainId) ? { id: mainId } : mine.find((m) => same(m.id, want)));
  if (own) return { ok: true, name: own.id };

  if (/^custom:/i.test(want)) {
    if (!isCustomModelId(want)) return refuse('format', name, { owner, provider });
    const hit = resolveCustomModel(want, owner);
    if (hit) return { ok: true, name: customModelId(hit.provider.id, hit.model.id) };
    const reason = customClosedReason(want, owner);
    if (reason) return refuse('closed', name, { owner, provider, reason });
    const { pid, mid } = parseCustomModel(want);
    return refuse(subagentCandidates(mid, owner).some((x) => x.provider.id === pid && x.model.id === mid) ? 'disabled' : 'missing', name, { owner, provider });
  }
  if (/^auto:/i.test(want)) return isAutoModel(want) ? keep : refuse('auto', name, { owner, provider });
  if (isClaudeName(want) || INHERITS.test(want)) return keep;

  const found = subagentCandidates(want, owner);
  const usable = found.filter((x) => x.enabled && x.kind === 'chat');
  if (usable.length === 1) return { ok: true, name: usable[0].model.id };
  if (background) return keep;
  if (usable.length) return refuse('ambiguous', name, { owner, provider, names: usable.slice(0, MAX_NAMES).map((x) => customModelId(x.provider.id, x.model.id)) });
  return refuse(whyNone(found), name, { owner, provider });
}
