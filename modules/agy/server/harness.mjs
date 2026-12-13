// 设置 › Antigravity › 运行组件（核心 runtime/harness-version/ 的 agy 实现）。
//
// 版本：agy --version（getAgyCliVersion，主进程起着时取它握手时报的）。
// 官方最新版：agy 自己的更新服务（程序里写死的 antigravity-cli-auto-updater…run.app）首页写着「Stable Version: x.y.z」；
// agy 没有「只查不装」的子命令（`agy update` 一跑就装），所以查新版直接读这一页。读不出来就照实说查不到。
// 更新：`agy update`（官方自更新，替换的是本机安装的那份 agy.exe），装好后所有 agy 进程等空闲时重启到新程序。
// AGY_BIN 指定的、或扩展包自带的 agy 不归 agy update 管，这里只看不装。
import { existsSync } from 'node:fs';
import { getAcpClient, pendingAgyRestarts, restartAllAgyWhenIdle } from './acp/index.mjs';
import { BUNDLED_AGY_DIR, locateAgy } from './acp/binary.mjs';
import { getAgyCliVersion, runAgyCli, runAgyUpdate } from './cli-ops.mjs';
import { cmpVersion, tail, versionIn } from '@bridge/core/runtime/harness-version/common.mjs';

const UPDATER = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/';
const RECENT_MS = 24 * 3600_000;

let lastCheck = null;   // { at, latest, error }
let job = null;         // { phase, version, at, message }

function sourceOf() {
  const loc = locateAgy();
  if (String(process.env.AGY_BIN || '').trim()) return { source: 'custom', loc };
  if (loc.file.startsWith(BUNDLED_AGY_DIR)) return { source: 'bridge-bundled', loc };
  return { source: existsSync(loc.file) ? 'system' : 'missing', loc };
}

async function currentVersion() {
  return versionIn(await getAgyCliVersion(getAcpClient()).catch(() => null));
}

function jobNow() {
  if (!job) return null;
  if (job.phase === 'waiting') {
    const live = pendingAgyRestarts();
    if (!live) job = { ...job, phase: 'done', at: Date.now() };
    else return { ...job, live };
  }
  if (job.phase !== 'installing' && Date.now() - job.at > RECENT_MS) return null;
  return job;
}

export const agyHarness = {
  name: 'Antigravity CLI',
  async status() {
    const { source, loc } = sourceOf();
    const current = await currentVersion();
    const how = source === 'custom' ? '用的是 AGY_BIN 指定的程序，在这里不更新'
      : source === 'bridge-bundled' ? 'Antigravity 扩展包自带的程序，随扩展包更新'
      : source === 'missing' ? '这台电脑上没装 Antigravity CLI' : '';
    return {
      current,
      latest: lastCheck?.latest || null,
      checkedAt: lastCheck?.at || null,
      checkError: lastCheck?.error || null,
      source: source === 'bridge-bundled' ? 'bridge' : source,
      path: source === 'missing' ? null : loc.file,
      update: how ? { can: false, how } : { can: true },
      job: jobNow(),
    };
  },
  async check() {
    try {
      const r = await fetch(UPDATER, { headers: { 'user-agent': 'claude-bridge' }, signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const m = /Stable\s+Version:\s*v?(\d+\.\d+\.\d+)/i.exec(await r.text());
      if (!m) throw new Error('更新服务的页面里读不出版本号');
      lastCheck = { at: Date.now(), latest: m[1], error: null };
    } catch (e) {
      lastCheck = { ...(lastCheck || {}), at: Date.now(), error: `查不到 Antigravity CLI 的最新版本（${e?.message || e}）` };
    }
  },
  async update() {
    const { source } = sourceOf();
    if (source !== 'system') return { error: '这份 Antigravity CLI 不能在这里更新', status: 400 };
    if (job?.phase === 'installing' || jobNow()?.phase === 'waiting') return { ok: true };
    const from = await currentVersion();
    job = { phase: 'installing', version: lastCheck?.latest || '', from, at: Date.now() };
    void (async () => {
      try {
        const res = await runAgyUpdate();
        if (!res.ok) { job = { ...job, phase: 'failed', at: Date.now(), message: tail(res.output) }; return; }
        // 装上的版本以程序自己报的为准（agy update 的输出格式没有约定）
        let now = null;
        try { now = versionIn((await runAgyCli(['--version'], { timeoutMs: 8_000 })).stdout); } catch {}
        if (now && from && cmpVersion(now, from) <= 0) { job = { ...job, phase: 'done', version: now, at: Date.now(), message: 'latest' }; return; }
        job = { ...job, phase: 'waiting', version: now || job.version, at: Date.now() };
        const waiting = restartAllAgyWhenIdle();
        if (!waiting) job = { ...job, phase: 'done', at: Date.now() };
      } catch (e) {
        job = { ...job, phase: 'failed', at: Date.now(), message: String(e?.message || e) };
      }
    })();
    return { ok: true };
  },
};
