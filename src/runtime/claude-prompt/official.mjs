// 官方正文：Claude Code 自己那段系统提示词的原文。SDK 没有读取它的接口，所以让同一份 CLI 对着本机临时端口跑一次，
// 从它发出的请求里取 system，拿到就中止；请求不出本机，用的是占位密钥和空的配置目录。
//
// 里面的记忆目录是临时的，存成占位符，用时换成真的。缓存在 runtime/prompt-presets/official.mjs。
import http from 'node:http';
import path from 'node:path';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { claudeCliOptions, claudeCliStatus } from '../claude-cli.mjs';
import { captureDirs, createOfficialCache } from '../prompt-presets/official.mjs';

export const MEMORY_DIR_TOKEN = '{{MEMORY_DIR}}';
const CAPTURE_MS = 45_000;
const dirs = captureDirs('bridge-prompt-');

const MEMORY_AT = /(persistent file-based memory at `)([^`]+)(`)/;
const IDENTITY = /^You are (?:Claude Code|a Claude agent)[^\n]*$/;

/** 把一次请求的 system 拆成 { fixed, text }：计费标识丢掉，身份句单列（它由 CLI 固定加入，改不了），其余是正文。 */
export function splitSystem(system) {
  const blocks = (Array.isArray(system) ? system : [{ text: String(system || '') }]).map((b) => String(b?.text || ''));
  let fixed = '';
  const body = [];
  for (const b of blocks) {
    if (/^x-anthropic-billing-header/.test(b)) continue;
    if (!fixed && IDENTITY.test(b.trim())) { fixed = b.trim(); continue; }
    body.push(b.trim());
  }
  return { fixed, text: body.filter(Boolean).join('\n\n').replace(MEMORY_AT, `$1${MEMORY_DIR_TOKEN}$3`) };
}

/** 跑一次 CLI，回它第一条对话请求的请求体。extra 并进 query 参数（测别的启动参数时用）。 */
export async function captureRequest({ model, extra = {}, env = {}, timeoutMs = CAPTURE_MS } = {}) {
  const dir = dirs.make();
  const abort = new AbortController();
  let done;
  const got = new Promise((r) => { done = r; });
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let body = null;
      if (req.method === 'POST' && /\/v1\/messages(?:\?|$)/.test(req.url || '')) {
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
      }
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end('{"type":"error","error":{"type":"invalid_request_error","message":"captured"}}');
      // 起会话时还有取标题、探额度之类的小请求，它们不带工具
      if (body && Array.isArray(body.tools) && body.tools.length > 0) done(body);
    });
  });
  const timer = setTimeout(() => done(null), timeoutMs);
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const base = {};
    // 只带系统运行需要的变量：登录态、代理、Claude Code 自己的开关都不带进去
    for (const [k, v] of Object.entries(process.env)) if (!/^(ANTHROPIC|CLAUDE|AWS|GOOGLE|VERTEX|BEDROCK|https?_proxy|all_proxy)/i.test(k)) base[k] = v;
    const run = query({
      prompt: 'hi',
      options: {
        ...claudeCliOptions(), model, cwd: dir, settingSources: [], persistSession: false, abortController: abort, maxTurns: 1,
        systemPrompt: { type: 'preset', preset: 'claude_code', snapshot: false },
        ...extra,
        env: { ...base, ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, ANTHROPIC_API_KEY: 'bridge-local-capture', CLAUDE_CONFIG_DIR: path.join(dir, 'config'), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', NO_PROXY: '127.0.0.1', ...env },
      },
    });
    (async () => { try { for await (const m of run) if (m.type === 'result') done(null); } catch { done(null); } })();
    return await got;
  } finally {
    clearTimeout(timer);
    abort.abort();
    server.closeAllConnections?.();
    server.close();
    dirs.drop(dir);
  }
}

/** 1M 上下文的写法和不带的是同一份正文 */
export const bareModel = (m) => String(m || '').replace(/\[1m\]$/i, '');

export const { cachedOfficial, anyOfficial, officialFor } = createOfficialCache({
  label: 'claude',
  version: () => claudeCliStatus().version || '',
  modelKey: bareModel,
  read: async ({ model, capture = captureRequest }) => splitSystem((await capture({ model }))?.system),
});
