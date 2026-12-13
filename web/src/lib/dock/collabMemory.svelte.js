// 工作区的「共用记忆」门禁：这个目录在不在协作空间里（Antigravity、Codex 分页的记忆卡只在协作空间里出现）。
//
// 只信全局协作 store（lib/collab/hub.svelte.js）：总览没到就等（不摆、不问）；总览按路径前缀判在某个空间里就摆。
// 按前缀判不在时只有一种情况要问服务端 GET /api/collab/memory?ws=：这个目录是 git worktree（工作区 meta 的 worktree，
// 主仓库在空间里、worktree 在别处，只有服务端认得出），而且这个身份至少有一个协作空间。服务端回 on:true，
// 或 on:false 但原因是「在空间里、目录此刻用不了」（pending / conflict / boundary）都算在，卡里说明是什么情况。
// 判法是纯函数 sharedGate / staleProbes（lib/memoryTree.js，有单测）。
// 问过的结论（在与不在）按目录缓存；collab.space（{ path, on }）只丢和这个空间有关的那几条，别的留着。接口不存在就不再问。
import { hub, spaceOfDir, collabOn } from '../collab/hub.svelte.js';
import { getMemory, isGone } from '../collab/api.js';
import { busOn } from '../bus.js';
import { sharedGate, inSharedSpace, staleProbes } from '../memoryTree.js';

const probes = $state({});        // ws → { in, space }（服务端的答复）
const asking = new Set();
let gone = false;
let wired = false;

function wire() {
  if (wired) return;
  wired = true;
  busOn((ev) => {
    if (!ev || ev.type !== 'collab.space') return;
    for (const k of staleProbes($state.snapshot(probes), ev)) delete probes[k];
  });
}

function probe(ws) {
  if (gone || asking.has(ws) || ws in probes) return;
  asking.add(ws);
  wire();
  getMemory(ws).then(
    (m) => { probes[ws] = { in: inSharedSpace(m), space: (m && m.space && m.space.path) || '' }; },
    (e) => { if (isGone(e)) gone = true; probes[ws] = { in: false, space: '' }; },
  ).finally(() => asking.delete(ws));
}

/** 这个身份至少有一个协作空间（总览里的）。 */
export const anyCollabSpace = () => hub.workspaces.some((w) => w && w.collab);

/** ws 在不在协作空间里（响应式；在 $derived / 模板里读）。worktree = 工作区 meta 说它是 git worktree。拿不准时先回 false，问到了再变。 */
export function collabMemoryAt(ws, worktree = false) {
  if (!ws || ws === 'snap') return false;
  const ready = hub.ready, on = ready && collabOn();
  const g = sharedGate({
    ready, on, inSpace: on && !!spaceOfDir(ws), anySpace: on && anyCollabSpace(), worktree: !!worktree,
    probed: ws in probes ? probes[ws].in : (gone ? false : undefined),
  });
  if (g.ask) queueMicrotask(() => probe(ws));          // 不在派生里写状态：下一拍再问
  return g.show;
}
