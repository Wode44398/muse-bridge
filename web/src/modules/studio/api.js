// Media Studio 的接口（§3）。核心 lib/api.js 不认识 studio 的路由，这里自己发：同一套鉴权头与服务器地址。
//
// dev 下后端还没有 /api/studio（后端分支没合进来）时自动换成本地 fixture（./fixture.js，按 §3 契约造数据），
// 生产构建里 import.meta.env.DEV 为假，fixture 整个被摇掉。
import { authHeaders, api } from '../../lib/api.js';
import { apiUrl } from '../../lib/server.js';

let mock = null;          // dev fixture（探测到后端缺路由才装上）
let probing = null;

async function raw(method, path, body) {
  const headers = authHeaders();
  let payload;
  if (body != null) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(apiUrl(path), { method, headers, body: payload, credentials: 'same-origin' });
  if (!res.ok) {
    const err = new Error('HTTP ' + res.status);
    err.status = res.status;
    try { const t = await res.text(); try { err.body = JSON.parse(t); } catch { err.body = t.slice(0, 200); } } catch {}
    if (err.body && typeof err.body === 'object' && err.body.error) err.message = err.body.error;
    throw err;
  }
  if (res.status === 204) return null;
  const ct = res.headers.get('content-type') || '';
  return ct.includes('application/json') ? res.json() : res.text();
}

async function ensureBackend() {
  if (!import.meta.env.DEV || mock) return;
  probing ||= (async () => {
    const forced = typeof location !== 'undefined' && new URLSearchParams(location.search).has('studioFixture');
    let missing = forced;
    if (!forced) {
      try { await raw('GET', '/api/studio/catalog'); } catch (e) { missing = e.status === 404; }
    }
    if (missing) {
      const m = await import('./fixture.js');
      mock = m.createFixture();
      console.info('[studio] 后端没有 /api/studio，改用 dev fixture');
    }
  })();
  await probing;
}

async function req(method, path, body) {
  await ensureBackend();
  if (mock) return mock.handle(method, path, body);
  return raw(method, path, body);
}

/** dev fixture 是否在用（界面上给一个小角标，免得把假数据当真） */
export const usingFixture = () => !!mock;
/** fixture 会经它推 studio.job 事件（真后端走总线） */
export function onFixtureEvent(fn) { if (mock) return mock.listen(fn); return () => {}; }

const q = (o) => {
  const s = Object.entries(o).filter(([, v]) => v != null && v !== '').map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&');
  return s ? '?' + s : '';
};

export const studioApi = {
  ready: ensureBackend,
  catalog: () => req('GET', '/api/studio/catalog'),
  voices: (key) => req('GET', '/api/studio/voices' + q({ key })),
  jobs: () => req('GET', '/api/studio/jobs?active=1'),
  job: (id) => req('GET', '/api/studio/jobs/' + encodeURIComponent(id)),
  createJob: (body) => req('POST', '/api/studio/jobs', body),
  // 按幂等键查（只读）：提交后没等到回音时，用它确认任务到底有没有受理
  jobByKey: (key) => req('GET', '/api/studio/jobs' + q({ idempotencyKey: key })),
  cancelJob: (id) => req('POST', '/api/studio/jobs/' + encodeURIComponent(id) + '/cancel', {}),
  resumeJob: (id) => req('POST', '/api/studio/jobs/' + encodeURIComponent(id) + '/resume', {}),
  assets: ({ kind, cursor, q: text, thread } = {}) => req('GET', '/api/studio/assets' + q({ kind, cursor, q: text, thread })),
  saveAsset: (id, dir) => req('POST', '/api/studio/assets/' + encodeURIComponent(id) + '/save', { dir }),
  deleteAsset: (id) => req('POST', '/api/studio/assets/' + encodeURIComponent(id) + '/delete', {}),
  asset: (id) => req('GET', '/api/studio/assets/' + encodeURIComponent(id)),
  // 配音 / 音乐的真波形 { ok, peaks: 120 个 0–1, duration }；服务器没有 ffmpeg 时 peaks 可能缺，dev fixture 回 404，调用方退回 WebAudio 解码
  peaks: (id) => req('GET', '/api/studio/assets/' + encodeURIComponent(id) + '/peaks'),
  settings: () => req('GET', '/api/studio/settings'),
  // 备选（shelf）模型的完整卡（§9.3：目录里只给轻条目，选了再取）
  resolve: (key) => req('GET', '/api/studio/models/resolve' + q({ key })),
  // 前端现画的素材（工作台的蒙版 PNG）：传进本人 uploads，回 { path }；dev fixture 下不发网络
  upload: async (name, blob) => {
    await ensureBackend();
    if (mock) return mock.upload(name, blob);
    return api.uploadBlob(name, blob);
  },
};
