// 单文件汇总的形状（各来源的解析器都产出它，memo.mjs 原样落盘，index.mjs 合并）：
//   { s: [会话起点小时, 模型] | null,
//     c: [[小时, 模型, 未缓存输入, 缓存读, 缓存写, 输出, 请求数, 谁的?], …],
//     m: [[小时, 图片张数, 视频秒数, 语音秒数, 音乐首数], …] }   （只有 Media Studio 有 m）
// 小时一律是 UTC 纪元小时 = floor(毫秒 / 3600000)：前端按查看者本地时区再聚合。
// 模型为 null 表示文件里没写、交给列表阶段的兜底（agy 老转录不带模型，见 agy.mjs）。
// 谁的：只有成员的记录才有，'s' 服主提供的 / 'o' 他自己的（member-accounts/sources.mjs 的台账）；没有这一项 = 没有记录。会话起点同样带第三项。

export const HOUR_MS = 3600000;

export const hourOfMs = (ms) => Math.floor(ms / HOUR_MS);

// ISO 时间串 / 毫秒数 → 小时；解析不了 → null
export function hourOf(v) {
  const ms = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(ms) && ms > 0 ? hourOfMs(ms) : null;
}

export const nonNeg = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

// 一个文件内按 (小时, 模型) 累加
export function cellBook() {
  const map = new Map();
  let session = null;
  return {
    add(hour, model, input, cacheRead, cacheWrite, output, requests, side = '') {
      const key = hour + '\u0000' + (model ?? '\u0001') + '\u0000' + side;
      let c = map.get(key);
      if (!c) { c = [hour, model ?? null, 0, 0, 0, 0, 0, ...(side ? [side] : [])]; map.set(key, c); }
      c[2] += input; c[3] += cacheRead; c[4] += cacheWrite; c[5] += output; c[6] += requests;
    },
    // 会话起点：取最早的那条用量记录
    start(hour, model, side = '') {
      if (!session || hour < session[0]) session = [hour, model ?? null, ...(side ? [side] : [])];
    },
    get empty() { return map.size === 0; },
    done() {
      if (!map.size) return null;
      return { s: session, c: [...map.values()] };
    },
  };
}
