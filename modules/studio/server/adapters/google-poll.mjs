// Google 长任务（Omni / Veo）的查询：SDK 抛的错误形状和 http.mjs 不同，在这里归一，让「抖动跳过、可否继续查询」与其他方言同一套判断。
import { AdapterError, isTransient, poll } from './http.mjs';

// 换令牌失败也带 400，但那是服务器这头的凭据失效，不是上游对任务的答复：换好凭据还能查。
const CREDENTIAL = /invalid_grant|invalid_rapt|could not load the default credentials/i;

/** 查询或下载时 SDK / fetch 抛的错 → AdapterError；没有 HTTP 状态说明没收到答复，按网络错误算。 */
export function queryError(e) {
  if (e instanceof AdapterError) return e;
  const why = String(e?.message || e);
  if (CREDENTIAL.test(`${why} ${e?.cause?.message || ''}`)) return new AdapterError(`Google 凭据失效：${why.slice(0, 200)}`, { code: 'no_key', detail: why });
  const status = Number(e?.status) || 0;
  return status ? new AdapterError(why, { status, detail: why }) : new AdapterError(`无法连接 Google 服务：${why}`, { code: 'network', detail: why });
}

/**
 * 查到有结果为止。query() 问上游要任务现状，read(现状) 回 poll 认的 { done, value } 或 null（还在跑）。
 * first：提交的返回，先看它，没完成再去查；继续查询时没有，直接查。
 */
export function pollGoogle(query, read, { first = null, label, onProgress, signal, pollMs = 8000, timeoutMs = 600_000 }) {
  return poll(async () => {
    let now = first; first = null;
    try { now ??= await query(); }
    catch (e) {
      if (signal?.aborted) throw new AdapterError('已取消', { code: 'aborted' });
      const err = queryError(e);
      if (!isTransient(err)) throw err;
      return null;
    }
    return read(now);
  }, { intervalMs: pollMs, timeoutMs, signal, label, onTick: ({ elapsed }) => onProgress?.(elapsed) });
}
