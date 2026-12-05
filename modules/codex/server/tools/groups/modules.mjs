// 工具中枢 · 功能扩展给 Claude 的工具（核心 moduleClaudeMcp：Media Studio 的 media 组等），每个服务键一组：bridge_<键>。
// 扩展之间不能互相 import，所以只经核心的注册表现取；给不给、给哪些种类由扩展自己按身份与开关定（同 Claude 页）。
// 媒体另有 Codex 自己的放行（设置 › Media Studio 里的「Codex」与各种类开关，默认关）：清单冻结，所以开关在每次调用时现判。

import { moduleClaudeMcp } from '@bridge/core/modules/registry.mjs';
import { agentMediaDeny } from '@bridge/core/runtime/studio-settings.mjs';

const MEDIA_KIND = { generate_image: 'image', generate_video: 'video', generate_speech: 'speech', generate_music: 'music' };
const DESC = {
  media: '生成媒体（Media Studio）：图片、视频、语音、音乐；产物进用户的媒体库并显示在对话里。',
};

const safeKey = (k) => /^[A-Za-z][A-Za-z0-9_-]{0,30}$/.test(k);

function serversOf(ctx, getGen) {
  try { return moduleClaudeMcp(ctx, { getGen }) || {}; } catch { return {}; }
}

/** 这个身份此刻从扩展拿得到的组（按服务键）。 */
export function moduleGroups(ctx) {
  const keys = Object.keys(serversOf(ctx, () => null)).filter(safeKey);
  return keys.map((key) => ({
    key,
    module: true,
    description: DESC[key] || `功能扩展提供的工具（${key}）。`,
    available: (c) => key in serversOf(c, () => null),
    callable: key === 'media'
      ? (_c, _gen, tool) => (MEDIA_KIND[tool] ? agentMediaDeny('codex', MEDIA_KIND[tool]) || '' : '')
      : null,
    build: ({ ctx: c, getGen }) => serversOf(c, getGen)[key],
  }));
}
