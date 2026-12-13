// 设置 › Codex › 运行组件（核心 runtime/harness-version/ 的 codex 实现）：正在用哪份 Codex 程序、哪个版本，官方最新稳定版，
// 手动查、手动装。装走的是自动跟新版同一条路（./updater.mjs）：核心下载器下好、校验好，空闲的 app-server 当场换、忙的等这一轮跑完。
import path from 'node:path';
import * as cli from '@bridge/core/runtime/codex-cli.mjs';
import { binaryVersion, resolveCodex } from './binary.mjs';
import { checkCodexUpdate, codexUpdateProgress } from './updater.mjs';

let last = null;   // 最近一次手动更新的结局：{ phase: 'done' | 'failed', version, at, message }
const RECENT_MS = 24 * 3600_000;

const fold = (p) => (process.platform === 'win32' ? path.resolve(String(p || '')).toLowerCase() : path.resolve(String(p || '')));

// 程序从哪来：bridge 自己下的 / 随 Codex 桌面版（商店版、旧安装位置、插件目录）/ CODEX_BIN 指定的 / 本机别处装的
function sourceOf(file) {
  if (process.env.CODEX_BIN && fold(process.env.CODEX_BIN) === fold(file)) return 'custom';
  const st = cli.codexCliStatus();
  if (st.path && fold(st.path) === fold(file)) return 'bridge';
  if (/[\\/]WindowsApps[\\/]|[\\/]OpenAI[\\/]Codex[\\/]|[\\/]\.codex[\\/]plugins[\\/]/i.test(file)) return 'desktop';
  return 'system';
}

function jobOf() {
  const st = cli.codexCliStatus();
  const prog = codexUpdateProgress();
  if (prog.installing || st.updating || st.downloading) return { phase: 'installing', progress: st.progress || null, at: Date.now() };
  if (last && Date.now() - last.at < RECENT_MS) {
    if (last.phase === 'done' && prog.stale) return { ...last, phase: 'waiting', live: prog.stale };
    return last;
  }
  return null;
}

export const codexHarness = {
  name: 'Codex',
  async status() {
    const { file } = resolveCodex();
    const st = cli.codexCliStatus();
    const current = binaryVersion(file);
    const can = !!(st.supported && st.enabled);
    return {
      current,
      latest: st.latest || null,
      checkedAt: st.checkedAt || null,
      checkError: st.updateError || null,
      source: sourceOf(file),
      path: file,
      update: can ? { can: true } : { can: false, how: st.supported ? '这台服务器关了自动下载 Codex（codexCliDownload）' : '这个平台没有 Codex 的官方发行包' },
      autoUpdate: st.autoUpdate ? { every: '6h' } : null,
      job: jobOf(),
    };
  },
  async check() {
    await cli.checkCodexLatest();
  },
  async update() {
    const st = cli.codexCliStatus();
    if (!st.supported || !st.enabled) return { error: '这台服务器不能下载 Codex', status: 400 };
    if (codexUpdateProgress().installing) return { ok: true };
    last = null;
    checkCodexUpdate({ manual: true })
      .then((r) => { last = { phase: 'done', version: r?.version || binaryVersion(resolveCodex().file) || '', at: Date.now(), message: r ? '' : 'latest' }; })
      .catch((e) => { last = { phase: 'failed', at: Date.now(), message: String(e?.message || e) }; });
    return { ok: true };
  },
};
