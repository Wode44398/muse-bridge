// 演出接口 /api/stage/* 的入口：只在演出实例（BRIDGE_STAGE=1 且过了隔离校验）里挂。正式服与普通测试实例一条都不挂，
// 演出台的其余代码（演员、时钟、写手……）也只在这时才动态载入——它们出了任何载入错误都碰不到普通实例的启动。
//
// 以 BRIDGE_STAGE=1 直接起 server.mjs（绕过 stage/boot.mjs）而隔离不过时，这里拒绝继续启动：此时数据模块已经
// 载入过，但还没开始监听、没跑任何一轮，及早退出比带着错的数据根演下去安全。

import { PROGRAM_ROOT } from '../runtime/paths.mjs';
import { checkStageIsolation, formatIsolationProblems } from './isolation.mjs';

export async function registerStageRoutes(router, deps) {
  if (process.env.BRIDGE_STAGE !== '1') return;
  const r = checkStageIsolation(process.env, { programRoot: PROGRAM_ROOT });
  if (!r.ok) {
    console.error(formatIsolationProblems(r));
    process.exit(1);
  }
  const { mountStageApi } = await import('./api.mjs');
  mountStageApi(router, deps, r);
}
