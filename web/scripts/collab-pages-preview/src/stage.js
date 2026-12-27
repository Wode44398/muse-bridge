// 预览页的数据：真的协作 store（hub + 页内 store）冻结之后，经调试口喂回放台的页内夹具（web/scripts/collab-qa/pages.mjs）。
// 夹具的形状都是服务端的原样（总览、完整的组表、调用台账、信封原文），视图由数据层自己派生——预览页看到的块、标识、芯片、
// 往来卡，走的是和正式版同一条路；只有「打开会话」「调用台账」「系统返回」三样换成了替身（没有分页可进、没有接口可问）。
// i18n-ignore-file（开发专用页）
import { initCollab, collabDebugApi } from '../../../src/lib/collab/hub.svelte.js';
import { pagesDebugApi } from '../../../src/lib/collab/pages.svelte.js';
import { pageSource } from '../../../src/components/collab/inpage/wiring.js';
import { rebase } from '../../collab-qa/player.mjs';
import { T0, KEY, collabWs } from '../../collab-qa/make.mjs';
import { pageScene, pageSceneBackground, pageSceneVacant, pageSceneMany, pageScenePrefix, pageSceneWork, pageScenePaused, memberSid, BRIEF } from '../../collab-qa/pages.mjs';
import { SCENES as QA } from '../../collab-qa/fixtures.mjs';

initCollab();
export const dbg = collabDebugApi();
dbg.hub.v = 5;               // 整组操作的入口按服务端版本出
dbg.freeze(true);            // 真的总线事件与重拉都不进来；页内 store 跟着它不听总线、不取接口
export const pdbg = pagesDebugApi();

/** 场景：样稿的四个（运行中 / 待处理 / 全部回报 / 没有工作组），另加三个边角。 */
export const SCENES = {
  run: '运行中', bg: '后台进展', need: '待处理', done: '全部回报', idle: '没有工作组',
  seen: '全部回报 · 已读', vacant: '规划者空缺', many: '成员多于 8 个', prefix: '成员标题同开头',
  work: '组员状态', paused: '已暂停', pausedbusy: '已暂停 · 规划者运行中',
};
const MAKE = {
  run: () => pageScene('run'), bg: pageSceneBackground, need: () => pageScene('need'), done: () => pageScene('done'), idle: () => pageScene('idle'),
  seen: () => pageScene('seen'), vacant: pageSceneVacant, many: pageSceneMany, prefix: pageScenePrefix,
  work: pageSceneWork, paused: () => pageScenePaused(), pausedbusy: () => pageScenePaused('busy'),
};

// 夹具里的时刻以 T0 为「此刻」，整体平移到现在；再多退半分钟——页内的表 20 秒才走一格，换场景时它比刚平移过来的时刻旧一点，
// 「3 分钟前」不退这半分钟就会算成 2 分钟（正式版的时刻来自服务端，没有这个问题）
const shift = () => Date.now() - T0 - 30_000;
let current = null;
let live = null;             // 眼下喂给 hub 的那一份（时刻已经平移过）：act 在它上面改
let rev = 1000;
/** 换到一个场景（时刻整体平移到现在）。回这个场景：{ label, pages, feeds, calls(agent, sessionId) }。 */
export function load(name) {
  const sc = (MAKE[name] || MAKE.run)();
  const d = shift();
  live = rebase(sc.overview, d);
  dbg.load(live);
  pdbg.loadGroups(rebase(sc.groups, d));
  current = { ...sc, calls: (agent, sessionId) => rebase(sc.calls(agent, sessionId), d) };
  return current;
}

/** 逐个动作（自查与手动试动效用）：推一条在跑表，同一拍带上工作组，同新服务端。 */
export const act = {
  /** 某一家的成员回报：它那一行收成单行、一颗珠子沿树干回到头上的环。回它在视图里那一行的键。 */
  report(agent) {
    if (!live) return '';
    const sessionId = memberSid(agent), key = `${agent}:${sessionId}`;
    const groups = live.groups.map((g) => {
      const members = g.members.map((m) => (m.ref === key ? { ...m, live: 'idle', reported: true, call: { state: 'done', endedAt: Date.now(), result: BRIEF[agent].short } } : m));
      const direct = members.filter((m) => m.depth === 2);
      return { ...g, members, counts: { ...g.counts, reported: direct.filter((m) => m.reported).length, working: members.filter((m) => m.live === 'working' || m.live === 'background').length } };
    });
    live = { ...live, runs: live.runs.filter((r) => r.ref !== key), groups };
    dbg.feed({ type: 'collab.runs', rev: ++rev, runs: live.runs, recent: live.recent, groups: live.groups, groupsRev: rev, wsInfo: [] });
    return key;
  },
};
/** 状态一览：数据层状态映射表逐行各一例（回放台的 gallery），全放在一个协作空间里。回那个协作空间的键。 */
export function loadGallery() {
  const o = QA.gallery.steps.find((s) => s.overview).overview;
  const d = shift();
  dbg.load(rebase({ ...o, workspaces: [collabWs(KEY.bb, 'bridge build'), ...o.workspaces.slice(1)] }, d));
  pdbg.loadGroups([]);
  current = { label: '状态一览', pages: {}, feeds: {}, calls: () => [] };
  return KEY.bb;
}

/**
 * 给共用组件的数据来源：正式版的那一份（components/collab/inpage/wiring.js），只换三样——
 *   open      别家的会话「跳过去」：记一笔，交给预览页切到那一家的替身
 *   callsOf   调用台账：夹具里的
 *   backLayer 系统返回：预览页没有
 */
export function sourceFor(onJump) {
  const opened = [];
  const src = Object.create(pageSource, {
    opened: { value: opened },
    open: { value: (o) => { opened.push({ agent: o.agent, sessionId: o.sessionId }); onJump?.(o); return Promise.resolve(true); } },
    useCalls: { value: () => () => {} },
    callsOf: { value: (agent, sessionId) => (current ? current.calls(agent, sessionId) : []) },
    opening: { value: null },
    backLayer: { value: () => () => {} },
  });
  return src;
}
