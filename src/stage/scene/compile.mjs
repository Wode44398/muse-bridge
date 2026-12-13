// 剧本（人和 agent 编辑的那一层，格式见 bridge build 工作区 design/演出台/剧本schema.md）→ scene（演员与灌状态读的那一层）。
// 编译做的事：补默认值、给没写 id 的轮和块按位置编号、时间全换成毫秒（相对时间换成绝对时刻）、引用的素材文件读进来、
// 每个会话定下真实 uuid（由剧本种子散列，见 ids.mjs）。同一份剧本编译结果逐字节相同。
//
// 这里只做演员要用到的最低限度检查；完整的人话报错是 stage validate（第一期 M3）。

import fs from 'node:fs';
import path from 'node:path';
import { uuidFor } from '../ids.mjs';

export const SCENE_KIND = 'bridge-stage-scene';

const UNIT = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** '800ms' | '1.5s' | '2m' | 1500 → 毫秒。 */
export function parseDuration(v, where) {
  if (v == null) return null;
  if (typeof v === 'number' && isFinite(v)) return v;
  const m = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(String(v).trim());
  if (!m) throw new Error(`${where}：时长写法不对（${v}），应形如 800ms / 1.5s / 2m`);
  return Math.round(Number(m[1]) * UNIT[m[2]]);
}

/** '-2h' | '+90s' | '-3d4h' | ISO 8601 → 绝对毫秒时间戳。 */
export function parseTime(v, atMs, where) {
  if (v == null) return null;
  const s = String(v).trim();
  const rel = /^([+-]?)((?:\d+(?:\.\d+)?(?:ms|s|m|h|d))+)$/.exec(s);
  if (rel) {
    let ms = 0;
    for (const p of rel[2].matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h|d)/g)) ms += Number(p[1]) * UNIT[p[2]];
    return Math.round(atMs + (rel[1] === '-' ? -ms : ms));
  }
  const t = Date.parse(s);
  if (!isFinite(t)) throw new Error(`${where}：时间写法不对（${v}），应形如 -2h / +90s 或 ISO 8601`);
  return t;
}

const BLOCK_KINDS = ['text', 'think', 'tool', 'ask', 'workflow', 'agent', 'spawn', 'report', 'message', 'wait', 'compact', 'error'];

function readText(v, baseDir, where) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (v && typeof v.file === 'string') {
    const f = path.resolve(baseDir, v.file);
    try { return fs.readFileSync(f, 'utf8'); } catch { throw new Error(`${where}：读不到素材文件 ${v.file}`); }
  }
  throw new Error(`${where}：文本要么是字符串，要么是 { file }`);
}

function compileBlocks(list, prefix, ctx) {
  return (list || []).map((b, i) => {
    const where = `${prefix} 第 ${i + 1} 块`;
    if (!b || typeof b !== 'object') throw new Error(`${where}：不是对象`);
    const kind = BLOCK_KINDS.find((k) => b[k] !== undefined) || (b.cue !== undefined ? 'cue' : null);
    if (!kind) throw new Error(`${where}：认不出是什么块（要有 ${BLOCK_KINDS.join(' / ')} / cue 之一）`);
    const id = b.id || `${prefix}.b${i + 1}`;
    const out = {
      id, kind,
      ...(b.cue !== undefined && kind !== 'cue' ? { cue: String(b.cue) } : {}),
      ...(b.hold ? { hold: true } : {}),
      dur: parseDuration(b.dur, where),
      cps: b.cps ?? null,
      gap: parseDuration(b.gap, where),
      // 审批：工具、工作流、子 agent 都可能要人批（真 CLI 对这几类都会问）
      approve: null,
    };
    if (b.approve != null) {
      if (!['tool', 'workflow', 'agent', 'spawn', 'report', 'message'].includes(kind)) throw new Error(`${where}：只有工具、工作流、子 agent、开子会话、发消息能写 approve`);
      if (!['click', 'allow', 'always', 'deny'].includes(b.approve)) throw new Error(`${where}：approve 只能是 click / allow / always / deny（现在是 ${b.approve}）`);
      out.approve = b.approve;
    }
    switch (kind) {
      case 'text': out.text = readText(b.text, ctx.baseDir, where); break;
      case 'think': out.text = readText(b.think, ctx.baseDir, where); break;
      case 'tool':
        out.tool = String(b.tool);
        out.input = b.input && typeof b.input === 'object' ? b.input : {};
        out.result = readText(b.result ?? '', ctx.baseDir, where);
        out.isError = b.error === true;
        break;
      case 'ask':
        if (!Array.isArray(b.ask) || !b.ask.length) throw new Error(`${where}：ask 要是非空数组`);
        out.questions = b.ask;
        out.answer = b.answer ?? 'click';
        break;
      case 'workflow': {
        const w = b.workflow || {};
        if (!Array.isArray(w.agents) || !w.agents.length) throw new Error(`${where}：workflow 要有 agents`);
        out.workflow = {
          id: w.id || id,
          name: String(w.name || 'workflow'),
          description: String(w.description || w.name || ''),
          phases: (w.phases || []).map((p) => ({ title: String(p.title), ...(p.detail ? { detail: String(p.detail) } : {}) })),
          // 并发闸门（同时在跑的 agent 上限，先派先得）：给了就由演员排队，agent 的 start 只当派出时刻的缺省值
          concurrency: w.concurrency != null ? Math.max(1, Math.floor(Number(w.concurrency)) || 1) : 0,
          // 每个 agent 默认的出字速度（tok/s），写进子 agent 转录，宿主照真实逻辑算卡上的速率
          tps: Number(w.tps) > 0 ? Number(w.tps) : 55,
          // 计时按拟真速度快进：'natural' = 自然时长 ÷ 块的 dur；数字 = 直接给倍数。前端显示时长时乘上它（lib/stage.js）
          timer: w.timer === 'natural' ? 'natural' : Number(w.timer) > 1 ? Number(w.timer) : null,
          // 聚合出字速度：卡上的 tok/s 落在 mean 附近、平滑抖动 ±jitter；在跑的 agent 少时按 n/(n+k) 亚线性下降
          rate: w.rate && Number(w.rate.mean) > 0 ? { mean: Number(w.rate.mean), jitter: Math.min(0.5, Math.max(0, Number(w.rate.jitter ?? 0.08))), k: Number(w.rate.k) > 0 ? Number(w.rate.k) : 12 } : null,
          agents: w.agents.map((a, k) => {
            const aw = `${where} agent ${a.id || k + 1}`;
            const after = a.after == null ? [] : (Array.isArray(a.after) ? a.after : [a.after]).map(String);
            const stalls = (Array.isArray(a.stalls) ? a.stalls : []).map((st, j) => {
              const v = Array.isArray(st) ? { at: st[0], dur: st[1], retry: st[2] } : (st || {});
              const at = parseDuration(v.at, `${aw} 第 ${j + 1} 段卡住的 at`), dur = parseDuration(v.dur, `${aw} 第 ${j + 1} 段卡住的 dur`);
              if (at == null || dur == null) throw new Error(`${aw}：stalls 每段要有 at（相对开跑）和 dur`);
              return { at, dur, retry: v.retry === true };
            });
            return {
              id: String(a.id || `a${k + 1}`),
              label: String(a.label || a.id || `agent-${k + 1}`),
              phase: a.phase ? String(a.phase) : null,
              model: a.model ? String(a.model) : null,
              prompt: a.prompt ? String(a.prompt) : '',
              start: parseDuration(a.start ?? '0s', aw),
              dur: parseDuration(a.dur ?? '10s', aw),
              dispatch: a.dispatch != null ? parseDuration(a.dispatch, aw) : null,
              // 首字延迟（拿到槽到第一条回复，自然时间，随块的 dur 一起缩放）；不写按长尾分布给（workflow-sim.mjs defaultTtft）
              ttft: a.ttft != null ? parseDuration(a.ttft, aw) : null,
              after,
              stalls,
              fail: a.fail == null || a.fail === false ? null : (a.fail === true ? 'agent failed' : String(a.fail)),
              tps: Number(a.tps) > 0 ? Number(a.tps) : null,
              tokens: Number(a.tokens) || 0,
              toolCalls: Number(a.toolCalls) || 0,
              result: readText(a.result ?? '', ctx.baseDir, where),
            };
          }),
          result: readText(w.result ?? '', ctx.baseDir, where),
        };
        {
          const ids = new Set();
          for (const a of out.workflow.agents) { if (ids.has(a.id)) throw new Error(`${where}：工作流 agent id 重复：${a.id}`); ids.add(a.id); }
          for (const a of out.workflow.agents) for (const d of a.after) if (!ids.has(d)) throw new Error(`${where}：agent ${a.id} 的 after 指向不存在的 ${d}`);
        }
        break;
      }
      case 'agent': {
        const a = b.agent || {};
        out.agent = { id: a.id || id, type: String(a.type || 'general-purpose'), description: String(a.description || ''), prompt: String(a.prompt || ''), model: a.model ? String(a.model) : null, result: readText(a.result ?? '', ctx.baseDir, where), tokens: Number(a.tokens) || 0 };
        break;
      }
      case 'spawn': {
        // 开子会话：经宿主真的 start_session 工具开出来；子会话的轮在它自己的 live 里（第一轮 send: auto）
        const v = typeof b.spawn === 'string' ? { session: b.spawn } : (b.spawn || {});
        if (!v.session) throw new Error(`${where}：spawn 要给子会话 id`);
        out.spawn = { session: String(v.session), title: v.title ? String(v.title) : null, model: v.model ? String(v.model) : null, prompt: v.prompt != null ? readText(v.prompt, ctx.baseDir, where) : null, background: v.background ? String(v.background) : '', initiation: v.initiation || 'user_asked' };
        break;
      }
      case 'report':
      case 'message': {
        // 给别的会话发消息（经宿主真的 send_message 工具）；report = 发给自己的父会话
        const v = typeof b[kind] === 'string' ? { text: b[kind] } : (b[kind] || {});
        out.kind = 'message';
        out.message = { to: kind === 'report' ? null : String(v.to || ''), text: readText(v.text ?? '', ctx.baseDir, where) };
        if (kind === 'message' && !out.message.to) throw new Error(`${where}：message 要给 to（目标会话 id）`);
        break;
      }
      case 'wait': out.dur = parseDuration(b.wait, where); break;
      case 'cue': out.cue = String(b.cue); break;
      default: out.raw = b[kind];   // compact / error：演员还不演，编译时原样带着
    }
    return out;
  });
}

function compileTurn(t, prefix, i, atMs, ctx, live) {
  const where = `${prefix} ${live ? '现场' : '既往'}第 ${i + 1} 轮`;
  if (!t || typeof t.user !== 'string') throw new Error(`${where}：要有 user（用户说的话）`);
  const id = t.id || `${prefix}.${live ? 'l' : 'p'}${i + 1}`;
  const send = t.send == null ? (live ? 'type' : null) : (typeof t.send === 'object' ? { after: String(t.send.after) } : String(t.send));
  return {
    id, user: t.user, attach: t.attach || [],
    at: parseTime(t.at, atMs, where),
    send, model: t.model || null, mode: t.mode || null,
    blocks: compileBlocks(t.blocks, id, ctx),
    end: t.end || null,
  };
}

/** 剧本对象 → scene。baseDir：剧本文件所在目录（素材路径相对它）。 */
export function compileScript(script, { baseDir = process.cwd() } = {}) {
  if (!script || typeof script !== 'object') throw new Error('剧本不是对象');
  if (script.kind === SCENE_KIND) return script;   // 已经是编译过的
  if (script.version !== 1) throw new Error('剧本 version 要是 1');
  const st = script.stage || {};
  const atMs = Date.parse(st.at);
  if (!isFinite(atMs)) throw new Error('stage.at 要是 ISO 8601 时间，例如 2026-10-30T09:12:00+08:00');
  const seed = st.seed ?? 1;
  const ctx = { baseDir };
  const pace = script.pace || {};
  const projects = (script.projects || []).map((p, i) => {
    if (!p.id || !p.name) throw new Error(`第 ${i + 1} 个项目：要有 id 和 name`);
    return { id: String(p.id), name: String(p.name), dir: String(p.dir || p.name), files: p.files || {} };
  });
  const projIds = new Set(projects.map((p) => p.id));
  const sessIds = new Set();
  const sessions = (script.sessions || []).map((s, i) => {
    const prefix = s.id || `s${i + 1}`;
    if (sessIds.has(prefix)) throw new Error(`会话 id 重复：${prefix}`);
    sessIds.add(prefix);
    if (s.project && !projIds.has(s.project)) throw new Error(`会话 ${prefix}：项目 ${s.project} 没有定义`);
    return {
      id: prefix,
      sid: uuidFor(seed, 'session:' + prefix),
      project: s.project || null,
      title: s.title || null,
      model: s.model || null,
      origin: s.origin || null,
      star: !!s.star,
      archived: !!s.archived,
      updated: parseTime(s.updated, atMs, `会话 ${prefix} 的 updated`),
      usage: s.usage || null,
      parent: s.parent || null,
      past: (s.past || []).map((t, k) => compileTurn(t, prefix, k, atMs, ctx, false)),
      live: (s.live || []).map((t, k) => compileTurn(t, prefix, k, atMs, ctx, true)),
    };
  });
  if (!sessions.length) throw new Error('剧本里至少要有一个会话');
  for (const s of sessions) if (s.parent && !sessIds.has(s.parent.session)) throw new Error(`会话 ${s.id}：父会话 ${s.parent.session} 没有定义`);
  // 子会话 / 消息的引用都得对得上：spawn 的子会话要以当前会话为父；message 的目标要存在
  for (const s of sessions) for (const t of [...s.past, ...s.live]) for (const b of t.blocks) {
    if (b.kind === 'spawn') {
      const c = sessions.find((x) => x.id === b.spawn.session);
      if (!c) throw new Error(`${b.id}：spawn 的子会话 ${b.spawn.session} 没有定义`);
      if (!c.parent || c.parent.session !== s.id) throw new Error(`${b.id}：子会话 ${c.id} 的 parent 要写成 ${s.id}`);
      if (!c.live.length || c.live[0].send !== 'auto') throw new Error(`${b.id}：子会话 ${c.id} 的第一轮现场要是 send: auto（由开会话那一下触发）`);
      if (!b.spawn.title) b.spawn.title = c.title || c.id;
      if (b.spawn.prompt == null) b.spawn.prompt = c.live[0].user;
    }
    if (b.kind === 'message') {
      const to = b.message.to || (s.parent && s.parent.session);
      if (!to || !sessIds.has(to)) throw new Error(`${b.id}：消息的目标会话${to ? ' ' + to + ' 没有定义' : '（父会话）不存在'}`);
      b.message.to = to;
    }
  }
  return {
    kind: SCENE_KIND, version: 1,
    title: script.title || '',
    seed, at: atMs,
    tz: st.tz || 'Asia/Shanghai', lang: st.lang || 'zh', theme: st.theme || 'dark', model: st.model || 'claude-opus-5-5',
    preset: script.preset || {},
    // 自定义服务的模型（custom:<服务 id>:<模型 id> → 显示名）：灌状态时登记成同 id 的模型服务，宿主照真实逻辑解析、显示
    models: compileModels(st.models),
    prefs: st.prefs && typeof st.prefs === 'object' ? st.prefs : {},
    clawd: st.clawd !== false,
    pace: {
      cps: Number(pace.cps) || 38,
      thinkCps: Number(pace.think_cps) || 60,
      toolGap: parseDuration(pace.tool_gap ?? '600ms', 'pace.tool_gap'),
    },
    projects, sessions,
    limits: script.limits || null,
    baseDir,
  };
}

/** 从文件读：.json（剧本或 scene）。YAML 第一期 M3 再加。 */
export function loadSceneFile(file) {
  const abs = path.resolve(file);
  let obj;
  try { obj = JSON.parse(fs.readFileSync(abs, 'utf8')); } catch (e) { throw new Error(`读不了剧本 ${abs}：${e.message}`); }
  return compileScript(obj, { baseDir: path.dirname(abs) });
}

function compileModels(v) {
  if (v == null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw new Error('stage.models 要是对象：{ "custom:<服务 id>:<模型 id>": "显示名" }');
  const out = {};
  for (const [id, label] of Object.entries(v)) {
    if (!/^custom:p-[0-9a-f]{6,12}:.+$/.test(id)) throw new Error(`stage.models 里的 ${id} 不是 custom:p-<服务 id>:<模型 id> 的写法`);
    out[id] = label == null ? '' : String(label);
  }
  return out;
}
