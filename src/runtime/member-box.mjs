// 成员沙箱（只在 Linux、开了多用户且服主开着时起作用）：每个成员的进程各进一个只看得到他自己目录、进程与网络的沙箱；
// 服务端替他读写目录时经目录护栏，替他起的程序经 memberSpawn / memberExecFile 进沙箱。
// 方案与取舍见 bridge build 工作区 design/成员自带账号方案-2026-12-23.md；实现在 member-box/，这里只导出。
export { boxAgents, boxWanted, boxSetting, withBoxAgent, withBoxEnabled } from './member-box/settings.mjs';
export { boxApplies, boxReady, boxState, onBoxState, assertBoxReady, _forceBoxForTest } from './member-box/state.mjs';
export { checkBox, watchBox } from './member-box/probe.mjs';
export { memberIdOf, memberOfPath, memberRoot } from './member-box/member-path.mjs';
export { boxed, readyBox, boxCommand, memberSpawn, memberExecFile, trackMemberProcess, killMemberProcesses } from './member-box/spawn.mjs';
export { inboundPort, releaseInbound, netOf, stopNet, liveNets } from './member-box/net.mjs';
export { registerDoor, ensureDoor, doorUrl } from './member-box/door.mjs';
export { toolSpawn, withToolOutput, plainOutput, imageSource } from './member-box/tool.mjs';
export { boxedClaudeOptions, setClaudeSpawnHook } from './member-box/claude.mjs';
export { runGit } from './member-box/git.mjs';
export { boxHome, boxTmp } from './member-box/mounts.mjs';
export { boxEnv } from './member-box/env.mjs';
export { runDir, memberRunDir, dropMemberRunDir } from './member-box/run-dir.mjs';
export { installFence, fenceInstalled } from './member-box/fence.mjs';
