// uploadBlob 分段上传的顺序超时重试策略（不增加并发，始终单段串行）：
//   · 服务端 /api/upload-chunk 采用追加写（flags:'a'，无 offset 幂等键），因此中途某段超时或断网后
//     绝不能用同一个 id 重发该段（否则易造成半段重复拼接、文件损坏）；
//   · 正确做法是换新 id 从第 0 字节重传：≤32MB 单段文件（绝大多数截图/附件）无额外代价，
//     32–128MB 中等文件可完整重传，>128MB 仅首段失败重传，避免盲目重传数百 MB；
//   · 每段超时至少按 50KB/s 给足且不少于 120 秒：手机弱网上行慢，再短会让本来传得完的附件反复超时；
//   · 最后一段的请求体已经全部发出、却等来超时 / 408 / 504 时不重传：服务端多半已经落盘，
//     换新 id 再传一遍只会在 uploads 里多出一份重复文件。

export const UPLOAD_CHUNK = 32 * 1024 * 1024;   // 远低于 Cloudflare 隧道 100MB 单请求上限
export const RESTART_RETRY_MAX_BYTES = 128 * 1024 * 1024;
export const DEFAULT_MAX_RETRIES = 2;

export function isRetryableUploadError(err) {
  if (!err) return false;
  if (err.code === 'timeout' || err.code === 'network') return true;
  const st = Number(err.status);
  if (st === 408 || st === 429 || st === 502 || st === 503 || st === 504) return true;
  const msg = String(err.message || '');
  return msg === 'timeout' || msg === 'network error';
}

// 408/504/超时分不清服务端有没有写完；网络错误、429、502、503 是请求没被处理
export function isAmbiguousUploadError(err) {
  if (!err) return false;
  if (err.code === 'timeout' || String(err.message || '') === 'timeout') return true;
  const st = Number(err.status);
  return st === 408 || st === 504;
}

export function computeChunkTimeoutMs(pieceSize, { timeout = 120_000 } = {}) {
  const size = Math.max(0, Number(pieceSize) || 0);
  const base = Math.max(1000, Number(timeout) || 120_000);
  return Math.max(base, 120_000 + Math.ceil(size / 50));
}

export function defaultUploadId() {
  return 'fb' + Math.random().toString(36).slice(2, 12);
}

/**
 * 串行分段上传执行器（纯逻辑，XHR 传输由调用方经 sendPiece 注入，便于单测）。
 */
export async function uploadBlobSequential({
  blob,
  sendPiece,
  onProgress = null,
  timeout = 120_000,
  chunkSize = UPLOAD_CHUNK,
  maxRetries = DEFAULT_MAX_RETRIES,
  restartMaxBytes = RESTART_RETRY_MAX_BYTES,
  makeId = defaultUploadId,
  retryDelayMs = (retryNum) => (retryNum === 1 ? 600 : 1500),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  onRetryableError = null,
}) {
  const total = Math.max(1, Number(blob?.size) || 0);
  const retries = Math.max(0, Math.floor(Number(maxRetries) || 0));

  for (let attempt = 0; ; attempt += 1) {
    const id = makeId();
    let sent = 0;
    let result = null;
    let lastBodySent = false;
    try {
      do {
        const piece = blob.size > chunkSize ? blob.slice(sent, sent + chunkSize) : blob;
        const last = sent + piece.size >= blob.size;
        const base = sent;
        const timeoutMs = computeChunkTimeoutMs(piece.size, { timeout });
        result = await sendPiece({
          id,
          piece,
          last,
          base,
          total,
          timeoutMs,
          onChunkProgress: (loaded) => {
            if (last && loaded >= piece.size) lastBodySent = true;
            if (onProgress) onProgress(Math.min(1, (base + loaded) / total));
          },
        });
        sent += piece.size;
      } while (sent < blob.size);
      return result;
    } catch (err) {
      const retryable = isRetryableUploadError(err);
      if (retryable) onRetryableError?.(err);
      const canRestart = sent === 0 || blob.size <= restartMaxBytes;
      const maybeLanded = lastBodySent && isAmbiguousUploadError(err);
      if (!retryable || !canRestart || maybeLanded || attempt >= retries) throw err;
      const waitMs = Math.max(0, Number(retryDelayMs(attempt + 1)) || 0);
      if (waitMs > 0) await sleep(waitMs);
    }
  }
}
