import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-pool-'));
process.env.BRIDGE_DATA_ROOT = tmp;
// 号池的 OAuth 客户端不写在源码里（环境变量 > 私有 overlay 钩子）：测试用假值
process.env.AGY_OAUTH_CLIENT_ID = 'test-client.apps.googleusercontent.com';
process.env.AGY_OAUTH_CLIENT_SECRET = 'test-client-secret';

const accountsMod = await import('./accounts.mjs');
const oauthMod = await import('./oauth.mjs');
const slotsMod = await import('./slots.mjs');
const quotaMod = await import('./quota.mjs');
const routerMod = await import('./router.mjs');
const upstreamMod = await import('./upstream.mjs');

after(() => {
  upstreamMod._resetUpstreamForTest();
  oauthMod._resetOAuthForTest();
  quotaMod._resetQuotaCacheForTest();
  routerMod._resetRouterForTest();
  rmSync(tmp, { recursive: true, force: true });
});

function resetAll() {
  upstreamMod._resetUpstreamForTest();
  oauthMod._resetOAuthForTest();
  quotaMod._resetQuotaCacheForTest();
  routerMod._resetRouterForTest();
  slotsMod._setSlotsRootForTest(path.join(tmp, 'slots-' + Math.random().toString(16).slice(2)));
  accountsMod._setAccountsFileForTest(path.join(tmp, 'accounts-' + Math.random().toString(16).slice(2) + '.json'));
  quotaMod._setQuotaCacheFileForTest(path.join(tmp, 'quota-' + Math.random().toString(16).slice(2) + '.json'));
  routerMod._setDispatchFileForTest(path.join(tmp, 'dispatch-' + Math.random().toString(16).slice(2) + '.json'));
}

test('accounts：播种默认账号、增改移删、同邮箱去重、最高档位挑选与路由持久化', () => {
  resetAll();
  const initial = accountsMod.listAccounts();
  assert.equal(initial.length, 1);
  assert.equal(initial[0].source, 'local');
  assert.equal(initial[0].active, true);

  const a1 = accountsMod.addAccount({
    label: '一号 Pro',
    refreshToken: '1//rt-pro-111111',
    email: 'pro@example.com',
    project: 'proj-pro',
    tierId: 'g1-pro-tier',
    tierName: 'Google AI Pro',
  });
  assert.equal(a1.ok, true);
  assert.equal(a1.account.effectivePlan, 'pro');

  const a2 = accountsMod.addAccount({
    label: '二号 Ultra',
    refreshToken: '1//rt-ultra-222222',
    email: 'ultra@example.com',
    project: 'proj-ultra',
    tierId: 'g1-ultra-tier',
    tierName: 'Google AI Ultra',
  });
  assert.equal(a2.ok, true);
  assert.equal(a2.account.effectivePlan, 'ultra');

  // 同邮箱重新添加应原地更新令牌而非建重复项
  const dup = accountsMod.addAccount({
    label: '一号 Pro 更新',
    refreshToken: '1//rt-pro-new999',
    email: 'PRO@example.com',
  });
  assert.equal(dup.ok, true);
  assert.equal(dup.updated, true);
  assert.equal(dup.id, a1.id);
  assert.equal(accountsMod.listAccounts().length, 3);

  // 拉模型目录选最高档号
  assert.equal(accountsMod.highestTierAccountId(), a2.id);

  // 排序与切换活动号
  assert.equal(accountsMod.moveAccount(a2.id, -1).ok, true);
  assert.equal(accountsMod.listAccounts()[1].id, a2.id);
  assert.equal(accountsMod.setActive(a2.id).ok, true);
  assert.equal(accountsMod.activeAccountId(), a2.id);

  // 路由设置监听
  let seen = null;
  const off = accountsMod.onRouterSettings((s) => { seen = s; });
  accountsMod.setRouterSettings({ enabled: true, strategy: 'primary', seamless: false });
  off();
  assert.deepEqual(seen, { enabled: true, strategy: 'primary', seamless: false });

  // 删除活动号自动回落到首个号，最后一个不可删
  assert.equal(accountsMod.deleteAccount(a2.id).ok, true);
  assert.equal(accountsMod.deleteAccount(a1.id).ok, true);
  assert.ok(accountsMod.deleteAccount(accountsMod.activeAccountId()).error);
});

test('oauth：解析回调输入、Access Token 单飞缓存刷新与交互式回环回调入池', async () => {
  resetAll();

  assert.equal(oauthMod.parseAuthCodeInput('http://localhost:54321/oauth-callback?code=4/abc123456&state=st1').code, '4/abc123456');
  assert.equal(oauthMod.parseAuthCodeInput('code=4/xyz987654&state=st2').state, 'st2');
  assert.equal(oauthMod.parseAuthCodeInput('4/rawcode12345#st3').state, 'st3');
  assert.match(oauthMod.parseAuthCodeInput('http://localhost:9/oauth-callback?error=access_denied').error, /access_denied/);

  let tokenCalls = 0;
  oauthMod._setOAuthFetchForTest(async (url, init) => {
    const u = String(url);
    if (u.includes('oauth2.googleapis.com/token')) {
      tokenCalls++;
      const body = String(init?.body || '');
      if (body.includes('grant_type=authorization_code')) {
        return new Response(JSON.stringify({
          access_token: 'ya29.cb-access-1',
          refresh_token: '1//cb-refresh-1',
          expires_in: 3600,
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        access_token: `ya29.refreshed-${tokenCalls}`,
        expires_in: 3600,
      }), { status: 200 });
    }
    if (u.includes('userinfo')) {
      return new Response(JSON.stringify({ email: 'oauth-user@example.com' }), { status: 200 });
    }
    if (u.includes('loadCodeAssist')) {
      return new Response(JSON.stringify({
        cloudaicompanionProject: 'proj-oauth-1',
        paidTier: { id: 'g1-ultra-tier', name: 'Google AI Ultra' },
      }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  });

  // 1) 回环 OAuth 登录流程
  const started = await oauthMod.startOAuthLogin({ label: '测试OAuth号' });
  assert.equal(started.ok, true);
  assert.ok(started.flowId);
  const authUrl = new URL(started.url);
  const state = authUrl.searchParams.get('state');
  const cbRes = await fetch(`${started.redirectUri}?code=4/mock-auth-code-999&state=${encodeURIComponent(state)}`);
  assert.equal(cbRes.status, 200);
  const html = await cbRes.text();
  assert.match(html, /Antigravity 账号已连接/);

  const st = oauthMod.getOAuthStatus(started.flowId);
  assert.equal(st.status, 'done');
  assert.equal(st.account.email, 'oauth-user@example.com');
  assert.equal(st.account.effectivePlan, 'ultra');

  // 2) 并发 getAccessToken 走内存缓存，不重复刷新；失效后并发只打一次单飞刷新
  const id = st.account.id;
  const t1 = await oauthMod.getAccessToken(id);
  assert.equal(t1.token, 'ya29.cb-access-1');
  oauthMod.invalidateAccessToken(id);
  const callsBefore = tokenCalls;
  const [r1, r2] = await Promise.all([oauthMod.getAccessToken(id), oauthMod.getAccessToken(id)]);
  assert.equal(r1.token, r2.token);
  assert.equal(tokenCalls, callsBefore + 1);
});

test('OAuth 客户端没配置（无环境变量、无 overlay 钩子）：手动 Refresh Token 明确拒绝，添加账号自动切换为本机 agy 托管槽位模式', async () => {
  resetAll();
  const saved = [process.env.AGY_OAUTH_CLIENT_ID, process.env.AGY_OAUTH_CLIENT_SECRET];
  delete process.env.AGY_OAUTH_CLIENT_ID;
  delete process.env.AGY_OAUTH_CLIENT_SECRET;

  const spawnCalls = [];
  let captureSeq = 0;
  let forceUnauth = false;
  let nearExpiryOnce = false;

  slotsMod._setSlotSpawnForTest((args, opts) => {
    const proc = new EventEmitter();
    proc.pid = 90000 + spawnCalls.length;
    proc.exitCode = null;
    proc.stdin = new PassThrough();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.kill = () => {
      if (proc.exitCode === null) {
        proc.exitCode = 0;
        proc.emit('close', 0, null);
      }
    };
    spawnCalls.push({ args, env: opts.env });

    if (args.includes('--login')) {
      setTimeout(() => {
        proc.stdout.write(
          'Open this link in a browser to log in with Google:\n\n'
          + '  https://accounts.google.com/o/oauth2/auth?client_id=mock&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=st-cli\n\n'
          + 'Then paste the authorization code, or the full URL of the page you land on, and press Enter:\n',
        );
      }, 5);
      let received = '';
      proc.stdin.on('data', (d) => {
        received += String(d);
        if (received.includes('\n')) {
          const line = received.trim();
          const marker = path.join(opts.env.USERPROFILE, 'slot-token-marker.txt');
          writeFileSync(marker, line, 'utf8');
          proc.exitCode = line.includes('bad-code') ? 1 : 0;
          if (proc.exitCode !== 0) proc.stderr.write('invalid authorization code\n');
          proc.emit('close', proc.exitCode, null);
        }
      });
    } else {
      const epIdx = args.indexOf('--cloud_code_endpoint');
      const endpoint = epIdx >= 0 ? args[epIdx + 1] : '';
      let buf = '';
      proc.stdin.on('data', (d) => {
        buf += String(d);
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const raw = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!raw) continue;
          const msg = JSON.parse(raw);
          if (msg.method === 'initialize') {
            proc.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\n');
          } else if (msg.method === 'session/list') {
            if (forceUnauth) {
              proc.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'Authentication required' } }) + '\n');
            } else {
              captureSeq += 1;
              const markerPath = path.join(opts.env.USERPROFILE, 'slot-token-marker.txt');
              const tag = existsSync(markerPath) ? readFileSync(markerPath, 'utf8') : 'unknown';
              const tok = `ya29.slot-${tag}-${captureSeq}`;
              fetch(`${endpoint}/v1internal:loadCodeAssist`, {
                method: 'POST',
                headers: {
                  authorization: `Bearer ${tok}`,
                  'user-agent': 'antigravity/cli/1.5.13 (aidev_client; os_type=windows; arch=amd64; auth_method=consumer)',
                  'content-type': 'application/json',
                },
                body: '{}',
              }).catch(() => {});
            }
          }
        }
      });
    }
    return proc;
  });

  slotsMod._setSlotFetchForTest(async (url) => {
    const u = String(url);
    if (u.includes('tokeninfo')) {
      if (nearExpiryOnce) {
        nearExpiryOnce = false;
        return new Response(JSON.stringify({ expires_in: '1' }), { status: 200 });
      }
      return new Response(JSON.stringify({ expires_in: '3500' }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  });

  oauthMod._setOAuthFetchForTest(async (url, init) => {
    const u = String(url);
    const auth = String(init?.headers?.authorization || '');
    if (u.includes('userinfo')) {
      const email = auth.includes('code-2') ? 'slot-two@example.com' : 'slot-one@example.com';
      return new Response(JSON.stringify({ email }), { status: 200 });
    }
    if (u.includes('loadCodeAssist')) {
      const isTwo = auth.includes('code-2');
      return new Response(JSON.stringify({
        cloudaicompanionProject: isTwo ? 'proj-slot-2' : 'proj-slot-1',
        paidTier: isTwo ? { id: 'g1-ultra-tier', name: 'Google AI Ultra' } : { id: 'g1-pro-tier', name: 'Google AI Pro' },
      }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  });

  try {
    assert.equal(oauthMod.oauthClientConfigured(), false);
    assert.equal(oauthMod.poolAuthMode(), 'cli');
    await assert.rejects(oauthMod.exchangeRefreshToken('1//rt-x'), (e) => e.message === oauthMod.OAUTH_NOT_CONFIGURED);

    // 1) 启动本机 agy 托管登录，验证 SSH_CONNECTION 与独立目录隔离
    const started = await oauthMod.startOAuthLogin({ label: '槽位一号' });
    assert.equal(started.ok, true);
    assert.equal(started.mode, 'cli');
    assert.match(started.flowId, /^as-/);
    assert.match(started.url, /^https:\/\/accounts\.google\.com\/o\/oauth2\/auth\?/);
    const loginEnv = spawnCalls[0].env;
    assert.ok(loginEnv.SSH_CONNECTION, '必须注入 SSH_CONNECTION 避开系统钥匙串');
    assert.equal(loginEnv.USERPROFILE, loginEnv.HOME);
    assert.equal(loginEnv.AGY_HOME_DIR, undefined);

    // 2) 提交授权码 → 抓取令牌 → 入池为 source:'slot' 且归档槽位目录
    const fin = await oauthMod.finishOAuthLogin(started.flowId, '4/code-1');
    assert.equal(fin.ok, true);
    assert.equal(fin.account.source, 'slot');
    assert.equal(fin.account.hasToken, true);
    assert.equal(fin.account.email, 'slot-one@example.com');
    assert.equal(fin.account.effectivePlan, 'pro');
    assert.equal(accountsMod.hasNonLocalAccounts(), true);
    assert.equal(slotsMod.hasSlotDir(fin.id), true);

    // 3) 缓存命中不重复拉进程；失效后触发近过期自动二次抓取
    const beforeCap = captureSeq;
    const cachedTok = await oauthMod.getAccessToken(fin.id);
    assert.equal(cachedTok.source, 'slot');
    assert.equal(cachedTok.token, 'ya29.slot-4/code-1-1');
    assert.equal(captureSeq, beforeCap);

    nearExpiryOnce = true;
    oauthMod.invalidateAccessToken(fin.id);
    const [r1, r2] = await Promise.all([oauthMod.getAccessToken(fin.id), oauthMod.getAccessToken(fin.id)]);
    assert.equal(r1.token, r2.token);
    assert.equal(captureSeq, beforeCap + 2, '近过期令牌应自动重抓一次');

    // 4) 第二个槽位号入池 + upstream 429 无缝切号
    const s2 = await oauthMod.startOAuthLogin({ label: '槽位二号' });
    const fin2 = await oauthMod.finishOAuthLogin(s2.flowId, '4/code-2');
    assert.equal(fin2.ok, true);
    assert.equal(fin2.account.email, 'slot-two@example.com');
    assert.equal(fin2.account.effectivePlan, 'ultra');

    accountsMod.deleteAccount(accountsMod.localAccountId());
    accountsMod.setActive(fin.id);
    accountsMod.setRouterSettings({ enabled: true, strategy: 'fill', seamless: true });
    quotaMod._setQuotaFetchForTest(async () => new Response(JSON.stringify({ groups: [] }), { status: 200 }));

    const upstreamHits = [];
    upstreamMod._setUpstreamFetchForTest(async (url, init) => {
      const auth = init?.headers?.authorization || '';
      const body = init?.body ? JSON.parse(Buffer.from(init.body).toString('utf8')) : {};
      upstreamHits.push({ auth, project: body.project || '' });
      if (auth.includes('code-1')) {
        return new Response(JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'QUOTA_EXHAUSTED' } }), { status: 429 });
      }
      return new Response('data: {"response":{"candidates":[{"content":{"parts":[{"text":"slot-ok"}]}}]}}\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });

    const base = await upstreamMod.ensureAgyUpstream();
    const res = await fetch(`${base}/v1internal:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer host-ignored' },
      body: JSON.stringify({ project: 'host-proj', model: 'gemini-4-neon', requestType: 'agent' }),
    });
    assert.equal(res.status, 200);
    assert.match(await res.text(), /slot-ok/);
    assert.equal(upstreamHits.length, 2);
    assert.equal(upstreamHits[0].project, 'proj-slot-1');
    assert.equal(upstreamHits[1].project, 'proj-slot-2');
    assert.equal(accountsMod.activeAccountId(), fin2.id);

    // 5) 槽位凭据失效（-32000）应快速报 invalid_grant
    forceUnauth = true;
    oauthMod.invalidateAccessToken(fin.id);
    const badTok = await oauthMod.getAccessToken(fin.id);
    assert.equal(badTok.token, '');
    assert.equal(badTok.code, 'invalid_grant');

    // 6) 删除槽位目录
    assert.equal(slotsMod.deleteSlotDir(fin.id), true);
    assert.equal(slotsMod.hasSlotDir(fin.id), false);
  } finally {
    [process.env.AGY_OAUTH_CLIENT_ID, process.env.AGY_OAUTH_CLIENT_SECRET] = saved;
    slotsMod._resetSlotsForTest();
  }
  assert.equal(oauthMod.oauthClientConfigured(), true);
  assert.equal(oauthMod.poolAuthMode(), 'oauth');
});

test('quota：CCPA 直查携带完整 AGY User-Agent、4 桶归一化、过期清零与本地回落', async () => {
  resetAll();
  const a1 = accountsMod.addAccount({
    label: 'OAuth号',
    refreshToken: '1//rt-quota',
    email: 'q@example.com',
    project: 'proj-q',
  });

  oauthMod._setOAuthFetchForTest(async (url) => {
    if (String(url).includes('oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'ya29.q-tok', expires_in: 3600 }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
  });

  let seenUa = '';
  let seenBody = null;
  const futureIso = new Date(Date.now() + 3600_000).toISOString();
  const pastIso = new Date(Date.now() - 60_000).toISOString();

  quotaMod._setQuotaFetchForTest(async (url, init) => {
    seenUa = init?.headers?.['user-agent'] || '';
    seenBody = JSON.parse(init?.body || '{}');
    return new Response(JSON.stringify({
      groups: [
        {
          displayName: 'Gemini Models',
          buckets: [
            { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.4, resetTime: futureIso },
            { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.1, resetTime: pastIso },
          ],
        },
        {
          displayName: 'Claude and GPT models',
          buckets: [
            { bucketId: '3p-5h', window: '5h', remainingFraction: 0.85, resetTime: futureIso },
            { bucketId: '3p-weekly', window: 'weekly', resetTime: futureIso },
          ],
        },
      ],
    }), { status: 200 });
  });

  const q = await quotaMod.fetchAccountQuota(a1.id, { force: true });
  assert.match(seenUa, /^antigravity\/cli\//i);
  assert.equal(seenBody.project, 'proj-q');
  assert.equal(q.gemini_5h.usedPct, 60);
  // 已过重置点的桶应归零
  assert.equal(q.gemini_weekly.usedPct, 0);
  assert.equal(q.tp_5h.usedPct, 15);
  assert.equal(q.tp_weekly.usedPct, 0);

  assert.equal(q.denied, undefined);
  // 没有权限、登录失效：以前读到的额度还带着，但要标明用不了，否则界面会把它当成还能用。之后超时、读缓存都不能把标记弄丢，读到新额度才撤
  const okFetch = async () => new Response(JSON.stringify({ groups: [{ displayName: 'Gemini', buckets: [{ bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.4, resetTime: futureIso }] }] }), { status: 200 });
  for (const status of [401, 403]) {
    quotaMod._setQuotaFetchForTest(async () => new Response('no', { status }));
    const no = await quotaMod.fetchAccountQuota(a1.id, { force: true });
    assert.equal(no.denied, true, String(status)); assert.equal(no.gemini_5h.usedPct, 60);
    quotaMod._setQuotaFetchForTest(async () => { throw new Error('timeout'); });
    const late = await quotaMod.fetchAccountQuota(a1.id, { force: true }); assert.equal(late.denied, true, '超时之后还在'); assert.equal(late.error, no.error, '原因也还是那一个');
    assert.equal((await quotaMod.fetchAccountQuota(a1.id)).denied, true, '读缓存也在');
    quotaMod._setQuotaFetchForTest(okFetch);
    assert.equal((await quotaMod.fetchAccountQuota(a1.id, { force: true })).denied, undefined, '读到新额度就撤');
  }

  // 本地账号在未捕获 host token 时走 fallbackFn
  const localId = accountsMod.localAccountId();
  const localQ = await quotaMod.fetchAccountQuota(localId, {
    force: true,
    fallbackFn: async () => ({
      buckets: [{ id: 'gemini-5h', group: 'Gemini', window: '5h', usedPct: 22, resetAt: Date.now() + 3600_000 }],
      at: Date.now(),
      error: null,
    }),
  });
  assert.equal(localQ.gemini_5h.usedPct, 22);

  // 本机账号的令牌是截来的，闲置后过期会 401：不算登录失效，去问宿主进程；宿主也答不出就留着旧数据
  oauthMod.noteHostAuth({ authHeader: 'Bearer ya29.stale-host' });
  let direct = 0, asked = 0;
  quotaMod._setQuotaFetchForTest(async () => { direct++; return new Response('expired', { status: 401 }); });
  const viaHost = await quotaMod.fetchAccountQuota(localId, { force: true, fallbackFn: async () => { asked++; return { buckets: [{ id: 'gemini-5h', group: 'Gemini', window: '5h', usedPct: 31, resetAt: Date.now() + 3600_000 }], at: Date.now(), error: null }; } });
  assert.ok(direct > 0, '先直查过'); assert.deepEqual([asked, viaHost.denied, viaHost.gemini_5h.usedPct], [1, undefined, 31]);
  const quiet = await quotaMod.fetchAccountQuota(localId, { force: true, fallbackFn: async () => ({ buckets: null, error: 'unavailable' }) });
  assert.deepEqual([quiet.denied, quiet.stale, quiet.gemini_5h.usedPct], [undefined, true, 31]);
  assert.equal((await quotaMod.fetchAccountQuota(localId, { force: true })).denied, undefined, '没有宿主可问也不标');
});

test('router：Gemini 与 Claude/GPT 双分组正交、smart 并发分号、checkpoint 跟随与 continuation 不软切', async () => {
  resetAll();
  const a1 = accountsMod.addAccount({ label: '号A', refreshToken: '1//a', email: 'a@example.com' }).id;
  const a2 = accountsMod.addAccount({ label: '号B', refreshToken: '1//b', email: 'b@example.com' }).id;
  // 删除初始 local 号让测试只剩 A/B
  accountsMod.deleteAccount(accountsMod.localAccountId());
  accountsMod.setActive(a1);
  accountsMod.setRouterSettings({ enabled: true, strategy: 'smart', seamless: true });

  const future = new Date(Date.now() + 4 * 3600_000).toISOString();
  // 号A 的 Gemini 5h 跑满 100%，但 Claude/GPT 仅用 10%；号B 两个分组都用 30%
  quotaMod.noteQuotaFromUpstream(a1, {
    groups: [
      { displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-5h', window: '5h', remainingFraction: 0, resetTime: future }] },
      { displayName: 'Claude and GPT models', buckets: [{ bucketId: '3p-5h', window: '5h', remainingFraction: 0.9, resetTime: future }] },
    ],
  });
  quotaMod.noteQuotaFromUpstream(a2, {
    groups: [
      { displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.7, resetTime: future }] },
      { displayName: 'Claude and GPT models', buckets: [{ bucketId: '3p-5h', window: '5h', remainingFraction: 0.7, resetTime: future }] },
    ],
  });

  // 正交性：号A 仅阻断 gemini，不阻断 claude
  assert.ok(routerMod.accountBlock(a1, 'gemini-2.5-pro'));
  assert.equal(routerMod.accountBlock(a1, 'claude-opus-4-6'), null);

  // 会话 1 用 claude 应选余量更足的号A；checkpoint 靠 innerSid 跟随同号
  const p1 = await routerMod.pickForRequest({ sid: '11111111-1111-1111-1111-111111111111', innerSid: 'inner-1', model: 'claude-opus-4-6' });
  assert.equal(p1.accountId, a1);
  routerMod.dispatchBegin(p1.task);

  const ck = await routerMod.pickForRequest({ sid: '', innerSid: 'inner-1', model: 'claude-opus-4-6', requestType: 'checkpoint' });
  assert.equal(ck.accountId, a1);

  // 并发会话 2 用 claude 时，因号A 已有在跑任务，应分流到号B
  const p2 = await routerMod.pickForRequest({ sid: '22222222-2222-2222-2222-222222222222', model: 'claude-sonnet-4-6' });
  assert.equal(p2.accountId, a2);
  routerMod.dispatchEnd(p1.task, 500);

  // continuation_token 即使号A 临近软上限 99% 也不主动软切
  quotaMod.noteQuotaFromUpstream(a1, {
    groups: [
      { displayName: 'Claude and GPT models', buckets: [{ bucketId: '3p-5h', window: '5h', remainingFraction: 0.01, resetTime: future }] },
    ],
  });
  const pCont = await routerMod.pickForRequest({
    sid: '11111111-1111-1111-1111-111111111111',
    model: 'claude-opus-4-6',
    hasContinuation: true,
  });
  assert.equal(pCont.accountId, a1);

  // primary 策略下：切到备号后，一旦首选号恢复可用，下一轮边界回首选号
  accountsMod.setRouterSettings({ enabled: true, strategy: 'primary', seamless: true });
  accountsMod.setActive(a2);
  quotaMod.noteQuotaFromUpstream(a1, {
    groups: [
      { displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.8, resetTime: future }] },
    ],
  });
  const back = await routerMod.pickForRequest({
    sid: '33333333-3333-3333-3333-333333333333',
    model: 'gemini-3-pro',
    isPrimaryTurnStart: true,
  });
  assert.equal(back.accountId, a1);
  assert.equal(back.entry?.reason, 'primary_back');
});

test('冻结：激活号被冻就换走、最后一个不许冻、路由（含退路）不选它、绑在它上面的会话下一个请求换走', async () => {
  resetAll();
  const a1 = accountsMod.addAccount({ label: '号A', refreshToken: '1//fa', email: 'fa@example.com', tierName: 'Google AI Ultra' }).id;
  const a2 = accountsMod.addAccount({ label: '号B', refreshToken: '1//fb', email: 'fb@example.com' }).id;
  accountsMod.deleteAccount(accountsMod.localAccountId());
  accountsMod.setActive(a1);
  accountsMod.setRouterSettings({ enabled: true, strategy: 'smart', seamless: false });

  const sid = '44444444-4444-4444-4444-444444444444';
  const first = await routerMod.pickForRequest({ sid, model: 'gemini-3-pro' });
  routerMod.dispatchBegin(first.task);
  assert.equal(first.accountId, a1);

  const fz = accountsMod.setFreeze(a1, { frozen: true, forMs: 3600_000 });
  assert.equal(fz.ok, true);
  assert.equal(fz.switchedTo, a2, '冻的是激活号：换到没冻结的号');
  assert.equal(accountsMod.activeAccountId(), a2);
  const view = accountsMod.listAccounts().find((a) => a.id === a1);
  assert.equal(view.frozen, true);
  assert.ok(view.frozenUntil > Date.now());
  assert.equal(accountsMod.setActive(a1).error, '该账号已冻结，请先解冻，再切换');
  assert.equal(accountsMod.setFreeze(a2, { frozen: true }).error, '至少保留一个未冻结的账号');
  assert.equal(accountsMod.deleteAccount(a2).error, '删除后账号池中将只剩已冻结的账号，请先解冻一个账号');
  assert.equal(accountsMod.highestTierAccountId(), a2, '拉模型目录也不借冻结的高档号');

  // 段中、没开无缝换号：照样换走，记一条从冻结号换走的分派
  const moved = await routerMod.pickForRequest({ sid, model: 'gemini-3-pro' });
  assert.equal(moved.accountId, a2);
  assert.equal(moved.entry?.reason, 'frozen');
  assert.equal(moved.entry?.from, a1);

  // 号B 用满了也不退回冻结的号A
  const future = new Date(Date.now() + 4 * 3600_000).toISOString();
  quotaMod.noteQuotaFromUpstream(a2, { groups: [{ displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-5h', window: '5h', remainingFraction: 0, resetTime: future }] }] });
  const full = await routerMod.pickForRequest({ sid: '55555555-5555-5555-5555-555555555555', model: 'gemini-3-pro' });
  assert.notEqual(full.accountId, a1);
  accountsMod.setRouterSettings({ enabled: true, strategy: 'fill', seamless: true });
  assert.equal((await routerMod.pickForRequest({ model: 'gemini-3-pro' })).accountId, a2);

  // 解冻后又能选到；到点自动解冻（落盘的过期记录读回来当没冻结）
  accountsMod.setFreeze(a1, { frozen: false });
  assert.equal(accountsMod.listAccounts().find((a) => a.id === a1).frozen, false);
  assert.equal(accountsMod.setActive(a1).ok, true);
});

test('upstream：路径前缀鉴权、Authorization/project 改写、429 无缝原地换号重发与 fetchAvailableModels 高档优先', async () => {
  resetAll();
  const a1 = accountsMod.addAccount({
    label: '主号Pro',
    refreshToken: '1//rt-a1',
    email: 'a1@example.com',
    project: 'proj-a1',
    tierId: 'g1-pro-tier',
    tierName: 'Google AI Pro',
  }).id;
  const a2 = accountsMod.addAccount({
    label: '备号Ultra',
    refreshToken: '1//rt-a2',
    email: 'a2@example.com',
    project: 'proj-a2',
    tierId: 'g1-ultra-tier',
    tierName: 'Google AI Ultra',
  }).id;
  accountsMod.deleteAccount(accountsMod.localAccountId());
  accountsMod.setActive(a1);
  accountsMod.setRouterSettings({ enabled: true, strategy: 'fill', seamless: true });

  oauthMod._setOAuthFetchForTest(async (url, init) => {
    const body = String(init?.body || '');
    if (body.includes('rt-a1')) return new Response(JSON.stringify({ access_token: 'tok-a1', expires_in: 3600 }), { status: 200 });
    if (body.includes('rt-a2')) return new Response(JSON.stringify({ access_token: 'tok-a2', expires_in: 3600 }), { status: 200 });
    return new Response('{}', { status: 400 });
  });
  // 额度查询 mock 为空数组即可避免外网请求
  quotaMod._setQuotaFetchForTest(async () => new Response(JSON.stringify({ groups: [] }), { status: 200 }));

  const seenCalls = [];
  upstreamMod._setUpstreamFetchForTest(async (url, init) => {
    const u = String(url);
    const auth = init?.headers?.authorization || '';
    const json = init?.body ? JSON.parse(Buffer.from(init.body).toString('utf8')) : {};
    seenCalls.push({ path: new URL(u).pathname, auth, project: json.project || '' });

    if (u.includes('fetchAvailableModels')) {
      return new Response(JSON.stringify({ models: ['ultra-model'] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.includes('streamGenerateContent') && auth === 'Bearer tok-a1') {
      return new Response(JSON.stringify({
        error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'QUOTA_EXHAUSTED', details: [{ metadata: { quotaResetDelay: '2h30m' } }] },
      }), { status: 429, headers: { 'content-type': 'application/json' } });
    }
    if (u.includes('streamGenerateContent') && auth === 'Bearer tok-a2') {
      const sse = 'data: {"response":{"candidates":[{"content":{"parts":[{"text":"ok"}]}}],"usageMetadata":{"totalTokenCount":123}}}\n\n';
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    return new Response('{}', { status: 200 });
  });

  const base = await upstreamMod.ensureAgyUpstream();
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]+$/);

  // 错误前缀必须 404
  const bad = await fetch(base.replace(/\/[^/]+$/, '/wrong-key') + '/v1internal:fetchAvailableModels', { method: 'POST' });
  assert.equal(bad.status, 404);

  // fetchAvailableModels 应优先用高档 Ultra 号 (a2)
  const modelsRes = await fetch(`${base}/v1internal:fetchAvailableModels`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer host-dummy' },
    body: JSON.stringify({ project: 'host-proj' }),
  });
  assert.equal(modelsRes.status, 200);
  assert.equal(seenCalls[0].auth, 'Bearer tok-a2');
  assert.equal(seenCalls[0].project, 'proj-a2');

  // streamGenerateContent：先走主号 a1 撞 429 → 代理原地切到备号 a2 并重发 → 调用方直接拿到 200 SSE
  const switches = [];
  const onSw = (ev) => switches.push(ev);
  upstreamMod.agyUpstreamEvents.on('switch', onSw);
  try {
    const streamRes = await fetch(`${base}/v1internal:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer host-dummy' },
      body: JSON.stringify({
        project: 'host-proj',
        model: 'claude-opus-4-6',
        requestType: 'agent',
        requestId: 'agent/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/1/req1',
        request: { sessionId: 'inner-x' },
      }),
    });
    assert.equal(streamRes.status, 200);
    const bodyText = await streamRes.text();
    assert.match(bodyText, /"text":"ok"/);
  } finally {
    upstreamMod.agyUpstreamEvents.off('switch', onSw);
  }

  assert.equal(switches.length, 1);
  assert.equal(switches[0].from, a1);
  assert.equal(switches[0].to, a2);
  assert.equal(accountsMod.activeAccountId(), a2);
  assert.equal(seenCalls[1].auth, 'Bearer tok-a1');
  assert.equal(seenCalls[1].project, 'proj-a1');
  assert.equal(seenCalls[2].auth, 'Bearer tok-a2');
  assert.equal(seenCalls[2].project, 'proj-a2');
});

test('自动档以实测额度为准：有 5h 桶不是 free、只有周桶是 free；429 补出来的桶不算；手动档优先；档位对不上就复查订阅档', async () => {
  resetAll();
  const up = accountsMod.addAccount({
    label: '刚升级', refreshToken: '1//rt-up-1', email: 'up@example.com', project: 'proj-up',
    tierId: 'free-tier', tierName: 'Antigravity Starter Quota',
  }).id;
  const down = accountsMod.addAccount({
    label: '试用到期', refreshToken: '1//rt-down-1', email: 'down@example.com', project: 'proj-down',
    tierId: 'g1-pro-tier', tierName: 'Google AI Pro',
  }).id;
  const ultra = accountsMod.addAccount({
    label: 'Ultra', refreshToken: '1//rt-ultra-1', email: 'u@example.com', project: 'proj-u',
    tierId: 'g1-ultra-tier', tierName: 'Google AI Ultra',
  }).id;
  const plan = (id) => accountsMod.listAccounts().find((a) => a.id === id).effectivePlan;
  assert.equal(plan(up), 'free');

  const paid = [
    { id: 'gemini-weekly', group: 'Gemini', window: 'weekly', usedPct: 1 },
    { id: 'gemini-5h', group: 'Gemini', window: '5h', usedPct: 0 },
  ];
  const freeOnly = [{ id: 'gemini-weekly', group: 'Gemini', window: 'weekly', usedPct: 3 }];
  quotaMod.noteQuotaBuckets(up, paid);
  quotaMod.noteQuotaBuckets(down, freeOnly);
  quotaMod.noteQuotaBuckets(ultra, paid);
  assert.equal(plan(up), 'pro');
  assert.equal(plan(down), 'free');
  assert.equal(plan(ultra), 'ultra');
  assert.equal(quotaMod.accountQuotaSnapshot(up).plan, 'pro');

  // free 号撞 429 时补出来的 5h 桶不当付费证据
  quotaMod.markBucketExhausted(down, 'gemini');
  assert.equal(quotaMod.accountQuotaSnapshot(down).gemini_5h.usedPct, 100);
  assert.equal(plan(down), 'free');

  // 手动选的档照旧优先
  accountsMod.updateAccount(down, { plan: 'pro' });
  assert.equal(plan(down), 'pro');
  accountsMod.updateAccount(down, { plan: '' });
  assert.equal(plan(down), 'free');

  // 额度推出来的档与订阅档名对不上 → 复查 loadCodeAssist，订阅档名更新
  resetAll();
  const acc = accountsMod.addAccount({
    label: '刚升级2', refreshToken: '1//rt-up-2', email: 'up2@example.com', project: 'proj-up2',
    tierId: 'free-tier', tierName: 'Antigravity Starter Quota',
  }).id;
  let lcaCalls = 0;
  oauthMod._setOAuthFetchForTest(async (url) => {
    const u = String(url);
    if (u.includes('oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'tok-up2', expires_in: 3600 }), { status: 200 });
    if (u.includes('userinfo')) return new Response(JSON.stringify({ email: 'up2@example.com' }), { status: 200 });
    if (u.includes('loadCodeAssist')) {
      lcaCalls++;
      return new Response(JSON.stringify({ cloudaicompanionProject: 'proj-up2', paidTier: { id: 'g1-pro-tier', name: 'Google AI Pro' } }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  });
  quotaMod._setProfileRefreshForTest(true);
  quotaMod.noteQuotaBuckets(acc, paid);
  for (let i = 0; i < 50 && !accountsMod.getAccountInternal(acc).tierName.includes('Pro'); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(lcaCalls, 1);
  assert.equal(accountsMod.getAccountInternal(acc).tierId, 'g1-pro-tier');
  assert.equal(accountsMod.listAccounts().find((a) => a.id === acc).autoPlan, 'pro');
  // 10 分钟内不重复查
  quotaMod.noteQuotaBuckets(acc, paid);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(lcaCalls, 1);
});

test('本机登录换人（桌面版 agy 换号）：默认账号换新邮箱、旧档位与额度作废、进程早于登录写入才重启；换号未重启期间宿主回写被挡住', async () => {
  resetAll();
  const hostMod = await import('./host-login.mjs');
  hostMod._resetHostLoginForTest();
  try {
    const lid = accountsMod.localAccountId();
    accountsMod.noteAccountMeta(lid, { email: 'old@example.com', project: 'proj-old', tierId: 'g1-ultra-tier', tierName: 'Google AI Ultra' });
    quotaMod.noteQuotaBuckets(lid, [{ id: 'gemini-5h', group: 'Gemini', window: '5h', usedPct: 5 }]);
    assert.equal(accountsMod.effectivePlan(accountsMod.getAccountInternal(lid)), 'ultra');

    let startedAt = 1000;
    hostMod.setHostLoginClientInfo(() => ({ startedAt, borrowed: false }));
    let peek = { email: 'old@example.com', writtenAt: 500, store: 'keyring' };
    hostMod._setHostLoginPeekForTest(async () => peek);
    const events = [];
    hostMod.onHostLoginChanged((ev) => events.push(ev));

    // 没换人：什么都不动
    assert.deepEqual(await hostMod.checkHostLogin({ force: true }), { email: 'old@example.com', changed: false, restart: false });
    assert.equal(events.length, 0);

    // 桌面版在进程起来之后换了号
    peek = { email: 'new@example.com', writtenAt: 2000, store: 'keyring' };
    const r = await hostMod.checkHostLogin({ force: true });
    assert.equal(r.changed, true);
    assert.equal(r.restart, true);
    assert.deepEqual(events.map((e) => [e.previous, e.email, e.restart]), [['old@example.com', 'new@example.com', true]]);
    const acct = accountsMod.getAccountInternal(lid);
    assert.equal(acct.email, 'new@example.com');
    assert.equal(acct.tierName, '');
    assert.equal(acct.project, '');
    assert.equal(accountsMod.effectivePlan(acct), '');
    assert.equal(quotaMod.accountQuotaSnapshot(lid).buckets.length, 0);
    assert.equal(hostMod.hostLoginEmail(), 'new@example.com');

    // 进程还没重启：旧进程经代理报回来的身份与令牌不记
    assert.equal(hostMod.hostLoginStale(), true);
    oauthMod.noteHostAuth({ authHeader: 'Bearer old-tok', email: 'old@example.com', tierName: 'Google AI Ultra', project: 'proj-old' });
    assert.equal(oauthMod.getHostAuth().accessToken, '');
    assert.equal(accountsMod.getAccountInternal(lid).email, 'new@example.com');

    // 同一次登录写入只处理一次
    accountsMod.noteAccountMeta(lid, { email: 'old@example.com' });
    await hostMod.checkHostLogin({ force: true });
    assert.equal(events.length, 1);

    // 进程重启后：闸门打开，新进程报的身份照常记
    startedAt = 3000;
    assert.equal(hostMod.hostLoginStale(), false);
    oauthMod.noteHostAuth({ authHeader: 'Bearer new-tok', email: 'new@example.com', tierId: 'free-tier', tierName: 'Antigravity Starter Quota', project: 'proj-new' });
    assert.equal(oauthMod.getHostAuth().accessToken, 'new-tok');
    assert.equal(accountsMod.getAccountInternal(lid).tierId, 'free-tier');

    // bridge 重启后才发现换过号（进程已经是新号）：只换身份，不重启
    peek = { email: 'third@example.com', writtenAt: 2500, store: 'keyring' };
    const r2 = await hostMod.checkHostLogin({ force: true });
    assert.equal(r2.changed, true);
    assert.equal(r2.restart, false);
    assert.equal(hostMod.hostLoginStale(), false);

    // 借号模式不管本机登录
    hostMod.setHostLoginClientInfo(() => ({ startedAt: 1, borrowed: true }));
    peek = { email: 'fourth@example.com', writtenAt: 9000, store: 'file' };
    assert.equal(await hostMod.checkHostLogin({ force: true }), null);
    assert.equal(accountsMod.getAccountInternal(lid).email, 'third@example.com');

    // 启动那次主进程还没起来，借没借号、几点起的都问不出来：只看登没登录，不改账号、不发换号
    hostMod.setHostLoginClientInfo(() => null);
    const n = events.length;
    assert.equal(await hostMod.checkHostLogin({ force: true, look: true }), null);
    assert.equal(accountsMod.getAccountInternal(lid).email, 'third@example.com');
    assert.equal(events.length, n);
    assert.equal(hostMod.hostSignedIn(), true);
    // 它还没回来就有人要正式查：接着查，不拿这次的空结果交差
    hostMod.setHostLoginClientInfo(() => ({ startedAt: 1, borrowed: false }));
    const [, real] = await Promise.all([hostMod.checkHostLogin({ force: true, look: true }), hostMod.checkHostLogin({ force: true })]);
    assert.equal(real.changed, true);
    assert.equal(accountsMod.getAccountInternal(lid).email, 'fourth@example.com');
  } finally {
    hostMod._resetHostLoginForTest();
  }
});

test('upstream：推理请求迟迟不回响应头 → 换一池新连接重发一次；重发也卡住回 502 交回 agy，agy 断开不重发', async () => {
  resetAll();
  quotaMod._setQuotaFetchForTest(async () => new Response(JSON.stringify({ groups: [] }), { status: 200 }));
  upstreamMod._setStallMsForTest({ infer: 150, quick: 150 });
  let calls = 0;
  let hangAll = false;
  upstreamMod._setUpstreamFetchForTest((url, init) => {
    if (!String(url).includes('streamGenerateContent')) return Promise.resolve(new Response('{}', { status: 200 }));
    calls++;
    if (hangAll || calls === 1) {
      // 模拟发进一条已断却没回断开的连接：一直不回，直到被中断
      return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
    }
    return Promise.resolve(new Response('data: {"response":{"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}}\n\n', {
      status: 200, headers: { 'content-type': 'text/event-stream' },
    }));
  });
  const base = await upstreamMod.ensureAgyUpstream();
  const send = (signal) => fetch(`${base}/v1internal:streamGenerateContent?alt=sse`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer host-dummy' },
    body: JSON.stringify({ project: 'host-proj', model: 'gemini-4-neon', requestType: 'agent', requestId: 'agent/aaaaaaaa-0000-0000-0000-000000000001/1/r' }),
    signal,
  });

  // 第一次卡住 → 重发一次就拿到
  const ok = await send();
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /"text":"ok"/);
  assert.equal(calls, 2);

  // 两次都卡住 → 502，正文说明是没回应、不是连接失败
  calls = 0;
  hangAll = true;
  const t0 = Date.now();
  const bad = await send();
  assert.equal(bad.status, 502);
  assert.match((await bad.json()).error.message, /没有回应.*已换新连接重发一次/);
  assert.equal(calls, 2);
  assert.ok(Date.now() - t0 < 2000);

  // agy 自己断开：不算卡死、不重发
  calls = 0;
  const ctl = new AbortController();
  const p = send(ctl.signal).catch((e) => e);
  await new Promise((r) => setTimeout(r, 50));
  ctl.abort();
  await p;
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(calls, 1);
});

test('本机登没登录：凭据文件在就是；没有的看钥匙串最近一次的结果，走完引导的记号只在还没看过时拿来估', async () => {
  const hostMod = await import('./host-login.mjs'), dir = path.join(tmp, 'host-signed-in'), app = path.join(dir, '.gemini', 'antigravity-cli');
  const keep = Object.fromEntries(['AGY_HOME_DIR', 'AGY_APP_DATA_DIR', 'USERPROFILE', 'HOME', 'GEMINI_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS'].map((k) => [k, process.env[k]]));
  for (const k of Object.keys(keep)) delete process.env[k];
  process.env.USERPROFILE = process.env.HOME = dir;
  mkdirSync(app, { recursive: true });
  writeFileSync(path.join(app, 'jetski_state.pbtxt'), 'post_onboarding: {}\n');
  hostMod._resetHostLoginForTest();
  try {
    let peek = null;
    hostMod._setHostLoginPeekForTest(async () => peek);
    assert.equal(hostMod.hostSignedIn(), true, '还没看过：先按走完引导估');
    await hostMod.checkHostLogin({ force: true });
    assert.equal(hostMod.hostSignedIn(), true, '没读出来：不改口');
    if (process.platform === 'win32') {
      peek = { missing: true };
      await hostMod.checkHostLogin({ force: true });
      assert.equal(hostMod.hostSignedIn(), false, '钥匙串里没有：没登录，引导走完了也一样');
    }
    peek = { email: 'a@example.com', writtenAt: 1, store: 'keyring' };
    await hostMod.checkHostLogin({ force: true });
    assert.equal(hostMod.hostSignedIn(), true);
    // 隔离目录只认文件，没有钥匙串可看：不估
    hostMod._resetHostLoginForTest();
    process.env.AGY_HOME_DIR = dir;
    assert.equal(hostMod.hostSignedIn(), false);
    writeFileSync(path.join(app, 'antigravity-oauth-token'), '{}');
    assert.equal(hostMod.hostSignedIn(), true);
  } finally {
    hostMod._resetHostLoginForTest();
    for (const [k, v] of Object.entries(keep)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});
