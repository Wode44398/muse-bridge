// 演出体检：起一台真的演出实例（本仓库的 src/stage/boot.mjs，隔离的临时目录），装一份标准剧本，经 HTTP 像用户那样发消息，
// 逐帧推进演出时钟直到演完，再看宿主那一侧：侧栏列表、刷新后的历史重建、工作流 / 子 agent 卡、审批结论、子会话与家族。
//
// 它跑的是演出台依赖的全部宿主代码：Claude 读循环（frames / task-events / permission）、history-parse、session-list、
// 会话工具（start_session / send_message）、SSE。改了这些、演出台就可能跟不上——这个测试当场报出来。
// 不起浏览器、不构建前端，十几秒跑完。改到上面这些代码时必跑（见 AGENTS.md「演出台」）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { STAGE_MARKER } from './isolation.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const SCRIPT = {
  version: 1,
  title: '演出体检',
  stage: { at: '2026-12-10T10:00:00+08:00', seed: 3, model: 'claude-opus-5-5', models: { 'custom:p-0a1b2c3d:demo-model': 'Demo-Model' } },
  projects: [{ id: 'p', name: '体检项目', dir: '体检项目' }],
  sessions: [
    { id: 'old', project: 'p', title: '既往会话', updated: '-2h', star: true, past: [{ user: '旧问题', blocks: [{ text: '旧回答' }] }] },
    {
      id: 's1', project: 'p', title: '体检主会话',
      live: [
        {
          user: '开始体检',
          blocks: [
            { think: '想一下', dur: '400ms' },
            { text: '先跑一条命令。', cue: 'say' },
            { tool: 'Bash', input: { command: 'echo hi', description: '打个招呼' }, approve: 'allow', cue: 'bash', result: 'hi', dur: '300ms' },
            // 并发 2：a1、a2 先跑，a3 排队；a2 卡住一段后重试；a3 失败，脚本另起 a4 重来（after 指向 a3）
            { workflow: { id: 'wf', name: 'checkup', description: '并行几件事', phases: [{ title: 'Do' }], concurrency: 2, timer: 3, rate: { mean: 400 },
              agents: [{ id: 'a1', label: 'do:a', phase: 'Do', model: 'custom:p-0a1b2c3d:demo-model', dur: '2s', tokens: 1000, toolCalls: 1, result: 'A 好了' },
                { id: 'a2', label: 'do:b', phase: 'Do', dur: '3s', tokens: 800, toolCalls: 1, result: 'B 好了', stalls: [{ at: '1s', dur: '1s', retry: true }] },
                { id: 'a3', label: 'do:c', phase: 'Do', dispatch: '0.2s', dur: '1s', fail: '超时' },
                { id: 'a4', label: 'do:c', phase: 'Do', after: 'a3', dur: '1s', result: 'C 好了' }], result: '都好了' }, cue: 'wf' },
            { agent: { id: 'ag', type: 'Explore', description: '查一下', prompt: '查', result: '查到了', tokens: 500 }, dur: '1.5s' },
            { spawn: { session: 's2', title: '体检子会话' }, approve: 'allow', cue: 'spawn' },
            { text: '交给子会话了。', cue: 'end1' },
          ],
        },
        { user: '（子会话回报）', send: 'auto', blocks: [{ text: '收到子会话的结果。', cue: 'got' }] },
        { user: '（子会话停下）', send: 'auto', blocks: [{ text: '全部完成。', cue: 'done' }] },
      ],
    },
    {
      id: 's2', project: 'p', title: '体检子会话', parent: { session: 's1', kind: 'spawn' },
      live: [{ user: '去查一件事', send: 'auto', blocks: [{ wait: '3s' }, { text: '查完了。' }, { report: '结果：一切正常' }, { text: '已回报。' }] }],
    },
  ],
};

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  s.on('error', reject);
});

async function bootStage() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-health-'));
  fs.writeFileSync(path.join(root, STAGE_MARKER), '');
  const d = (...p) => { const x = path.join(root, ...p); fs.mkdirSync(x, { recursive: true }); return x; };
  const port = await freePort();
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(BRIDGE_|CLAUDE_|ANTHROPIC_|VAULT_PATH$|HTTPS?_PROXY$|NODE_OPTIONS$)/i.test(k)) env[k] = v;
  Object.assign(env, {
    BRIDGE_STAGE: '1', BRIDGE_STAGE_ROOT: root, BRIDGE_NO_AUTH: '1', PORT: String(port),
    BRIDGE_DATA_ROOT: d('root'), VAULT_PATH: d('vault'), BRIDGE_USERS_ROOT: d('users'), CLAUDE_CONFIG_DIR: d('home', '.claude'),
    HOME: d('home'), USERPROFILE: d('home'), TEMP: d('tmp'), TMP: d('tmp'), TMPDIR: d('tmp'),
    APPDATA: d('home', 'AppData', 'Roaming'), LOCALAPPDATA: d('home', 'AppData', 'Local'),
    BRIDGE_MODULES_SKIP: 'all', BRIDGE_PUBLIC_CATALOG: '0', BRIDGE_CLIENT_UPDATE_FEED: '', BRIDGE_CLAUDE_IN_CHROME: '0',
    BRIDGE_NO_ROUTINES: '1', BRIDGE_HEAP_SNAPSHOT: '0', BRIDGE_STAGE_TTL_MS: String(5 * 60_000),
  });
  fs.writeFileSync(path.join(env.BRIDGE_DATA_ROOT, 'config.json'), JSON.stringify({ token: randomBytes(24).toString('base64url'), outboundProxy: 'off' }));
  let log = '';
  const child = spawn(process.execPath, [path.join(REPO, 'src', 'stage', 'boot.mjs')], { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  child.stdout.on('data', (b) => { log += b; });
  child.stderr.on('data', (b) => { log += b; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 150; i++) {
    if (child.exitCode != null) throw new Error('演出实例没起来：\n' + log);
    try { if ((await fetch(base + '/healthz')).ok) break; } catch { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  const stop = () => {
    try { child.kill(); } catch { /* 已退出 */ }
    if (process.env.STAGE_KEEP) { console.log('[keep]', root); return; }
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Windows 上偶尔还攥着句柄 */ }
  };
  return { base, stop, log: () => log };
}

const post = (base, p, body) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  .then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
const get = (base, p) => fetch(base + p).then((r) => r.json());

test('演出体检：标准剧本逐帧演完，宿主的列表、历史、任务卡、子会话都对得上', { timeout: 120_000 }, async (t) => {
  const st = await bootStage();
  t.after(st.stop);
  const { base } = st;

  const load = await post(base, '/api/stage/load', { scene: SCRIPT, baseDir: REPO });
  assert.equal(load.status, 200, JSON.stringify(load.body));
  assert.equal(load.body.preset.localStorage['bridge-stage'], '1');
  // 写了 timer 的工作流：preset 带上它的工具行 id → 计时快进倍数（前端开页前就要知道）
  const wfScale = JSON.parse(load.body.preset.localStorage['bridge-stage-wf-scale'] || '{}');
  assert.deepEqual(Object.values(wfScale), [3]);
  assert.equal((await post(base, '/api/stage/clock', { mode: 'frame', t: 0 })).status, 200);

  // 自定义服务模型登记成了同 id 的服务，显示名照剧本
  const prov = await get(base, '/api/claude/providers');
  const p = (prov.providers || []).find((x) => x.id === 'p-0a1b2c3d');
  assert.ok(p, '剧本里的自定义服务要登记出来');
  assert.equal(p.models[0].label, 'Demo-Model');

  const state0 = await get(base, '/api/stage/state');
  const projectId = state0.scene.map.p;
  assert.ok(projectId, '剧本项目要映射到宿主的项目 id');

  // 像前端那样挂着总线：有订阅者，协作在跑表（collab.runs）等只在有人听时才推的广播才会出来
  const busAbort = new AbortController();
  t.after(() => busAbort.abort());
  const busEvents = [];
  fetch(base + '/api/stream', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', signal: busAbort.signal })
    .then(async (r) => { for await (const c of r.body) busEvents.push(String(c)); }).catch(() => {});

  // 像前端那样发消息：/api/chat 的 SSE 读到底（这一轮的事件都在里面）
  const chat = fetch(base + '/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: '开始体检', claudeProjectId: projectId }) })
    .then(async (r) => { const events = []; const text = await r.text(); for (const m of text.matchAll(/^data: (.*)$/gm)) { try { events.push(JSON.parse(m[1])); } catch { /* 不是 JSON */ } } return { status: r.status, events, ids: (text.match(/^id: /gm) || []).length }; });

  // 逐帧推进：每 250ms 一步，直到最后一个提示点过去、演员全停在等消息上
  const seen = new Map();
  const states = [];
  let tt = 0, stalled = [];
  for (; tt <= 60_000; tt += 250) {
    const t0 = Date.now();
    const r = await post(base, '/api/stage/clock', { mode: 'frame', t: tt });
    if (process.env.STAGE_DEBUG && (Date.now() - t0 > 300 || r.body.cues.length)) console.log('[clock]', tt, Date.now() - t0, 'ms', JSON.stringify(r.body.cues), r.body.stalled ? JSON.stringify(r.body.stalled) : '');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    if (r.body.stalled) stalled.push({ t: tt, s: r.body.stalled });
    for (const c of r.body.cues) { seen.set(c.name, c); states.push(c.name + ':' + c.state); }
    if (seen.get('done')?.state === 'passed') {
      const s = await get(base, '/api/stage/state');
      if (s.actors.every((a) => !a.running && a.at === 'user')) break;
    }
  }
  assert.deepEqual(stalled, [], '推进时不该有演员卡住');
  const why = await get(base, '/api/stage/state');
  const ctx = JSON.stringify({ warnings: why.scene.warnings, actors: why.actors, map: why.scene.map });
  for (const name of ['say', 'bash', 'wf', 'spawn', 'end1', 'got', 'done']) assert.equal(seen.get(name)?.state, 'passed', `提示点 ${name} 要演到（${JSON.stringify([...seen.values()])}；${ctx}）`);
  // 写了 approve 的块（含开子会话这种宿主自家工具）一定真出卡：先 waiting 再 passed
  for (const name of ['bash', 'spawn']) assert.ok(states.includes(name + ':waiting'), `${name} 要先等卡（${states.join(',')}）`);
  assert.ok(seen.get('bash').at > seen.get('say').at && seen.get('wf').at > seen.get('bash').at, '提示点按剧本顺序');

  const c = await chat;
  assert.equal(c.status, 200);
  assert.ok(c.ids > 0, '演出实例的 SSE 每个事件要带 id 行');
  const types = new Set(c.events.map((e) => e.type));
  for (const ty of ['task_start', 'task_progress', 'task_done', 'perm_answer', 'done']) assert.ok(types.has(ty), `直播流里要有 ${ty}（有：${[...types].join(',')}）`);
  // 工作流的进度照真实 CLI：start（排队 / 开跑）→ progress → done / error；卡住时上次心跳在 90 秒前；重试 attempt 2；宿主从转录算出速率
  const recs = c.events.filter((e) => e.type === 'task_progress' && Array.isArray(e.progress)).flatMap((e) => e.progress.filter((x) => x.type === 'workflow_agent').map((x) => ({ ...x, _at: e.at })));
  const recStates = new Set(recs.map((x) => x.state));
  for (const s of ['start', 'progress', 'done', 'error']) assert.ok(recStates.has(s), `工作流进度里要有 state:${s}（有：${[...recStates].join(',')}）`);
  assert.ok(recs.some((x) => x.label === 'do:c' && x.state === 'start' && !x.agentId), 'a3 先排队（没有 agentId）');
  assert.ok(recs.some((x) => x.state === 'progress' && x._at - x.lastProgressAt > 90_000), '卡住窗口里上次心跳要在 90 秒前');
  assert.ok(recs.some((x) => x.attempt === 2 && x.lastAttemptReason === 'stalled'), '卡住后重试是 attempt 2');
  assert.equal(new Set(recs.map((x) => x.index)).size, 4, '四个 agent 各一个 index');
  assert.ok(c.events.some((e) => e.type === 'task_progress' && e.rate && e.rate.tps > 0), '宿主要从子 agent 转录算出工作流速率');

  const state = await get(base, '/api/stage/state');
  // 剧本里故意让 a3 失败：只该有这一条提醒
  assert.deepEqual(state.scene.warnings, ['s1.l1.b4：工作流里 1 个 agent 以失败结束'], '不该有别的提醒');
  const sid1 = state.scene.map.s1, sid2 = state.scene.map.s2;
  assert.ok(wfScale[state.scene.map['s1.l1.b4']], '快进倍数的键就是工作流那一块的工具行 id');
  if (process.env.STAGE_DEBUG) console.log('[bus]', JSON.stringify(state.bus.filter((e) => /^run\.|collab\.runs|family/.test(e.type)).map((e) => `${e.t} ${e.type} ${e.sid === sid2 ? 's2' : e.sid === sid1 ? 's1' : (e.sid || '').slice(0, 4)}`)));
  // 子会话用的是剧本编译时定好的 id（宿主开会话时向演出台要的），不是随机的：画面上按会话 id 取色的地方每次录都一样
  assert.equal(sid2, load.body.sessions.find((s) => s.id === 's2').sid, '子会话的 id 要是剧本定好的那个');
  assert.ok(sid1 && sid2 && sid1 !== sid2);

  // 侧栏：既往会话、主会话、子会话都在（子会话的 id 是宿主开它时定的）
  const list = await get(base, '/api/sessions');
  const ids = new Set((list.sessions || list).map((s) => s.id || s.sessionId));
  for (const sid of [state.scene.map.old, sid1, sid2]) assert.ok(ids.has(sid), `侧栏里要有 ${sid}`);

  // 刷新后的历史（读 transcript 重建）：主会话三轮，工具行、工作流卡、子 agent 卡、开子会话都在且是完成态
  const h1 = await get(base, '/api/session?id=' + sid1);
  const msgs = h1.messages || h1;
  const users = msgs.filter((m) => m.role === 'user');
  assert.equal(users[0].text, '开始体检');
  assert.ok(users[0].uuid, '用户气泡要有回滚锚点');
  const flat = JSON.stringify(msgs);
  for (const s of ['先跑一条命令。', '"name":"Bash"', '"taskType":"local_workflow"', '"taskType":"local_agent"', 'start_session', '收到子会话的结果。', '全部完成。']) assert.ok(flat.includes(s), `主会话历史里要有 ${s}`);
  assert.ok(!/"status":"(unknown|running)"/.test(flat), '历史里的任务都要是结束态');

  const h2 = await get(base, '/api/session?id=' + sid2);
  assert.ok(JSON.stringify(h2).includes('send_message'), '子会话历史里要有回报');
});
