// stage validate：编译能过之外，再查一遍「能装但演起来会出岔子」的地方，报错和提醒都写成人能读懂的话。
//   错误（errors）：编不过；演出必然失败（比如用了没登记的自定义模型去开子会话）。
//   提醒（warnings）：多半是笔误或演员还不演的东西（未知字段、重名提示点、compact / error 块……）。

import { compileScript } from './compile.mjs';

const TOP = new Set(['version', 'title', 'stage', 'preset', 'pace', 'projects', 'sessions', 'limits']);
const STAGE = new Set(['at', 'tz', 'lang', 'theme', 'seed', 'model', 'models', 'prefs', 'clawd']);
const SESSION = new Set(['id', 'project', 'title', 'model', 'origin', 'star', 'archived', 'updated', 'usage', 'parent', 'past', 'live']);
const TURN = new Set(['id', 'at', 'user', 'attach', 'send', 'model', 'mode', 'blocks', 'end']);
const BLOCK_COMMON = new Set(['id', 'cue', 'hold', 'dur', 'cps', 'gap', 'approve']);
const BLOCK_EXTRA = { tool: ['input', 'result', 'error'], ask: ['answer'] };
const KINDS = ['text', 'think', 'tool', 'ask', 'workflow', 'agent', 'spawn', 'report', 'message', 'wait', 'compact', 'error', 'cue'];

export function validateScript(script, { baseDir } = {}) {
  const errors = [], warnings = [];
  let scene = null;
  try { scene = compileScript(script, { baseDir }); } catch (e) { errors.push(String(e.message || e)); return { errors, warnings, scene }; }

  const unknown = (obj, allowed, where) => {
    for (const k of Object.keys(obj || {})) if (!allowed.has(k)) warnings.push(`${where}：不认识的字段「${k}」（拼错了？会被忽略）`);
  };
  unknown(script, TOP, '剧本顶层');
  unknown(script.stage, STAGE, 'stage');

  const cues = new Map();
  const declared = new Set(Object.keys(scene.models || {}));
  const used = new Set();
  (script.sessions || []).forEach((s, si) => {
    const sw = `会话 ${s.id || si + 1}`;
    unknown(s, SESSION, sw);
    for (const [part, list] of [['既往', s.past || []], ['现场', s.live || []]]) list.forEach((t, ti) => {
      const tw = `${sw} › ${part}第 ${ti + 1} 轮`;
      unknown(t, TURN, tw);
      (t.blocks || []).forEach((b, bi) => {
        const kind = KINDS.find((k) => b[k] !== undefined) || '';
        const bw = `${tw} › 第 ${bi + 1} 块（${kind}）`;
        unknown(b, new Set([...BLOCK_COMMON, kind, ...(BLOCK_EXTRA[kind] || [])]), bw);
        if (b.cue) { if (cues.has(b.cue)) warnings.push(`${bw}：提示点「${b.cue}」和 ${cues.get(b.cue)} 重名，录制器按名字等时会认错`); else cues.set(b.cue, bw); }
        if (kind === 'compact' || kind === 'error') warnings.push(`${bw}：演员还不演 ${kind} 块，会跳过`);
        if (part === '既往' && (b.approve || b.hold)) warnings.push(`${bw}：既往轮里的 approve / hold 只影响落盘的审批结论，不会停下等人`);
      });
    });
    if ((s.live || []).some((t) => t.send && typeof t.send === 'object')) warnings.push(`${sw}：send: { after } 演员还不支持，这一轮要靠宿主替它开（send: auto）或人发（send: type）`);
  });
  JSON.stringify(script.sessions || [], (k, v) => { if (typeof v === 'string' && /^custom:p-[0-9a-f]{6,12}:/.test(v)) used.add(v); return v; });
  // 开子会话时点名的模型要真能解析，否则宿主直接拒绝开；别处（工作流 agent、子 agent）只影响显示
  const spawnModels = new Set();
  for (const ss of scene.sessions) for (const t of ss.live) for (const b of t.blocks) if (b.kind === 'spawn' && b.spawn.model) spawnModels.add(b.spawn.model);
  for (const id of used) {
    if (!declared.has(id) && spawnModels.has(id)) errors.push(`开子会话用了自定义服务模型 ${id}，但 stage.models 里没登记：宿主会拒绝开（「这个自定义模型已被删除或停用」）。请在 stage.models 里加上它和显示名`);
    else if (!declared.has(id)) warnings.push(`剧本里用了自定义服务模型 ${id}，stage.models 里没登记：工作流卡、任务面板会显示裸 id。在 stage.models 里加上它和显示名`);
    else if (!scene.models[id]) warnings.push(`stage.models 里 ${id} 没写显示名，界面上会显示裸 id`);
  }
  for (const s of scene.sessions) if (!s.past.length && !s.live.length) warnings.push(`会话 ${s.id}：既没有既往也没有现场，侧栏里不会出现`);
  return { errors, warnings, scene };
}
