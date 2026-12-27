// 没有来源记录的用量（有这项功能之前的、没经过记录那几处的）算谁的。只认能确定的，确定不了的留空，界面单列「来源未记录」。
//   · 订阅类账号（Claude / Codex / Antigravity 的自己登录）从有的那天起每一轮都记，所以没记录的不会是它们；
//   · 早就能自带的只有第三方 Key，三处各存各的。从没加过自己的服务 → 都是服主的；加过 → Claude 的型号只在他自己服务里有的
//     归他，别的说不准。「从没加过」看台账文件在不在：删光了服务文件也还在，仍算加过。
import { existsSync } from 'node:fs';
import path from 'node:path';
import { memberProviderModels } from '../claude-providers.mjs';
import { studioOwnerDir } from '../studio-settings.mjs';

const ADDED = {
  studio: (ctx) => existsSync(path.join(studioOwnerDir(ctx.key), 'providers.json')),
  dimensio: (ctx) => existsSync(path.join(ctx.dataDir, 'dimensio', 'custom-providers', 'providers.json')),
};

/** 回 (agent, 模型) → 's' | 'o' | ''；管理员回 null（不分）。 */
export function legacySide(ctx) {
  if (!ctx || ctx.kind !== 'user') return null;
  let own = null;
  return (agent, model) => {
    if (agent === 'codex' || agent === 'agy') return 's';
    if (agent !== 'claude') return Object.hasOwn(ADDED, agent) && !ADDED[agent](ctx) ? 's' : '';
    own ??= memberProviderModels(ctx.key);
    if (!own) return 's';
    return own.only.has(model) ? 'o' : '';
  };
}
