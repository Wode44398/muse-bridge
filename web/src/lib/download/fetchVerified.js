// 在页面里把一个文件完整取回来：分段请求、断了从断点续、收到的字节数与总长一致才算成功。
// 流正常结束不等于收完了——代理或隧道半路收尾时，读流的一方看到的同样是 done。
// 只管取字节：保存成文件、提示与任务行由调用方负责（见 index.js）。

const SEGMENT = 32 * 1024 * 1024;
const STALL_MS = 30_000;
const OFFLINE_MS = 30 * 60_000;   // 断网累计等这么久就放弃：一直等下去，用户看不到结果，手上的字节也一直占着内存
const BACKOFF = [1000, 2000, 4000, 8000, 15000, 15000];   // 连续几次没有新字节各等多久；用完仍没有进展就放弃

/** code：interrupted 重试用尽 / changed 下载途中文件变了 / auth / missing / http / unknown-length / too-large / storage */
export class DownloadError extends Error {
  constructor(code, { status = 0, got = 0, total = 0 } = {}) {
    super(`download ${code}${status ? ' ' + status : ''} (${got}/${total})`);
    this.name = 'DownloadError';
    Object.assign(this, { code, status, got, total });
  }
}

const abortError = () => new DOMException('The operation was aborted.', 'AbortError');
const isFatal = (e) => e instanceof DownloadError || e?.name === 'AbortError';
const RESTART = Symbol('restart');   // 文件变了：手上的字节作废，从零重来

function abortableSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortError()); return; }
    const stop = () => { clearTimeout(timer); reject(abortError()); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

// 断网时等网络恢复，最多等 maxMs；返回等了多少毫秒，没等过是 0。本机回环地址不看系统的联网状态：拔了网线也照样能取。
async function waitForNetwork(url, signal, maxMs) {
  if (typeof navigator === 'undefined' || navigator.onLine !== false) return 0;
  const host = typeof location === 'undefined' ? '' : new URL(url, location.href).hostname;
  if (/^(localhost|127\.[\d.]+|\[::1\])$/.test(host)) return 0;
  let waited = 1, last = Date.now();
  await new Promise((resolve, reject) => {
    const done = () => { window.removeEventListener('online', done); clearInterval(poll); if (signal?.aborted) reject(abortError()); else resolve(); };
    const poll = setInterval(() => {
      // 电脑睡眠或改系统时间会让时钟跳一大截，那一截不算在等
      const now = Date.now();
      waited += Math.min(Math.max(0, now - last), 60_000); last = now;
      if (signal?.aborted || navigator.onLine !== false || waited >= maxMs) done();
    }, 2000);
    window.addEventListener('online', done);
  });
  return waited;
}

const headerInt = (v) => (/^\d+$/.test(v || '') ? Number(v) : null);
const opaque = (etag) => String(etag || '').replace(/^W\//, '');
function parseContentRange(v) {
  const m = /^bytes (?:(\d+)-(\d+)|\*)\/(\d+|\*)$/.exec(v || '');
  return m ? { start: headerInt(m[1]), end: headerInt(m[2]), total: headerInt(m[3]) } : null;
}

/**
 * 取回 url 的完整内容，返回 { blob, total }；失败抛 DownloadError，取消抛 AbortError。
 * @param {object} o
 * @param {string} o.url
 * @param {Record<string,string>} [o.headers]
 * @param {AbortSignal} [o.signal]
 * @param {number} [o.maxBytes] 总长超过它就不收正文，抛 too-large
 * @param {(p: { got: number, total: number }) => void} [o.onProgress]
 * @param {() => void} [o.onRetry] 连接断了或挂住、准备重连时叫一次
 */
export async function fetchVerified({
  url, headers = {}, signal, maxBytes = Infinity, onProgress, onRetry,
  fetchImpl = (...a) => fetch(...a), sleep = abortableSleep, waitOnline = (s, maxMs) => waitForNetwork(url, s, maxMs),
  segment = SEGMENT, stallMs = STALL_MS, offlineMs = OFFLINE_MS,
}) {
  let parts = [], pending = [], pendingBytes = 0;
  let got = 0, total = null, etag = '';
  let best = 0;                 // 收到过的最远位置：不支持 Range 时每次从零重来，只有超过它才算有进展
  let restarted = false, misses = 0, offline = 0;

  const fail = (code, status) => new DownloadError(code, { status, got, total: total ?? 0 });
  const drop = () => { parts = []; pending = []; pendingBytes = 0; got = 0; };

  // 每收齐一段并成一个 Blob：内存里只留一段散块，其余交给浏览器的 Blob 存储。
  // 存储放不下时并 Blob 不报错、size 也照样对，读的时候才失败，所以读最后一个字节验一下。
  async function flush() {
    if (!pendingBytes) return;
    const blob = new Blob(pending);
    try { await blob.slice(-1).arrayBuffer(); } catch { throw fail('storage'); }
    parts.push(blob); pending = []; pendingBytes = 0;
  }

  // 应答说的是不是同一份文件；第一次应答时记下总长与 ETag
  function sameFile(newTotal, newEtag) {
    if (total === null) {
      total = newTotal; etag = newEtag || '';
      if (total > maxBytes) throw fail('too-large');
      return true;
    }
    if (etag && newEtag && opaque(etag) !== opaque(newEtag)) return false;
    return newTotal === total;
  }

  // 一次请求：成功读完这一段（或整份）就返回，断了、挂住、字节不够都抛错
  async function attempt() {
    const ctrl = new AbortController();
    let bail, timer;
    const broken = new Promise((_, reject) => { bail = reject; });
    broken.catch(() => {});
    const onAbort = () => bail(abortError());
    signal?.addEventListener('abort', onAbort, { once: true });
    // 只有「多久没来新字节」能认出挂住的连接：它既不结束也不报错
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => bail(new Error('stalled')), stallMs); };
    const live = (p) => Promise.race([p, broken]);
    let complete = false;
    try {
      const h = { ...headers, Range: `bytes=${got}-${got + segment - 1}` };
      // 弱 ETag 按规范不能用于 If-Range，服务端一律回整份，会被误当成文件变了
      if (got > 0 && etag && !etag.startsWith('W/')) h['If-Range'] = etag;
      alive();
      const res = await live(fetchImpl(url, { headers: h, signal: ctrl.signal, cache: 'no-store', credentials: 'same-origin' }));
      alive();
      const end = accept(res);
      if (end > got) await pump(res, end, live, alive);
      await flush();
      complete = true;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (!complete) ctrl.abort();
    }
  }

  // 看应答头，返回这次应答会把文件收到哪个位置
  function accept(res) {
    const tag = res.headers.get('etag');
    if (res.status === 416) {
      const n = parseContentRange(res.headers.get('content-range'))?.total ?? null;
      if (n === null) throw fail('unknown-length', 416);
      if (n === got && sameFile(n, tag)) return got;   // 起点已到末尾：空文件，或恰好收齐
      throw RESTART;
    }
    if (res.status === 401 || res.status === 403) throw fail('auth', res.status);
    if (res.status === 404 || res.status === 410) throw fail('missing', res.status);
    if (res.status === 408 || res.status === 425 || res.status === 429 || res.status >= 500) throw new Error('HTTP ' + res.status);
    if ((res.status !== 200 && res.status !== 206) || !res.body) throw fail('http', res.status);
    // 压缩过的应答，头里的长度是压缩后的，和读出来的字节数对不上
    const enc = res.headers.get('content-encoding');
    if (enc && enc.toLowerCase() !== 'identity') throw fail('unknown-length', res.status);

    if (res.status === 206) {
      const cr = parseContentRange(res.headers.get('content-range'));
      if (!cr || cr.total === null) throw fail('unknown-length', 206);
      if (cr.start !== got || cr.end === null || cr.end >= cr.total || !sameFile(cr.total, tag)) throw RESTART;
      return cr.end + 1;
    }
    const len = headerInt(res.headers.get('content-length'));
    if (len === null) throw fail('unknown-length', 200);
    if (!sameFile(len, tag)) throw RESTART;
    if (got > 0) drop();   // 同一份文件却回了整份：中间有一层不支持 Range，从零收这一整份
    return len;
  }

  async function pump(res, end, live, alive) {
    const reader = res.body.getReader();
    while (got < end) {
      const { done, value } = await live(reader.read());
      if (done) throw new Error('ended early');
      if (!value.byteLength) continue;
      alive();
      if (got + value.byteLength > end) throw RESTART;   // 比应答头说的还多：这段内容不可信
      pending.push(value); pendingBytes += value.byteLength; got += value.byteLength;
      if (got > best) { best = got; misses = 0; offline = 0; }
      if (pendingBytes >= segment) await flush();
      onProgress?.({ got, total });
    }
  }

  while (total === null || got < total) {
    if (signal?.aborted) throw abortError();
    try {
      await attempt();
    } catch (e) {
      if (signal?.aborted) throw abortError();
      if (e === RESTART) {
        if (restarted) throw fail('changed');
        restarted = true;
        drop(); total = null; etag = ''; best = 0; misses = 0;
        continue;
      }
      if (isFatal(e)) throw e;
      onRetry?.();
      const waited = await waitOnline(signal, offlineMs - offline);
      if (waited) {
        offline += waited;
        if (offline >= offlineMs) throw fail('interrupted');
        continue;
      }
      if (misses >= BACKOFF.length) throw fail('interrupted');
      await sleep(BACKOFF[misses++], signal);
    }
  }
  const blob = new Blob(parts);
  if (blob.size !== total) throw fail('interrupted');
  return { blob, total };
}
