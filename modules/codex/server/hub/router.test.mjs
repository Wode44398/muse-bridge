// hub 内部接口（router.mjs）的单测：不起 Codex 进程，直接按 hub 进程的样子发 POST /responses，看转给服务的型号名。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { provideModelService } from '@bridge/core/runtime/model-services.mjs';
import { registerCodexHubRoutes } from './router.mjs';
import { hubCatalog, hubToken } from './provider.mjs';

// 假的服务 Responses 端点：记下收到的请求体，回一个最小的 JSON
async function upstream() {
  const got = [];
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      got.push({ path: req.url, body: JSON.parse(raw || '{}') });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}/v1`, got, close: () => new Promise((r) => srv.close(r)) };
}

// 只挂 hub 路由的极小 HTTP 服务（同 hub.it.test.mjs）
async function hubHttp() {
  const routes = new Map();
  registerCodexHubRoutes({ on: (method, p, fn) => routes.set(`${method} ${p}`, fn) });
  const srv = http.createServer((req, res) => {
    const fn = routes.get(`${req.method} ${new URL(req.url, 'http://x').pathname}`);
    if (!fn) { res.writeHead(404); res.end(); return; }
    fn(req, res);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}/api/internal/codex-hub`, close: () => new Promise((r) => srv.close(r)) };
}

test('速度后缀（12-12）：「<标签>/<型号>@<档>」转给服务时换成「<型号>@<档>」；型号没有这一档就不拼；本体照旧', async (t) => {
  const up = await upstream();
  const web = await hubHttp();
  const svc = provideModelService('speed-router-test', 'OpenAI', {
    id: 'svc-oa', name: 'OpenAI 路由', protocol: 'openai', baseUrl: up.url, responsesUrl: up.url, agents: ['codex'], members: true,
    models: [{ id: 'gpt-6.2-astra', speeds: ['fast', 'ultrafast'] }, { id: 'gpt-6.3-astra', speeds: ['fast'] }, { id: 'vendor/ds' }],
  });
  t.after(async () => { svc.dispose(); await web.close(); await up.close(); });
  const ids = Object.fromEntries(hubCatalog({ kind: 'admin' }).find((x) => x.name === 'OpenAI 路由').models.map((m) => [m.model, m.id]));
  const post = async (model) => {
    const r = await fetch(web.url + '/responses', {
      method: 'POST', headers: { authorization: 'Bearer ' + hubToken(), 'content-type': 'application/json' },
      body: JSON.stringify({ model, input: 'hi', service_tier: 'default' }),
    });
    return r.status;
  };
  assert.equal(await post(ids['gpt-6.2-astra'] + '@ultrafast'), 200);
  assert.equal(await post(ids['gpt-6.2-astra'] + '@fast'), 200);
  assert.equal(await post(ids['gpt-6.2-astra']), 200);
  assert.equal(await post(ids['gpt-6.3-astra'] + '@ultrafast'), 200, '没有这一档：去掉后缀照发，不报错');
  assert.equal(await post(ids['vendor/ds'] + '@fast'), 200, '别家服务：后缀不往外传');
  assert.equal(await post(ids['gpt-6.2-astra'] + '@turbo'), 404, '认不得的后缀不是速度档');
  assert.deepEqual(up.got.map((x) => x.body.model), ['gpt-6.2-astra@ultrafast', 'gpt-6.2-astra@fast', 'gpt-6.2-astra', 'gpt-6.3-astra', 'vendor/ds']);
  assert.ok(up.got.every((x) => x.path === '/v1/responses' && x.body.service_tier === 'default'), '请求体里别的字段原样过（service_tier 由网关按后缀改）');
});
