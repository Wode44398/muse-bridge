// 同一个 CLI 进程里换模型 / 推理档 / Ultracode / 自动压缩点（不冷起）：接力（controls.mjs handoff）、停放接管（parking.mjs warmTake）、
// 「不发消息改会话设置」（runtime/session-config.mjs，父会话的 configure_session）共用；压缩点另有一条：设置一改就推给所有活着的 CLI。
//
// 模型走 setModel；档位与 Ultracode 是 spawn 参数，用 applyFlagSettings 补（setModel 会把档位重置成新模型的默认，
// 所以换了模型要连档位一起再下一遍）。effortLevel null = 回到模型默认档；ultracode 键总带上——只改档位不带它，CLI 会顺手把 Ultracode 关掉。
// 自定义 API 模型：换到 / 换出它要换 env（地址 / 鉴权），同一进程里做不到；它的档位由代理按档位表写、CLI 那一档只是记号（plan.mjs levelForTier）——
// 这两种都不在这里改，回 false 让调用方说「下一轮生效」。
import { isCustomModelId } from '../../runtime/claude-providers.mjs';
import { compactPlan, customCompactPlan } from '../../runtime/ctx-usage.mjs';
import { onClaudeSettings, claudeSetting } from '../../runtime/claude-settings.mjs';

// 启动参数里的档位与 Ultracode，归一成可比较的样子（claudeEffortOptions 的产物 → { effort, ultra }）。
export function effortKey(opts) {
  return { effort: (opts && opts.effort) || null, ultra: !!(opts && opts.settings && opts.settings.ultracode) };
}

/** 换不换得了：要换到 / 换出自定义模型就不行（返回 false），其余 true。 */
export function canRetune(run, model) {
  return !(model && model !== run.runModel && (isCustomModelId(model) || isCustomModelId(run.runModel)));
}

// 控制请求的回音最多等这么久：CLI 不回时，等着它的那条消息不能一直发不出去
const CONTROL_MS = 10_000;
function ask(p) {
  let t;
  const late = new Promise((_, rej) => { t = setTimeout(() => rej(new Error('no reply from CLI')), CONTROL_MS); if (t.unref) t.unref(); });
  return Promise.race([p, late]).finally(() => clearTimeout(t));
}

// 发一条「把进程里的某项换成别的」。slot 上留着记号 = 不知道进程里眼下是哪个值，下次照样重发：在途、超时没回都算。
// CLI 明说没换成的，退回发之前的样子；超时之后才回的成功也算数（done(true)）。已经又发过新的，迟到的回音就不理——以后一条为准。
async function change(run, slot, send, done) {
  const before = run[slot] || null, mine = run[slot] = {};
  let late = false;
  const landed = send().then(
    () => { if (run[slot] === mine) { run[slot] = null; done(late); } },
    (e) => { if (run[slot] === mine) run[slot] = before; throw e; },
  );
  landed.catch(() => {});
  try { await ask(landed); } catch (e) { late = true; throw e; }
}
// 进程里的压缩窗口与眼下的模型可能对不上了：记成「不明」，retuneCompact 必重发，在途的用量也不会当成这个模型的默认窗口
const forgetWindow = (run) => { if (run.compact && !run.plan.snap) run.compact = { window: 0, auto: false }; };

/**
 * 在这个进程里换。model = 要的模型（不换给空）；effortOpts = claudeEffortOptions(effort, ultracode) 的产物（不动档位给 null）。
 * 返回 { ok, model: 换没换模型, effort: 换没换档位 }。控制请求失败只记日志（调用方的这一轮照跑），ok=false。
 */
export async function retuneRun(run, model, effortOpts, tag = 'retune') {
  let ok = true;
  const switched = !!model && (model !== run.runModel || !!run.modelOpen);
  if (switched) {
    forgetWindow(run);
    try {
      await change(run, 'modelOpen', () => run.q.setModel(run.plan.modelFor(model)), (late) => {
        run.runModel = model;
        run.effortOpen = {};   // setModel 把档位重置了
        forgetWindow(run);     // 在途时改过压缩点的，那一遍是按旧模型对的
        if (late) retuneCompact(run, tag);   // 调用方的那一遍也已经按旧模型对过了
      });
    } catch (e) { ok = false; console.log(`[claude] ${tag} setModel failed:`, e && e.message); }
  }
  let effortDone = false;
  if (effortOpts && !isCustomModelId(run.runModel)) {
    const want = effortKey(effortOpts);
    const had = run.runEffort || {};
    if (switched || run.effortOpen || want.effort !== had.effort || want.ultra !== had.ultra) {
      try {
        await change(run, 'effortOpen', () => run.q.applyFlagSettings({ effortLevel: want.effort, ultracode: want.ultra, ...(want.ultra ? { enableWorkflows: true } : {}) }),
          () => { run.runEffort = want; });
        effortDone = true;
      } catch (e) { ok = false; console.log(`[claude] ${tag} applyFlagSettings(effort) failed:`, e && e.message); }
    }
  }
  return { ok, model: switched && !run.modelOpen && run.runModel === model, effort: effortDone };
}

// —— 自动压缩点 ——
// 启动参数里的 autoCompactWindow 只在进程起来时读，applyFlagSettings 再下同名键不报错也不生效（12-27 对 CLI 2.1.354 实测）；
// 同义的环境变量每次现读，经 applyFlagSettings({ env }) 当场换，轮跑到一半也算数，来回改都行，请求内容不变（不伤提示缓存）。
const WINDOW_ENV = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW';

// 设置里的压缩点配上这个进程眼下的模型，该注多大的窗口。设置每次现读：起轮时读下的值，等到真要发时可能已经改过了
function compactFor(run) {
  const { custom, modelFor, ctx } = run.plan;
  const v = claudeSetting(ctx, 'compactFrac');
  const frac = typeof v === 'number' ? v : undefined;
  return custom ? customCompactPlan(frac, custom.model.contextWindow) : compactPlan(frac, modelFor(run.runModel));
}

/** 把这个进程的自动压缩点对到设置上；窗口没变就不发控制请求。同一进程的排队一个个来。返回对没对上。 */
export function retuneCompact(run, tag = 'retune') {
  if (run.plan.snap || !run.compact) return Promise.resolve(true);
  return (run.compactQ = (run.compactQ || Promise.resolve()).then(() => applyCompact(run, tag)));
}
async function applyCompact(run, tag) {
  const had = run.compact, want = compactFor(run);
  if (want.window === had.window) { if (want.auto !== had.auto) run.compact = want; return true; }
  // 在途、没回、失败时都不知道进程里是哪个窗口：记成「不明」，下次照样重发；读用量的也靠换了对象认出窗口动过（context-usage.mjs）
  const unknown = run.compact = { window: 0, auto: false };
  try {
    // flag 层的 env 整个替换：插件设置带的那份要并上
    const p = run.q.applyFlagSettings({ env: { ...(run.plan.sdkSettings?.env || {}), [WINDOW_ENV]: String(want.window) } });
    p.then(() => { if (run.compact === unknown) run.compact = want; }, () => {});   // 超时之后才回的也算数
    await ask(p);
    console.log(`[claude] ${tag} auto-compact window ${had.window || '?'} -> ${want.window}`);
    return true;
  } catch (e) {
    console.log(`[claude] ${tag} applyFlagSettings(compact window) failed:`, e && e.message);
    return false;
  }
}

/** 这个进程眼下的模型 / 档位与这条请求要的、压缩点与设置里的不一样（停放之前当场换过）。 */
export function drifted(run, { model, effortOpts }) {
  if (model && (model !== run.runModel || run.modelOpen)) return true;
  if (effortOpts && !isCustomModelId(run.runModel)) {
    const want = effortKey(effortOpts), had = run.runEffort || {};
    if (run.effortOpen || want.effort !== had.effort || want.ultra !== had.ultra) return true;
  }
  return !run.plan.snap && !!run.compact && compactFor(run).window !== run.compact.window;
}

// 设置里的压缩点一改，这个身份所有活着的 CLI 当场换：正在跑的长轮、挂着等后台任务的轮都不会等到下一次冷起
//（12-27 实例：改回默认后，挂着后台任务的会话仍在旧窗口上反复压缩）。进程起来时登记，收场时注销（lifecycle.mjs sealRun）。
const live = new Map();   // key -> Set(run)
export function trackCompactRun(run) {
  if (run.plan.snap) return;
  const { key } = run.plan.ctx;
  if (!live.has(key)) live.set(key, new Set());
  live.get(key).add(run);
  retuneCompact(run, 'start');   // 从起轮读设置到登记之间（排队、等沙箱）改过的，在这里补上
}
export function dropCompactRun(run) {
  const { key } = run.plan.ctx;
  const set = live.get(key);
  if (set && set.delete(run) && !set.size) live.delete(key);
}
onClaudeSettings((ctx, keys) => {
  if (!Array.isArray(keys) || !keys.includes('compactFrac')) return;
  for (const run of live.get(ctx.key) || []) retuneCompact(run, 'setting');
});
