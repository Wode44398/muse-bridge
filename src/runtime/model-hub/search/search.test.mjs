import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createHubService, updateHubService, _resetHubForTests,
} from '../registry.mjs';
import {
  searchOverview, createSearchSource, updateSearchSource, deleteSearchSource, reorderSearchSources,
  updateSearchAgent, updateSearchBudget, planSearchChain, unifiedSearch, probeSearchSource,
  simulateSearch, clearSearchCache, detectQueryLang,
  extractClaudeWebSearchQuery, buildAnthropicSearchMessage, buildAnthropicSearchSse,
  claudeSearchPolicy, codexSearchPolicy, agySearchPolicy, dimensioSearchPolicy,
  _resetSearchStoreForTests, _setSearchFetchForTests,
} from './index.mjs';
import { runCodexProxySearchLoop, PROXY_SEARCH_TOOL } from '../responses/search-loop.mjs';

function makeTmp() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cb-search-test-'));
  _resetHubForTests(dir);
  _resetSearchStoreForTests(dir);
  clearSearchCache();
  _setSearchFetchForTests(null);
  return {
    dir,
    cleanup() {
      _setSearchFetchForTests(null);
      clearSearchCache();
      _resetSearchStoreForTests('');
      _resetHubForTests('');
      try { rmSync(dir, { recursive: true, force: true }); } catch {}
    },
  };
}

const jsonRes = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status, headers: { 'content-type': 'application/json' },
});

test('存储、加密 Key 隔离与模型中心服务实时联动（停用/Token Plan 识别）', () => {
  const env = makeTmp();
  try {
    const zhipuSvc = createHubService({
      name: '智谱官方',
      kind: 'openai',
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      lines: [{ label: '主线', key: 'zp-secret-1234', enabled: true }],
      models: [{ id: 'glm-5' }],
      agents: ['claude'],
    });
    const mimoSvc = createHubService({
      name: '小米 MiMo',
      kind: 'openai',
      baseUrl: 'https://token-plan-cn.xiaomimimo.com/v1',
      lines: [{ label: 'Token Plan', key: 'tp-mimo-9999', enabled: true }],
      models: [{ id: 'mimo-v2.6-flash' }],
      agents: ['claude'],
    });

    const ov0 = searchOverview();
    const zSrc = ov0.sources.find((s) => s.hubRef === zhipuSvc.id);
    const mSrc = ov0.sources.find((s) => s.hubRef === mimoSvc.id);
    assert.ok(zSrc, '未落盘时应自动从模型中心推导智谱搜索源');
    assert.equal(zSrc.health, 'ready');
    assert.ok(mSrc, '应自动推导小米搜索源');
    assert.equal(mSrc.health, 'tp_key', 'tp- 开头的 Token Plan Key 应识别为不可直接搜');
    assert.equal(mSrc.tpKeyWarn, true);

    // 新增专用搜索源（Tavily），验证 Key 加密落盘且不下发明文
    const created = createSearchSource({
      kind: 'tavily',
      name: 'Tavily 主源',
      apiKey: 'tvly-super-secret-8899',
      lang: 'en',
      useProxy: true,
    });
    assert.equal(created.source.health, 'ready');
    assert.equal(created.source.keys[0].hasKey, true);
    assert.equal(created.source.keys[0].keyTail, '8899');
    assert.ok(!JSON.stringify(created.source).includes('tvly-super-secret-8899'), '前端视图严禁包含明文 Key');

    const rawJson = readFileSync(path.join(env.dir, 'search.json'), 'utf8');
    assert.ok(!rawJson.includes('tvly-super-secret-8899'), 'search.json 不得存明文 Key');
    assert.ok(existsSync(path.join(env.dir, 'search-secrets', 'connector-secrets.json')));

    // 在模型中心停用智谱服务 → 搜索源实时显示 hub_off
    updateHubService(zhipuSvc.id, { enabled: false });
    const ov1 = searchOverview();
    const zAfter = ov1.sources.find((s) => s.hubRef === zhipuSvc.id);
    assert.equal(zAfter.health, 'hub_off');

    // 给小米切为独立按量 Key → 立即恢复 ready
    const updatedMimo = updateSearchSource(mSrc.id, { credMode: 'own', apiKey: 'sk-mimo-payg-4321' });
    assert.equal(updatedMimo.source.health, 'ready');
    assert.equal(updatedMimo.source.tpKeyWarn, false);

    // 删除搜索源 → 从列表移除并清理 Agent route
    updateSearchAgent('claude', { route: created.source.id });
    assert.equal(searchOverview().agents.claude.route, created.source.id);
    deleteSearchSource(created.source.id);
    assert.equal(searchOverview().agents.claude.route, 'global');
  } finally {
    env.cleanup();
  }
});

test('中英文语言路由、优先级拖拽与多源自动故障转移 + 缓存', async () => {
  const env = makeTmp();
  try {
    // 停用环境自动种出的全部默认源（如 Vertex / DDG），便于精确断言下方三个源的顺序
    for (const seed of searchOverview().sources) updateSearchSource(seed.id, { enabled: false });

    const bocha = createSearchSource({ kind: 'bocha', name: '博查', apiKey: 'bc-1111', lang: 'zhOnly', useProxy: false }).source;
    const tavily = createSearchSource({ kind: 'tavily', name: 'Tavily', apiKey: 'tvly-2222', lang: 'en', useProxy: true }).source;
    const exa = createSearchSource({ kind: 'exa', name: 'Exa', apiKey: 'exa-3333', lang: 'enOnly', useProxy: true }).source;

    assert.equal(detectQueryLang('2026 智谱最新模型'), 'zh');
    assert.equal(detectQueryLang('Svelte 5 runes docs'), 'en');

    // 中文查询：博查(zhOnly) 优先于 Tavily(en)，Exa(enOnly) 被跳过
    const zhPlan = planSearchChain({ lang: 'zh' });
    assert.deepEqual(zhPlan.chain.map((s) => s.id), [bocha.id, tavily.id]);
    assert.ok(zhPlan.skipped.some((s) => s.id === exa.id));

    // 英文查询：Tavily / Exa 优先，博查(zhOnly) 被跳过；拖拽把 Exa 放到 Tavily 前
    reorderSearchSources([exa.id, tavily.id, bocha.id]);
    const enPlan = planSearchChain({ lang: 'en' });
    assert.deepEqual(enPlan.chain.map((s) => s.id), [exa.id, tavily.id]);

    // 模拟 Exa 500 失败 → 自动回退到 Tavily 成功，且第二次相同查询命中缓存
    let calls = 0;
    _setSearchFetchForTests(async (url) => {
      calls++;
      if (String(url).includes('exa.ai')) return jsonRes({ error: 'boom' }, 500);
      if (String(url).includes('tavily.com')) {
        return jsonRes({
          answer: 'Svelte 5 uses runes.',
          results: [{ title: 'Svelte 5', url: 'https://svelte.dev', content: 'Runes introduction' }],
        });
      }
      return jsonRes({}, 404);
    });

    const r1 = await unifiedSearch('Svelte 5 runes', { agent: 'claude' });
    assert.equal(r1.ok, true);
    assert.equal(r1.sourceId, tavily.id);
    assert.equal(r1.cached, false);
    assert.equal(r1.hits.length, 1);
    assert.equal(r1.trace.some((x) => x.sourceId === exa.id && x.status === 'failed'), true);
    assert.equal(calls, 2);

    const r2 = await unifiedSearch('Svelte 5 runes', { agent: 'claude' });
    assert.equal(r2.ok, true);
    assert.equal(r2.cached, true);
    assert.equal(calls, 2, '命中缓存后不应再发网络请求');

    // 试搜故障注入 + 干跑预演
    const dry = await simulateSearch({ query: 'Svelte 5 runes', agent: 'claude', dryRun: true, failIds: [exa.id] });
    assert.equal(dry.ok, true);
    assert.equal(dry.dryRun, true);
    assert.equal(dry.sourceId, tavily.id);
    assert.equal(calls, 2);

    // 成员共享权限校验
    updateSearchBudget({ shareMembers: false });
    const denied = await unifiedSearch('Svelte 5 runes', { callerKind: 'user' });
    assert.equal(denied.ok, false);
    updateSearchBudget({ shareMembers: true });
    const allowed = await unifiedSearch('Svelte 5 runes', { callerKind: 'user' });
    assert.equal(allowed.ok, true);
  } finally {
    env.cleanup();
  }
});

test('多后端响应解析与单源探针（博查 / 智谱 1113 / SearXNG / DDG / Custom）', async () => {
  const env = makeTmp();
  try {
    const bocha = createSearchSource({ kind: 'bocha', apiKey: 'bc-1', lang: 'zh' }).source;
    const zhipu = createSearchSource({ kind: 'zhipu', credMode: 'own', apiKey: 'zp-1', lang: 'zh' }).source;
    const searx = createSearchSource({ kind: 'searxng', baseUrl: 'http://127.0.0.1:8888', lang: 'all' }).source;
    const custom = createSearchSource({ kind: 'custom', baseUrl: 'https://search.example.test/api', lang: 'all' }).source;

    _setSearchFetchForTests(async (url) => {
      const u = String(url);
      if (u.includes('bochaai.com')) {
        return jsonRes({ code: 200, data: { webPages: { value: [{ name: '博查结果', url: 'https://bocha.example/1', summary: '完整中文摘要' }] } } });
      }
      if (u.includes('bigmodel.cn')) {
        return jsonRes({ error: { code: '1113', message: '余额不足或无可用资源包' } }, 200);
      }
      if (u.includes('127.0.0.1:8888')) {
        return jsonRes({ results: [{ title: 'SearXNG 命中', url: 'https://searx.example/a', content: '自托管摘要' }] });
      }
      if (u.includes('search.example.test')) {
        return jsonRes({ items: [{ title: 'Custom Hit', link: 'https://custom.example/x', description: 'custom desc' }] });
      }
      return jsonRes({}, 404);
    });

    const pBocha = await probeSearchSource(bocha.id);
    assert.equal(pBocha.ok, true);
    assert.equal(pBocha.hitsCount, 1);

    const pZhipu = await probeSearchSource(zhipu.id);
    assert.equal(pZhipu.ok, false);
    assert.match(pZhipu.error, /1113|余额不足/);
    assert.equal(searchOverview().sources.find((s) => s.id === zhipu.id).health, 'cooldown');

    const pSearx = await probeSearchSource(searx.id);
    assert.equal(pSearx.ok, true);
    assert.equal(pSearx.sample[0].title, 'SearXNG 命中');

    const pCustom = await probeSearchSource(custom.id);
    assert.equal(pCustom.ok, true);
    assert.equal(pCustom.sample[0].title, 'Custom Hit');
  } finally {
    env.cleanup();
  }
});

test('Claude 原生 WebSearch 拦截提取与 Anthropic SSE / JSON 协议合成', () => {
  const q = extractClaudeWebSearchQuery({
    messages: [{ role: 'user', content: 'Perform a web search for the query: "Node.js 24 LTS release"' }],
  });
  assert.equal(q, 'Node.js 24 LTS release');

  const fakeResult = {
    ok: true,
    query: q,
    sourceName: 'Tavily',
    detail: 'basic',
    hits: [{ title: 'Node.js 24', url: 'https://nodejs.org/en', snippet: 'Node 24 LTS details' }],
    answer: 'Node.js 24 is current LTS.',
  };

  const msg = buildAnthropicSearchMessage(fakeResult, 'glm-5');
  assert.deepEqual(msg.content.map((b) => b.type), ['server_tool_use', 'web_search_tool_result', 'text']);
  assert.equal(msg.content[0].input.query, q);
  assert.equal(msg.content[1].tool_use_id, msg.content[0].id);
  assert.equal(msg.content[1].content[0].url, 'https://nodejs.org/en');

  const { sse } = buildAnthropicSearchSse(fakeResult, 'glm-5');
  assert.ok(sse.includes('event: message_start'));
  assert.ok(sse.includes('"type":"server_tool_use"'));
  assert.ok(sse.includes('"type":"web_search_tool_result"'));
  assert.ok(sse.includes('event: message_stop'));
});

test('四端 Agent 接管策略与 Codex 代理内搜索循环', async () => {
  const env = makeTmp();
  try {
    createSearchSource({ kind: 'tavily', apiKey: 'tvly-9999', lang: 'all' });
    const ddg = searchOverview().sources.find((s) => s.kind === 'ddg');
    if (ddg) updateSearchSource(ddg.id, { enabled: false });

    // 四端策略判定
    assert.equal(claudeSearchPolicy({ isCustom: true }).active, true);
    assert.equal(claudeSearchPolicy({ isCustom: false }).active, false);
    updateSearchAgent('claude', { scope: 'all', mode: 'mcp' });
    assert.equal(claudeSearchPolicy({ isCustom: false }).active, true);
    assert.equal(claudeSearchPolicy({ isCustom: false }).mode, 'mcp');

    assert.equal(codexSearchPolicy({ viaHub: true }).active, true);
    assert.equal(codexSearchPolicy({ viaHub: false }).active, false);
    assert.equal(agySearchPolicy({ isCustom: true }).exposeMcp, true);
    assert.equal(dimensioSearchPolicy().active, true);

    // Codex 代理内搜索循环（模型第一轮调 _bridge_web_search，第二轮输出带出处的最终回答）
    _setSearchFetchForTests(async () => jsonRes({
      results: [{ title: 'Bridge Docs', url: 'https://bridge.example', content: 'Unified search works' }],
    }));

    let round = 0;
    const mockUpstream = async ({ body }) => {
      round++;
      const parsed = JSON.parse(body.toString('utf8'));
      if (round === 1) {
        assert.ok(parsed.tools.some((x) => x.function?.name === PROXY_SEARCH_TOOL));
        return jsonRes({
          choices: [{
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 'c1', type: 'function', function: { name: PROXY_SEARCH_TOOL, arguments: JSON.stringify({ query: 'bridge search' }) } }],
            },
          }],
        });
      }
      assert.ok(parsed.messages.some((m) => m.role === 'tool' && String(m.content).includes('Unified search works')));
      return jsonRes({
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Verified: unified search works.' } }],
      });
    };

    const loop = await runCodexProxySearchLoop({
      aBody: { model: 'glm-5', messages: [{ role: 'user', content: [{ type: 'text', text: 'check bridge search' }] }] },
      provider: { id: 'h-1', name: 'test', protocol: 'openai', baseUrl: 'https://example.test/v1', compat: {}, params: {}, models: [{ id: 'glm-5', enabled: true }] },
      protocol: 'openai',
      service: { id: 'h-1', kind: 'openai' },
      upstream: mockUpstream,
      effort: '',
      route: 'global',
    });
    assert.equal(loop.ok, true);
    assert.equal(round, 2);
    assert.equal(loop.json.choices[0].message.content, 'Verified: unified search works.');
  } finally {
    env.cleanup();
  }
});

test('AGY PreToolUse 守卫在 hook 模式下拦截原生 search_web 并引导至 mcp_bridge_web_search', async () => {
  const env = makeTmp();
  try {
    const { guardDecision } = await import('../../../../modules/agy/server/guard/policy.mjs');
    updateSearchBudget({ shareMembers: true });
    updateSearchAgent('agy', { scope: 'all', mode: 'hook' });
    const ctx = { kind: 'user', user: 'alice', cwd: env.dir, dataDir: env.dir, shell: false };
    const blocked = guardDecision(ctx, { toolCall: { name: 'search_web', args: { query: 'test' } } });
    assert.equal(blocked?.decision, 'deny');
    assert.match(blocked?.reason || '', /mcp_bridge_web_search/);

    updateSearchAgent('agy', { scope: 'all', mode: 'hybrid' });
    const allowed = guardDecision(ctx, { toolCall: { name: 'search_web', args: { query: 'test' } } });
    assert.equal(allowed, null);
  } finally {
    env.cleanup();
  }
});
