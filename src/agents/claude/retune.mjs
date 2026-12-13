// 同一个 CLI 进程里换模型 / 推理档 / Ultracode（不冷起）：接力（controls.mjs handoff）与「不发消息改会话设置」
//（runtime/session-config.mjs，父会话的 configure_session）共用。
//
// 模型走 setModel；档位与 Ultracode 是 spawn 参数，用 applyFlagSettings 补（setModel 会把档位重置成新模型的默认，
// 所以换了模型要连档位一起再下一遍）。effortLevel null = 回到模型默认档；ultracode 键总带上——只改档位不带它，CLI 会顺手把 Ultracode 关掉。
// 自定义 API 模型：换到 / 换出它要换 env（地址 / 鉴权），同一进程里做不到；它的档位由代理按档位表写、CLI 那一档只是记号（plan.mjs levelForTier）——
// 这两种都不在这里改，回 false 让调用方说「下一轮生效」。
import { isCustomModelId } from '../../runtime/claude-providers.mjs';

// 启动参数里的档位与 Ultracode，归一成可比较的样子（claudeEffortOptions 的产物 → { effort, ultra }）。
export function effortKey(opts) {
  return { effort: (opts && opts.effort) || null, ultra: !!(opts && opts.settings && opts.settings.ultracode) };
}

/** 换不换得了：要换到 / 换出自定义模型就不行（返回 false），其余 true。 */
export function canRetune(run, model) {
  return !(model && model !== run.runModel && (isCustomModelId(model) || isCustomModelId(run.runModel)));
}

/**
 * 在这个进程里换。model = 要的模型（不换给空）；effortOpts = claudeEffortOptions(effort, ultracode) 的产物（不动档位给 null）。
 * 返回 { ok, model: 换没换模型, effort: 换没换档位 }。控制请求失败只记日志（调用方的这一轮照跑），ok=false。
 */
export async function retuneRun(run, model, effortOpts, tag = 'retune') {
  let ok = true;
  const switched = !!model && model !== run.runModel;
  if (switched) {
    try { await run.q.setModel(run.plan.modelFor(model)); run.runModel = model; }
    catch (e) { ok = false; console.log(`[claude] ${tag} setModel failed:`, e && e.message); }
  }
  let effortDone = false;
  if (effortOpts && !isCustomModelId(run.runModel)) {
    const want = effortKey(effortOpts);
    const had = run.runEffort || {};
    if (switched || want.effort !== had.effort || want.ultra !== had.ultra) {
      try {
        await run.q.applyFlagSettings({ effortLevel: want.effort, ultracode: want.ultra, ...(want.ultra ? { enableWorkflows: true } : {}) });
        run.runEffort = want;
        effortDone = true;
      } catch (e) { ok = false; console.log(`[claude] ${tag} applyFlagSettings(effort) failed:`, e && e.message); }
    }
  }
  return { ok, model: switched && run.runModel === model, effort: effortDone };
}
