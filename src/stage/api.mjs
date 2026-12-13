// 演出接口 /api/stage/* 的实现：只由 routes.mjs 在过了隔离校验的演出实例里动态载入。接口约定见 bridge build 工作区
// design/演出台/接口.md。

import { requireCtx, contextFor } from '../runtime/identity.mjs';
import { readBody } from '../runtime/body.mjs';
import { _setSseTap } from '../runtime/sse.mjs';
import { _setQueryForTest } from '../agents/claude.mjs';
import * as sseTap from './sse-tap.mjs';
import { startShow, advance, toWall, clockMode, stageT, stageAt, actorStates, stageTimer } from './clock.mjs';
import { compileScript, loadSceneFile } from './scene/compile.mjs';
import { makeDirector } from './director.mjs';
import { makeStageQuery } from './actor/query.mjs';
import { seedScene } from './seed.mjs';
import { _setHostTimerImpl } from '../runtime/host-timer.mjs';
import { _setChildIdSource } from '../runtime/session-family/spawn.mjs';
import { busTap } from '../runtime/bus.mjs';
import { toolUseId } from './ids.mjs';
import { scheduleAgents } from './actor/workflow-sim.mjs';

export const STAGE_API_VERSION = 1;

const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };


/** 剧本 → 录制器开页前要注入的东西（localStorage 键、时区、开演时刻、随机种子）。 */
function presetOf(scene) {
  const dark = scene.theme !== 'light';
  // 界面偏好（前端 lib/state.svelte.js 的 bridge-prefs：桌宠、输入建议、Token 速率……）：剧本 stage.prefs 原样合进去，
  // stage.clawd:false 关掉桌宠。缺的字段前端按默认值补，所以只写剧本给了的
  const prefs = { ...(scene.prefs || {}) };
  // 演出专用的界面覆盖不进产品偏好（bridge-prefs 只收认得的字段），单独成键，前端 lib/stage.js 只在演出模式里读
  const stageKeys = {};
  if (prefs.wfDotRows != null) { stageKeys['bridge-stage-wf-rows'] = String(Math.max(0, Math.floor(Number(prefs.wfDotRows)) || 0)); delete prefs.wfDotRows; }
  if (scene.clawd === false) prefs.clawd = { ...(prefs.clawd && typeof prefs.clawd === 'object' ? prefs.clawd : {}), on: false };
  return {
    localStorage: {
      'bridge-stage': '1',
      'bridge-theme': dark ? 'dark' : 'light',
      'bridge-glass': dark ? 'A' : 'B',
      'bridge-lang': scene.lang === 'en' ? 'en' : 'zh',
      'bridge-auto-update': '0',
      ...(Object.keys(prefs).length ? { 'bridge-prefs': JSON.stringify(prefs) } : {}),
      ...stageKeys,
      ...wfScaleKey(scene),
      ...Object.fromEntries(Object.entries(scene.preset || {}).map(([k, v]) => [k, String(v)])),
    },
    tz: scene.tz, lang: scene.lang, at: scene.at, seed: scene.seed,
  };
}

// 工作流计时快进的倍数：现场轮里写了 timer 的工作流，按它的工具行 id（演员也用这个 id）记下倍数——前端开页前就要知道，
// 所以在装剧本时就排一遍（排程是确定的，和演员开演时排出来的一样）
function wfScaleKey(scene) {
  const out = {};
  for (const s of scene.sessions) for (const t of s.live) for (const b of t.blocks) {
    if (b.kind !== 'workflow' || !b.workflow.timer) continue;
    let k = typeof b.workflow.timer === 'number' ? b.workflow.timer : 0;
    if (b.workflow.timer === 'natural' && b.dur > 0) k = scheduleAgents(b.workflow.agents, { concurrency: b.workflow.concurrency }).end / b.dur;
    if (k > 1) out[toolUseId(scene.seed, s.sid + ':' + b.id)] = Math.round(k * 1000) / 1000;
  }
  return Object.keys(out).length ? { 'bridge-stage-wf-scale': JSON.stringify(out) } : {};
}

export function mountStageApi(router, { identify }, r) {
  _setSseTap(sseTap);
  // 总线事件流水（带演出时间）：逐帧比对时查「哪条广播落在了哪一刻」——两遍录出来某个状态翻转时刻不同，先看这里
  const busLog = [];
  busTap((key, ev) => {
    if (clockMode() === 'real' || !ev || !ev.type) return;
    busLog.push({ t: stageT(), type: ev.type, ...(ev.sessionId ? { sid: ev.sessionId } : {}) });
    if (busLog.length > 2000) busLog.splice(0, busLog.length - 2000);
  });
  const startedAt = Date.now();
  let director = null;
  let busy = Promise.resolve();   // clock / release 串行：两次推进交错会打乱事件顺序

  const body = async (req) => { try { return JSON.parse((await readBody(req, 8 * 1024 * 1024)) || '{}'); } catch { return null; } };
  const serial = (fn) => { const p = busy.then(fn, fn); busy = p.catch(() => {}); return p; };

  router.on('GET', '/api/stage/state', (req, res) => {
    if (!requireCtx(identify, req, res)) return;
    json(res, 200, {
      stage: true,
      api: STAGE_API_VERSION,
      rev: process.env.BRIDGE_STAGE_REV || null,
      root: r.root,
      startedAt,
      pid: process.pid,
      clock: { mode: clockMode(), t: stageT(), at: stageAt() || null },
      scene: director ? {
        title: director.scene.title,
        sessions: director.scene.sessions.map((s) => ({ id: s.id, sid: s.sid, title: s.title })),
        cues: director.cueList(),
        map: director.map,
        warnings: director.warnings.slice(-50),
      } : null,
      actors: actorStates(),
      conns: sseTap.snapshot(),
      bus: busLog.slice(-400),
    });
  });

  router.on('POST', '/api/stage/load', async (req, res) => {
    const ctx0 = requireCtx(identify, req, res);
    if (!ctx0) return;
    if (director) return json(res, 409, { error: '已经装过剧本了：换剧本请 stage down 再 up' });
    const b = await body(req);
    if (!b) return json(res, 400, { error: '请求体不是 JSON' });
    let scene;
    try {
      scene = b.path ? loadSceneFile(String(b.path)) : compileScript(b.scene, { baseDir: b.baseDir || process.cwd() });
    } catch (e) { return json(res, 400, { error: String(e.message || e) }); }
    try {
      const ctx = contextFor({ kind: 'admin' });
      director = makeDirector(scene, { key: ctx.key, vault: ctx.cwd });
      seedScene(scene, { ctx, director });
      _setQueryForTest(makeStageQuery(director));
      startShow(scene.at);
      _setHostTimerImpl(stageTimer);
      _setChildIdSource((info) => director.childIdFor(info));
    } catch (e) {
      console.error('[stage] 装剧本失败：', e);
      return json(res, 500, { error: String(e.message || e) });
    }
    console.log(`[stage] 已装剧本「${scene.title}」：${scene.sessions.length} 个会话，开演时刻 ${new Date(scene.at).toISOString()}`);
    json(res, 200, {
      ok: true,
      sessions: scene.sessions.map((s) => ({ id: s.id, sid: s.sid, title: s.title, project: s.project })),
      preset: presetOf(scene),
    });
  });

  router.on('POST', '/api/stage/clock', async (req, res) => {
    if (!requireCtx(identify, req, res)) return;
    if (!director) return json(res, 409, { error: '还没装剧本（先 POST /api/stage/load）' });
    const b = await body(req);
    if (!b) return json(res, 400, { error: '请求体不是 JSON' });
    try {
      const out = await serial(async () => {
        if (b.mode === 'wall') { toWall(); return { t: stageT(), mode: 'wall' }; }
        const t = Number(b.t);
        if (!Number.isFinite(t)) throw Object.assign(new Error('t 要是数字（毫秒）'), { status: 400 });
        const a = await advance(t);
        return { t: a.t, mode: 'frame', ...(a.stalled.length ? { stalled: a.stalled } : {}) };
      });
      json(res, 200, { ...out, conns: sseTap.snapshot(), cues: director.drainCues() });
    } catch (e) { json(res, e.status || 500, { error: String(e.message || e) }); }
  });

  router.on('POST', '/api/stage/release', async (req, res) => {
    if (!requireCtx(identify, req, res)) return;
    if (!director) return json(res, 409, { error: '还没装剧本' });
    const b = await body(req);
    if (!b || !b.cue) return json(res, 400, { error: '要给 cue' });
    const out = await serial(async () => director.release(String(b.cue), b.answer));
    json(res, out.ok ? 200 : 409, out);
  });
}
