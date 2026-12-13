// 模型中心（设置 › 模型中心，只给服务器主机）的服务管理：列服务、改服务的地址 / 名字 / 启停 / 线路、测试连接。
// 全是 /api/model-hub/* 的薄封装（经进程内请求；校验、Key 加密落盘、给 Claude / dimensio / Codex / agy / Studio 的推送都在路由与注册表里）。
// 模型去向、高级调用配置、新建 / 删除服务仍只在设置页里做（那几步要看识别结果勾选，界面更合适）。
// Key 不出服务端：视图里只有 hasKey；改 Key 只用用户在对话里明确给的。

import { defineGroup, defineOp, OpError } from '../registry.mjs';
import { internalRequest, routeError } from '../internal.mjs';

defineGroup('hub', '模型中心', '设置 › 模型中心里共用的模型服务（Claude、dimensio、Codex、Antigravity、Media Studio 都从这里取）：看服务、改接口地址 / 名字 / 启停 / 线路、测试连接。只有服务器主机能用。');

const NEED = ['server.manage'];
// 同机 agent 实例（dimensio / codex / agy）不能改：别让 agent 自己给自己换服务地址
const noInstance = (ctx) => (ctx && ctx.agentCaller && ctx.agentCaller !== 'api'
  ? '同机 agent 实例不能管理模型中心（请用户在 设置 › 模型中心 里改）' : null);
const SECRET_RULE = 'Key 只用用户在对话里明确给的，填前先确认；返回里没有 Key（只有 hasKey）。';

function fail(r, what) {
  const code = r.status === 403 ? 'forbidden' : r.status === 401 ? 'unauthorized' : r.status === 404 ? 'not_found' : r.status === 400 ? 'bad_args' : r.status === 504 ? 'timeout' : 'failed';
  throw new OpError(code, what + '：' + routeError(r));
}
async function get(env, url, what) {
  const r = await internalRequest(env.identity, 'GET', url);
  if (r.status !== 200 || !r.json?.ok) fail(r, what);
  return r.json;
}
async function post(env, url, body, what, timeoutMs) {
  const r = await internalRequest(env.identity, 'POST', url, body || {}, timeoutMs ? { timeoutMs } : {});
  if (r.status !== 200 || !r.json?.ok) fail(r, what);
  return r.json;
}

const lineView = (l) => ({ id: l.id, label: l.label, ...(l.baseUrl ? { baseUrl: l.baseUrl } : {}), enabled: l.enabled !== false, hasKey: !!l.hasKey, ...(l.state && l.state.status ? { state: l.state.status } : {}) });
export function serviceView(s, { models = false } = {}) {
  return {
    id: s.id, name: s.name, kind: s.kind, baseUrl: s.baseUrl, enabled: s.enabled !== false,
    members: !!s.members, useProxy: s.useProxy !== false, timeoutSec: s.timeoutSec, ...(s.retries != null ? { retries: s.retries } : {}),
    strategy: s.strategy, ...(s.native ? { native: s.native } : {}),
    lines: (s.lines || []).map(lineView),
    counts: s.counts, agents: s.agents || [], defaultModel: s.defaultModel || '',
    ...(models ? { models: (s.models || []).map((m) => ({ id: m.id, kind: m.kind, ...(m.label ? { label: m.label } : {}), agents: m.agents || [] })) } : {}),
  };
}

async function services(env) {
  return (await get(env, '/api/model-hub', '读模型中心')).services || [];
}
async function serviceOf(env, id) {
  const all = await services(env);
  const s = all.find((x) => x.id === id) || all.find((x) => x.name === id);
  if (!s) throw new OpError('not_found', `模型中心里没有服务「${id}」`, { hint: '现有：' + all.map((x) => `${x.name}（${x.id}）`).join('、') });
  return s;
}

defineOp({
  name: 'hub.services', title: '列模型中心的服务',
  desc: '每个服务：id、name、kind（协议 openai / anthropic / gemini / chatgpt）、baseUrl（接口地址）、enabled、members（共享给成员）、useProxy（走出站代理）、'
    + 'lines（线路 = 一把 Key，可各带自己的地址 baseUrl；hasKey、state）、counts（各种类模型数）、agents（有模型去向的 agent）。给 id（或服务名）只看那一个并带上模型清单与去向。',
  need: NEED, deny: noInstance,
  params: { id: { type: 'string', max: 60, desc: '服务 id（h-…）或名字；不给 = 全部' } },
  handler: async (ctx, args, env) => {
    if (args.id) return { service: serviceView(await serviceOf(env, args.id), { models: true }) };
    return { services: (await services(env)).map((s) => serviceView(s)) };
  },
});

const PATCH_KEYS = ['name', 'baseUrl', 'enabled', 'members', 'useProxy', 'timeoutSec', 'retries', 'strategy', 'defaultModel'];
defineOp({
  name: 'hub.service_update', title: '改模型中心的服务',
  desc: '改接口地址、名字、启停、共享给成员、走代理、超时、重试、线路轮换（strategy：failover / round-robin）、默认模型。'
    + 'lines 按 id 合并进现有线路（只改给了的字段：label、baseUrl、enabled、key）；不带 id 的条目是新加一条线路（要带 key）；remove=true 删掉那条（至少留一条）。'
    + '改完各 agent 的模型菜单当场跟上（同设置页里保存）；建议接着用 hub.service_test 测一下。' + SECRET_RULE,
  access: 'write', need: NEED, deny: noInstance,
  params: {
    id: { type: 'string', required: true, max: 60, desc: '服务 id（h-…）或名字' },
    name: { type: 'string', max: 40 },
    baseUrl: { type: 'string', max: 500, desc: '接口地址（如 https://…/v1）' },
    enabled: { type: 'boolean' },
    members: { type: 'boolean', desc: '共享给成员' },
    useProxy: { type: 'boolean', desc: '走出站代理' },
    timeoutSec: { type: 'integer', min: 10, max: 3600 },
    retries: { type: 'integer', min: 0, max: 5 },
    strategy: { type: 'string', enum: ['failover', 'round-robin'] },
    defaultModel: { type: 'string', max: 200 },
    lines: { type: 'array', desc: '[{ id?, label?, baseUrl?, enabled?, key?, remove? }]' },
  },
  example: { id: 'h-10b80c97', baseUrl: 'https://example.com/v1' },
  handler: async (ctx, args, env) => {
    const s = await serviceOf(env, args.id);
    const patch = {};
    for (const k of PATCH_KEYS) if (args[k] !== undefined) patch[k] = args[k];
    if (Array.isArray(args.lines)) {
      const byId = new Map(args.lines.filter((l) => l && l.id).map((l) => [String(l.id), l]));
      for (const id of byId.keys()) if (!s.lines.some((l) => l.id === id)) throw new OpError('bad_args', `这个服务没有线路「${id}」`, { hint: '现有：' + s.lines.map((l) => l.id).join('、') });
      const lines = [];
      for (const l of s.lines) {
        const p = byId.get(l.id);
        if (p && p.remove === true) continue;
        const next = { id: l.id, label: l.label, baseUrl: l.baseUrl || '', enabled: l.enabled !== false };
        if (p) {
          if (typeof p.label === 'string') next.label = p.label;
          if (typeof p.baseUrl === 'string') next.baseUrl = p.baseUrl;
          if (typeof p.enabled === 'boolean') next.enabled = p.enabled;
          if (typeof p.key === 'string' && p.key.trim()) next.key = p.key;
        }
        lines.push(next);
      }
      for (const p of args.lines.filter((l) => l && !l.id)) {
        if (typeof p.key !== 'string' || !p.key.trim()) throw new OpError('bad_args', '新加的线路要带 key');
        lines.push({ label: typeof p.label === 'string' ? p.label : '', baseUrl: typeof p.baseUrl === 'string' ? p.baseUrl : '', enabled: p.enabled !== false, key: p.key });
      }
      if (!lines.length) throw new OpError('bad_args', '至少要留一条线路（不要了就在设置页里删掉整个服务）');
      patch.lines = lines;
    }
    if (!Object.keys(patch).length) throw new OpError('bad_args', '没有要改的字段', { hint: '例：{ "id": "h-…", "baseUrl": "https://…/v1" }' });
    const r = await post(env, '/api/model-hub/update', { id: s.id, patch }, '修改服务');
    const after = r.service;
    const changed = PATCH_KEYS.filter((k) => k in patch && JSON.stringify(s[k]) !== JSON.stringify(after[k])).map((k) => ({ key: k, from: s[k], to: after[k] }));
    return { service: serviceView(after), changed, ...(patch.lines ? { linesUpdated: true } : {}), ...(r.warnings?.length ? { warnings: r.warnings } : {}) };
  },
});

defineOp({
  name: 'hub.service_test', title: '测试模型中心服务的连接',
  desc: '用一条线路真打一次一两句话的请求（花极少的钱）。model 不给 = 服务的默认模型，再不行用第一个文本模型；lineId 不给 = 第一条启用的线路。返回 result: { ok, status, ms, error? }。',
  access: 'write', slow: true, need: NEED, deny: noInstance,
  params: {
    id: { type: 'string', required: true, max: 60, desc: '服务 id（h-…）或名字' },
    lineId: { type: 'string', max: 20 },
    model: { type: 'string', max: 200 },
  },
  handler: async (ctx, args, env) => {
    const s = await serviceOf(env, args.id);
    const model = args.model || s.defaultModel || (s.models || []).find((m) => m.kind === 'text')?.id || '';
    if (!model) throw new OpError('bad_args', '这个服务没有文本模型，要给 model');
    const r = await post(env, '/api/model-hub/test', { id: s.id, ...(args.lineId ? { lineId: args.lineId } : {}), model }, '测试连接', 90_000);
    return { model, result: r.result };
  },
});
