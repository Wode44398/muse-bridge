// 设置 › 用量的 Codex 来源：rollout 在哪（解析在核心 src/runtime/usage-stats/codex.mjs，同名 rollout 在那边去重）。
// 要看的 CODEX_HOME：本机号（与桌面版共用）、注册表里各号、号池目录下所有 home（含登记丢了的）、hub 的 home、
// 删号时挪进 orphans/<号>/ 的会话记录（stashRollouts）。Codex 不支持多用户：成员恒没有。
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { listAccounts } from './pool/accounts.mjs';
import { homeOf, homesRoot, localHome, orphansRoot } from './pool/homes.mjs';
import { hubHome } from './hub/provider.mjs';

export function codexUsageSource(ctx) {
  if (!ctx || ctx.kind !== 'admin') return { unavailable: '成员没有 Codex（Codex 不支持多用户）' };
  const roots = new Set([path.resolve(localHome())]);
  for (const a of listAccounts()) {
    const h = homeOf(a);
    if (h) roots.add(path.resolve(h));
  }
  for (const base of [homesRoot(), orphansRoot()]) {
    try {
      for (const e of readdirSync(base, { withFileTypes: true })) if (e.isDirectory()) roots.add(path.resolve(base, e.name));
    } catch {}
  }
  roots.add(path.resolve(hubHome()));
  return { roots: [...roots] };
}
