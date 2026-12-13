// 模型中心目录（hubCatalog）的单测：不起 Codex 进程，只看给前端的形状
import test from 'node:test';
import assert from 'node:assert/strict';
import { provideModelService } from '@bridge/core/runtime/model-services.mjs';
import { hubCatalog, hubTurnModel } from './provider.mjs';

test('本机模型（12-04）：hubCatalog 给本机型号带 local / loaded，云端型号不带；翻 loaded 目录跟着变；成员看共享的同样带', () => {
  const spec = (aLoaded) => ({
    id: 'svc-local', name: '本机模型', protocol: 'openai', baseUrl: 'http://127.0.0.1:9/v1', responsesUrl: 'http://127.0.0.1:9/v1', agents: ['codex'], members: true,
    models: [{ id: 'qwen-a', local: true, loaded: aLoaded }, { id: 'qwen-b', local: true, loaded: false }, { id: 'remote-c' }],
  });
  const svc = provideModelService('local-models-test', '本机模型', spec(true));
  try {
    const pick = (ctx) => {
      const s = hubCatalog(ctx).find((x) => x.name === '本机模型');
      assert.ok(s, '服务进了目录');
      return Object.fromEntries(s.models.map((m) => [m.model, m]));
    };
    for (const ctx of [{ kind: 'admin' }, { kind: 'user' }]) {
      const m = pick(ctx);
      assert.equal(m['qwen-a'].local, true);
      assert.equal(m['qwen-a'].loaded, true);
      assert.equal(m['qwen-b'].local, true);
      assert.equal(m['qwen-b'].loaded, false);
      assert.equal('local' in m['remote-c'], false);
      assert.equal('loaded' in m['remote-c'], false);
    }
    svc.update(spec(false));
    assert.equal(pick({ kind: 'admin' })['qwen-a'].loaded, false, '卸载后目录跟着变');
  } finally { svc.dispose(); }
});

test('速度档（12-12）：hubCatalog 带出型号的 speeds（只认 fast / ultrafast）；hubTurnModel 按生效档拼后缀', () => {
  const svc = provideModelService('speed-cat-test', 'OpenAI', {
    id: 'svc-oa', name: 'OpenAI 速度', protocol: 'openai', baseUrl: 'http://127.0.0.1:9/v1', responsesUrl: 'http://127.0.0.1:9/v1', agents: ['codex'], members: true,
    models: [{ id: 'gpt-6.2-astra', speeds: ['fast', 'ultrafast'] }, { id: 'gpt-6.3-astra', speeds: ['fast', 'warp'] }, { id: 'ds' }],
  });
  try {
    const ctx = { kind: 'admin' };
    const s = hubCatalog(ctx).find((x) => x.name === 'OpenAI 速度');
    const m = Object.fromEntries(s.models.map((x) => [x.model, x]));
    assert.deepEqual(m['gpt-6.2-astra'].speeds, ['fast', 'ultrafast']);
    assert.deepEqual(m['gpt-6.3-astra'].speeds, ['fast']);
    assert.equal('speeds' in m.ds, false, '没有速度档的型号不带这个字段');
    const id = (k) => m[k].id;
    assert.deepEqual(hubTurnModel(ctx, id('gpt-6.2-astra'), 'ultrafast'), { turnModel: id('gpt-6.2-astra') + '@ultrafast', tier: 'ultrafast' });
    assert.deepEqual(hubTurnModel(ctx, id('gpt-6.3-astra'), 'ultrafast'), { turnModel: id('gpt-6.3-astra') + '@fast', tier: 'fast' }, '没有 Ultrafast：往下就近');
    assert.deepEqual(hubTurnModel(ctx, id('gpt-6.2-astra'), 'priority'), { turnModel: id('gpt-6.2-astra') + '@fast', tier: 'fast' }, '老写法 priority 当 Fast');
    assert.deepEqual(hubTurnModel(ctx, id('gpt-6.2-astra'), null), { turnModel: id('gpt-6.2-astra'), tier: null });
    assert.deepEqual(hubTurnModel(ctx, id('ds'), 'fast'), { turnModel: id('ds'), tier: null }, '没有速度档的型号不拼');
  } finally { svc.dispose(); }
});
