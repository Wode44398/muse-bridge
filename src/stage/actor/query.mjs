// 演员版 query()：顶替 Claude Agent SDK 的 query（经 agents/claude.mjs 的 _setQueryForTest 接缝）。
// 进程外壳（stdin 消息流、abort / close、控制通道、钩子与 canUseTool 回调）用特征测试的假 SDK（testing/fake-claude-sdk.mjs）：
// 它跟着读循环的改动一起维护，演出台不另写一份。每次 query() 现排一个「演员剧本」给它：读到用户消息 → 认出是剧本里哪一轮 → 演。

import { makeFakeSdk } from '../../agents/testing/fake-claude-sdk.mjs';
import { registerActor } from '../clock.mjs';
import { sdkFrames } from './sdk.mjs';
import { playTurn } from './play.mjs';
import { uuidFor } from '../ids.mjs';
import { makeWriter } from '../writer.mjs';

const userText = (m) => {
  const c = m && m.message ? m.message.content : '';
  if (typeof c === 'string') return c;
  return Array.isArray(c) ? c.filter((b) => b && b.type === 'text').map((b) => b.text).join('\n') : '';
};

export function makeStageQuery(director) {
  const sdk = makeFakeSdk({ recorder: () => () => {}, snapshotOptions: () => null });
  const scene = director.scene;
  let adhoc = 0;

  return function stageQuery({ prompt, options }) {
    // 续聊按 resume 认会话；没有 resume、宿主又预先定了会话 id 的，是演员刚经 start_session 开出来的子会话
    let bound = options && options.resume ? director.sessionBySid(options.resume) : null;
    if (!bound && options && options.sessionId) bound = director.takeSpawn(options.sessionId);
    const control = {
      // 上下文用量：剧本里给了就按它，没给就一个平常的占用
      getContextUsage: () => {
        const u = bound && bound.usage;
        const max = (u && u.max) || 200_000;
        const total = u ? (u.tokens != null ? u.tokens : Math.round((u.ctx || 0) * max)) : 32_000;
        return {
          model: options.model || scene.model, maxTokens: max, totalTokens: total, isAutoCompactEnabled: true, autoCompactThreshold: Math.round(max * 0.92),
          categories: [
            { name: 'System prompt', tokens: Math.min(total, 9000), color: 'promptBorder' },
            { name: 'Messages', tokens: Math.max(0, total - 9000), color: 'purple' },
            { name: 'Free space', tokens: Math.max(0, max - total), color: 'promptBorder' },
          ],
          mcpTools: [], memoryFiles: [], agents: [],
        };
      },
      supportedCommands: () => [{ name: 'compact', description: 'Compact the conversation', argumentHint: '' }],
      initializationResult: () => ({ available_output_styles: ['default'] }),
      getSettings: () => ({ applied: {} }),
    };

    sdk.script(async function* actor(io) {
      const act = registerActor('cli:' + (bound ? bound.id : 'new'));
      const inbox = makeInbox(io, act, () => bound && director.delivered(bound.id));
      try {
        for (;;) {
          const m = await inbox.next();
          if (!m) return;
          const text = userText(m);
          const hit = director.match(text, bound);
          if (!hit) { yield* unscripted(io, act, text, m); continue; }
          bound = hit.session;
          const s = hit.session;
          const w = director.writerFor(s, options.cwd);
          const first = !w.leaf;
          // send: auto 的轮是宿主替别的会话开的：落盘写宿主实际送来的那段（会话消息信封等），历史里才和直播一样
          w.user(hit.turn.send === 'auto' ? text : hit.turn.user, { uuid: m.uuid, permissionMode: options.permissionMode || 'default' });
          if (first && s.title) w.aiTitle(s.title);
          const model = hit.turn.model || s.model || options.model || scene.model;
          const f = sdkFrames(s.sid);
          yield f.init({ model, cwd: options.cwd || director.cwdOf(s), permissionMode: options.permissionMode });
          yield* traced(act, playTurn({ io, act, f, w, director, scene, session: s, turn: hit.turn, model, inbox }), hit.turn.id);
        }
      } finally {
        inbox.close();
        act.done();
      }
    }, control);

    // 剧本外的消息：给一句固定回答（照样落盘，界面上是一轮完整的对话），不让宿主卡住
    async function* unscripted(io, act, text, m) {
      const sid = bound ? bound.sid : uuidFor(scene.seed, 'adhoc:' + (++adhoc));
      const s = bound || { id: 'adhoc' + adhoc, sid, project: null, title: null, live: [], past: [], usage: null };
      const w = bound ? director.writerFor(bound, options.cwd) : makeWriter({ seed: scene.seed, key: director.key, sid, cwd: options.cwd || director.cwdOf(s) });
      w.user(text, { uuid: m.uuid });
      director.warn(`收到剧本外的消息：「${text.slice(0, 40)}」`);
      const f = sdkFrames(sid);
      const model = options.model || scene.model;
      yield f.init({ model, cwd: options.cwd || director.cwdOf(s), permissionMode: options.permissionMode });
      const turn = { id: 'adhoc', blocks: [{ id: 'adhoc.b1', kind: 'text', text: '（演出台：这条消息不在剧本里。）', cps: 60, dur: null, gap: 0 }] };
      yield* traced(act, playTurn({ io, act, f, w, director, scene, session: s, turn, model }), 'adhoc');
    }

    return sdk.query({ prompt, options });
  };
}

// stdin 收件箱：后台一直读宿主送来的用户消息。真 CLI 在一轮进行中收到的消息（宿主转来的插话、别的会话的消息）
// 会在这一轮里读到；演员在一轮收尾前看一眼收件箱，有就并进这一轮（play.mjs），没有才在轮与轮之间等。
// onArrive：消息一到就通知导演台「宿主替这个会话起的那一轮已经送达」，时钟不必再替它干等。
function makeInbox(io, act, onArrive) {
  const queue = [];
  let waiter = null, closed = false, reading = false;
  const pump = () => {
    if (reading || closed) return;
    reading = true;
    io.user().then((m) => {
      reading = false;
      if (m == null) { closed = true; } else { queue.push(m); try { onArrive(); } catch { /* 导演台没在等 */ } }
      const w = waiter; waiter = null; if (w) w();
      if (!closed) pump();
    }, () => { reading = false; closed = true; const w = waiter; waiter = null; if (w) w(); });
  };
  pump();
  return {
    size: () => queue.length,
    take: () => queue.shift() || null,
    /** 等下一条（期间算闲）；输入流关了回 null。 */
    async next() {
      if (!queue.length && !closed) await act.block(new Promise((r) => { waiter = r; }), 'user');
      return queue.shift() || null;
    },
    close() { closed = true; },
  };
}

// 记下演员最后吐出的是哪一轮的什么消息：逐帧卡住（stalled）时，/api/stage/state 据此能看出宿主停在处理哪一条上
async function* traced(act, gen, turnId) {
  for await (const m of gen) {
    act.state.last = turnId + ' ' + m.type + (m.subtype ? ':' + m.subtype : m.event ? ':' + m.event.type : '');
    yield m;
  }
}
