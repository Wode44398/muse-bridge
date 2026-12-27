// POST /api/perf/upload?day=YYYY-MM-DD&at=<字节>：安卓 App 的性能监控把记录传上来（gzip 过的 jsonl，一次一块）。
// 各人只写自己名下、自己这台手机的那一份。怎么看结果见 agent-api/ops/perf.mjs。
import { gunzipSync } from 'node:zlib';
import { requireCtx } from '../runtime/identity.mjs';
import { deviceIdFromReq } from '../runtime/phone-control.mjs';
import { perfStore } from '../runtime/perf/store.mjs';

const MAX_PACKED = 1 << 20, MAX_PLAIN = 2 << 20;   // App 一次最多传 1 MB 原文，压过以后只有十几分之一
const json = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };

function readRaw(req, max) {
  return new Promise((resolve, reject) => {
    const parts = []; let size = 0, over = false;
    // 超了也把剩下的读完再答：直接断开的话，手机只看到连接被重置，不知道是太大
    req.on('data', (c) => { size += c.length; if (size > max) { over = true; parts.length = 0; } else if (!over) parts.push(c); });
    req.on('end', () => (over ? reject(Object.assign(new Error('body too large'), { status: 413 })) : resolve(Buffer.concat(parts))));
    req.on('error', reject);
  });
}

export function registerPerfRoutes(router, { identify, store = perfStore() }) {
  router.on('POST', '/api/perf/upload', async (req, res) => {
    const ctx = requireCtx(identify, req, res);
    if (!ctx) return;
    const q = new URL(req.url, 'http://x').searchParams, dev = deviceIdFromReq(req);
    if (!dev.startsWith('d:')) return json(res, 400, { error: 'device required' });
    let data;
    try { data = gunzipSync(await readRaw(req, MAX_PACKED), { maxOutputLength: MAX_PLAIN }); }
    catch (e) { return json(res, e?.status || (e?.code === 'ERR_BUFFER_TOO_LARGE' ? 413 : 400), { error: 'bad body' }); }
    if (!data.length || data.at(-1) !== 10) return json(res, 400, { error: 'bad body' });   // 只收整行
    try {
      const { status = 200, ...r } = store.write({ owner: ctx.key, device: dev.slice(2), day: q.get('day') || '', at: Number(q.get('at') ?? NaN), data });
      json(res, status, r);
    } catch (e) { console.error('[perf] 写不下记录：' + (e?.message || e)); json(res, 500, { error: 'write failed' }); }
  });
}
