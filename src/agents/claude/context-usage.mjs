// 经控制通道取上下文占用明细，记到这个会话名下。
import { normalizeContextUsage, applyContextUsage, getContextUsage } from '../../runtime/ctx-usage.mjs';
import { claudeCacheTtl } from '../../runtime/claude-cache.mjs';
import { busPublish } from '../../runtime/bus.mjs';
import { draftBase, draftKey, noteDraftBase } from '../../runtime/draft-context.mjs';
import { sleep } from './warm.mjs';

/**
 * 取一次精确档（detail:'full' 逐类真打 count_tokens）。返回 { raw, autoWindow }；窗口一直在变就回 null。
 * 归一时要知道这份是在哪个压缩窗口下算的（autoWindow = 没设压缩点时注的整窗）：在途时压缩点或模型换过（retune.mjs）的，
 * 说不清是换之前还是之后的，丢掉重取——当成换之后的，小窗口会被记成模型的原生窗口，此后「默认」都按它走。
 * 换模型还没有回音时（modelOpen）窗口配的是哪个模型也说不清，不当默认。
 */
export async function readContextUsage(run) {
  for (let i = 0; i < 3; i++) {
    if (run.compactQ) await run.compactQ;
    const asked = run.compact;
    const raw = await run.q.getContextUsage({ detail: 'full' });
    if (run.compact === asked) return { raw, autoWindow: !!(asked && asked.auto) && !run.modelOpen };
  }
  return null;
}

/** 取回来的那份归一、存档、推给界面。模型与身份按发请求时的算：晚到的结果落地时这个进程可能已经在答别的模型的下一条了。 */
export function usageSink(run, sid) {
  const { model, ctx, cpOwner, effModel } = run.plan;
  const running = run.runModel || model;
  const draft = draftKeyOf(run);
  return (got) => {
    const usage = got && normalizeContextUsage(got.raw, effModel || model || '', { autoWindow: got.autoWindow });
    if (!usage) return;
    // 提示缓存多久变冷（分钟；null = 没有会过期的缓存）：用量环的「缓存冷了」小点与空闲压缩都按它算（runtime/claude-cache.mjs）
    try { usage.cacheTtlMin = claudeCacheTtl(running, cpOwner).minutes; } catch {}
    // 会话的第一份才拿去当「新对话的占用」：聊开以后延迟载入的工具会陆续占进窗口，数偏大
    if (!getContextUsage(ctx.key, sid)) noteDraftBase(draft, baseOf(usage));
    applyContextUsage(ctx.key, sid, usage);
    run.send({ type: 'ctx_usage', sessionId: sid, usage });
  };
}

/**
 * 会话还没有存过明细：第一次收到用量就先取一份，不等收尾。明细以前只在正常收尾时取，被停下、出错、
 * 进程被关掉的那一轮走不到那里——头一轮就停下的会话因此一直没有明细，用量弹层里也没有压缩点滑块。
 * 工具在跑、正文在流时都能取，不挡这一轮（真 CLI 实测）。一个会话只试一次，取不到就等收尾那次。
 */
export function seedContextUsage(run, sid) {
  const { ctx, snap } = run.plan;
  if (!sid || snap || (run.usageSeed && run.usageSeed.sid === sid) || getContextUsage(ctx.key, sid)) return;
  run.usageSeed = {
    sid,
    p: readContextUsage(run).then(usageSink(run, sid)).catch((e) => { console.log('[claude] early context usage failed:', e && e.message); }),
  };
}

/** 要收掉进程了：先取的那份还在路上就等一下，最多 2 秒；下一条消息在等（finHurry，正常定局与硬停都有）就不等。 */
export async function seedLanded(run) {
  if (!run.usageSeed) return;
  await Promise.race([run.usageSeed.p, sleep(2000), ...(run.finHurry ? [run.finHurry] : [])]);
}

// —— 新对话的预计占用（draft-context.mjs 读）——

const WORKTREE = /[\\/]\.claude[\\/]worktrees[\\/]/;   // 每条 worktree 会话一个新目录，记了也没有下一条用得上
/**
 * 记在哪个键下。跑起来和用户自己开的新对话不一样的（项目对话、子会话、代发的、插件的运行模式与沙箱）不记，回空串。
 * 续聊的也不记：没存过明细的旧会话早已载入一批延迟工具，数偏大。
 */
export function draftKeyOf(run) {
  const { ctx, sessionId, snap, projectShape, ownLink, family, pageChat, clean, presetRef, custom, effModel, modelFor } = run.plan;
  if (sessionId || snap || projectShape || ownLink || family || pageChat || (clean && !presetRef) || WORKTREE.test(ctx.cwd)) return '';
  return draftKey('claude', ctx.key, { cwd: ctx.cwd, model: custom || !run.runModel ? effModel : modelFor(run.runModel), preset: presetRef });
}

/** 一份用量去掉对话内容，剩下的就是一句话没发之前的占用。 */
export function baseOf(usage) {
  const parts = usage.categories.filter((c) => (c.kind === 'used' || c.kind === 'deferred') && !/^messages$/i.test(c.name)).map(({ name, tokens, kind }) => ({ name, tokens, kind }));
  return { model: usage.model, total: parts.reduce((n, c) => n + (c.kind === 'used' ? c.tokens : 0), 0), parts, on: usage.autocompact.enabled };
}

const SPARE_FRESH_MS = 6 * 3600_000;
/** 预热好的进程就是一条还没说话的新对话：顺手量一次。同样条件几小时内量过就不再量。 */
export async function measureSpare(run) {
  const key = draftKeyOf(run);
  const old = key && draftBase(key);
  if (!key || (old && Date.now() - old.at < SPARE_FRESH_MS)) return;
  const got = await readContextUsage(run);
  const usage = got && normalizeContextUsage(got.raw, run.plan.effModel || '', { autoWindow: got.autoWindow });
  if (!usage) return;
  noteDraftBase(key, baseOf(usage));
  busPublish(run.plan.ctx.key, { type: 'claude.draft-context' });
}
