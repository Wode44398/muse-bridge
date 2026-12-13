// 设置里各分页的「运行组件」：Claude Code / Codex / Antigravity / dimensio 各自在用哪个版本、官方最新是哪版、能不能在这里更新。
// 核心只实现 Claude（它在核心里，见 ./claude.mjs）；其余三家由各自扩展经 modules/registry.mjs 的 harness 钩子给出同一形状的实现：
//
//   { name, status() → 原始状态, check() → 去官方查最新版, update() → 开始更新 | { error, status }, cancel?() }
//
// 原始状态（都可缺）：
//   current      正在用的版本（x.y.z）                    parts / latestParts  附带的组件版本 [{ label, version }]（如 Agent SDK）
//   latest       官方最新版（查过才有）                    newer   有没有更新的（实现自己判时给；没给就按 current / latest 比）
//   behind       落后几版（数得出来才给）                  checkedAt / checkError  上次查的时间与失败原因
//   source       程序从哪来：bridge（bridge 装的）| desktop（随桌面版）| custom（手动指定路径）| system（本机自装）| server（随 bridge）
//   path         程序在这台服务器上的位置（只给管理员看）
//   update       { can, how?, restart? }：能不能在这里更新；不能时 how 说为什么；restart = 要停服一会儿
//   job          进行中或刚结束的更新：{ phase: installing | waiting | done | failed | cancelled, version, at, step?, live?, message?, missing? }
//   autoUpdate   { every }：会自己跟新版（Codex）
import { moduleHarness } from '../../modules/registry.mjs';
import { claudeHarness } from './claude.mjs';
import { cmpVersion, isVersion } from './common.mjs';

export const HARNESS_AGENTS = Object.freeze(['claude', 'codex', 'agy', 'dimensio']);

const providerOf = (agent) => (agent === 'claude' ? claudeHarness : moduleHarness(agent));

/** 这个 agent 有没有运行组件可看（扩展没装 → false）。 */
export function harnessAvailable(agent) { return HARNESS_AGENTS.includes(agent) && !!providerOf(agent); }

function shape(agent, p, raw) {
  const r = raw || {};
  const current = isVersion(r.current) ? r.current : (r.current ? String(r.current) : null);
  const latest = isVersion(r.latest) ? r.latest : null;
  const newer = typeof r.newer === 'boolean' ? r.newer : !!(latest && current && cmpVersion(latest, current) > 0);
  const parts = (list) => (Array.isArray(list) ? list.filter((x) => x && x.version).map((x) => ({ label: String(x.label || ''), version: String(x.version) })) : []);
  return {
    agent,
    name: p.name || agent,
    current,
    parts: parts(r.parts),
    latest,
    latestParts: parts(r.latestParts),
    newer,
    behind: Number.isFinite(r.behind) ? r.behind : null,
    checkedAt: Number(r.checkedAt) || null,
    checkError: r.checkError ? String(r.checkError) : null,
    source: r.source || null,
    path: r.path ? String(r.path) : null,
    update: { can: !!r.update?.can, how: r.update?.how ? String(r.update.how) : '', restart: !!r.update?.restart, cancel: typeof p.cancel === 'function' },
    job: r.job || null,
    autoUpdate: r.autoUpdate || null,
  };
}

async function statusOf(agent, p) {
  try { return shape(agent, p, await p.status()); }
  catch (e) { return shape(agent, p, { checkError: String(e?.message || e) }); }
}

export async function harnessStatus(agent) {
  const p = providerOf(agent);
  if (!p) return null;
  return statusOf(agent, p);
}

export async function harnessCheck(agent) {
  const p = providerOf(agent);
  if (!p) return null;
  try { await p.check(); } catch (e) { console.warn(`[harness] ${agent} 查新版失败：`, e?.message || e); }
  return statusOf(agent, p);
}

/** 开始更新。回 { ok, status } 或 { error, status:HTTP 码 }。 */
export async function harnessUpdate(agent) {
  const p = providerOf(agent);
  if (!p) return { error: '没有这个运行组件', status: 404 };
  let r;
  try { r = await p.update(); } catch (e) { r = { error: String(e?.message || e), status: 500 }; }
  if (r?.error) return r;
  return { ok: true, status: await statusOf(agent, p) };
}

export async function harnessCancel(agent) {
  const p = providerOf(agent);
  if (!p || typeof p.cancel !== 'function') return { error: '不能撤回', status: 400 };
  let r;
  try { r = await p.cancel(); } catch (e) { r = { error: String(e?.message || e), status: 500 }; }
  if (r?.error) return r;
  return { ok: true, status: await statusOf(agent, p) };
}
