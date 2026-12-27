// 设置 › 用量的 agy 来源：这个身份的 agy 数据目录（管理员 = CLI 与桌面版两份，成员 = 自己的租户目录），
// 外加 bridge 会话侧车 sessions-meta.json 里记的模型——老版本 agy 的转录步骤不带 model，核心解析器（src/runtime/usage-stats/agy.mjs）拿它兜底。
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { agyDataDirsOf } from './acp/index.mjs';
import { settleData } from './member/records.mjs';

export async function agyUsageSource(ctx) {
  const models = {}, member = boxed(ctx);
  await settleData(ctx);
  if (ctx?.agyDir) {
    try {
      const store = JSON.parse(await readFile(path.join(ctx.agyDir, 'sessions-meta.json'), 'utf8'));
      for (const [id, s] of Object.entries(store?.sessions || {})) {
        const m = s?.config?.model;
        if (typeof m === 'string' && m) models[id] = m;
      }
    } catch {}
  }
  return { dataDirs: agyDataDirsOf(ctx), models, noDb: !!member };
}
