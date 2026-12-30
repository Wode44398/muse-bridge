// start_session 的 mode（插件运行模式开子会话）与 files（附带文件全文放进第一条消息）。
// 单独一个进程：要起插件内核、登记一个运行模式。假的重放口代替真的 /api/chat（同 session-tools.test.mjs）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const ROOT = mkdtempSync(path.join(tmpdir(), 'stools-mode-'));
process.env.BRIDGE_DATA_ROOT = ROOT;
process.env.BRIDGE_PLUGINS_STATE = path.join(ROOT, 'plugins.json');
process.env.BRIDGE_PLUGINS_DIR = path.join(ROOT, 'plugins');
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const { kernel } = await import('../plugins/state.mjs');
const { installMixins } = await import('../plugins/host.mjs');
const { makeSessionsMcp } = await import('./session-tools.mjs');
const F = await import('../runtime/session-family.mjs');
const P = await import('../runtime/session-proposals.mjs');
const { setQueueReplayer } = await import('../runtime/claude-queue.mjs');
const { tryStartGen } = await import('../runtime/gen.mjs');
const S = await import('../runtime/claude-settings.mjs');
const { decodeText } = await import('../runtime/text-files.mjs');

installMixins();
kernel.provide('router', { on: () => () => {}, use: () => () => {}, prefix: () => () => {}, has: () => false });
const PLUGIN = 'mode-probe';
before(async () => {
  await kernel.start();
  await kernel.register({ id: PLUGIN, name: PLUGIN, source: 'local', dir: ROOT, pluginApi: 3, load: async () => ({ apply: (ctx) => {
    ctx.claude.mode('blank', { label: '空白', description: '只有记忆', launch: () => ({ systemPrompt: 'S' }) });
  } }) });
});
after(async () => {
  await kernel.stop();
  try { rmSync(ROOT, { recursive: true, force: true }); } catch {}
  // 同 plugins/api4.test.mjs：起过插件内核的测试在 Windows 上收尾后偶尔不退（活跃资源只剩标准输入输出），结果都已输出，直接退
  setTimeout(() => process.exit(process.exitCode || 0), 500).unref?.();
});

const PARENT = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const BG = '整体目标是按原作续写一部断更的小说：设定集和伏笔台账已经整理好，放在附带的文件里。这一块只负责精读给定的章节，提取人物、事件、设定细节和可疑的伏笔，每条都标出原文所在的章节与段落，关键台词原样摘录，不要自己补写剧情，也不要评价写得好不好。';
const SHAPE = `mode:${PLUGIN}/blank`;

let replays = [], n = 0, ctx, gen;
setQueueReplayer(async (rq) => {
  replays.push(rq);
  const sid = rq.body.sessionId || rq.family.newSessionId;
  tryStartGen('k' + n, { sessionId: sid, done: false, events: [], subscribers: new Set(), family: rq.family });
  return { status: 200, res: { writableEnded: false, chunks: [] } };
});
function setup() {
  n++;
  P._resetProposals(); F._resetFamily(); S._resetClaudeSettingsCache();
  replays = [];
  const dir = mkdtempSync(path.join(tmpdir(), 'stools-mode-ws-'));
  ctx = { kind: 'admin', key: 'k' + n, shell: true, dataDir: dir, cwd: dir, claudeProjects: path.join(dir, 'claude-projects.json'), configDir: null };
  F.rememberReplay(ctx, { headers: { authorization: 'Bearer t' }, url: '/api/chat', body: {} });
  gen = { sessionId: PARENT, userText: '开个空白会话精读第一卷', events: [], subscribers: new Set(), done: false, abort: new AbortController(), family: null };
  return makeSessionsMcp({ getGen: () => gen, ctx, lastUserUuidFor: () => null });
}
const call = (srv, args) => srv.instance._registeredTools.start_session.handler(args, { _meta: { 'claudecode/toolUseId': 'toolu_' + Math.random().toString(16).slice(2, 10) }, signal: gen.abort.signal });
const text = (r) => r.content[0].text;

test('说明里列出可选的运行模式、有 mode 参数；files 参数常在', () => {
  const srv = setup();
  const t = srv.instance._registeredTools.start_session;
  const shape = t.inputSchema.shape || t.inputSchema.def?.shape || {};
  assert.ok('mode' in shape && 'files' in shape, Object.keys(shape).join(','));
  // 参数怎么填只写在参数自己的 describe 里（正文常驻、有长度上限），运行模式清单也在 mode 的 describe 里
  assert.match(shape.mode.description, /^"fresh" only/);
  assert.match(shape.mode.description, /"mode:mode-probe\/blank" \(空白：只有记忆\)/);
  assert.match(shape.files.description, /^Text files/);
  assert.doesNotMatch(t.description, /"blank" \(/);
});

test('user_asked + mode + files：首轮请求体带形态，GBK 与超过 2 万字的文件全文进第一条消息', async () => {
  const srv = setup();
  // GB18030 的「第一章 风起」+ 一个 3 万字的 md
  writeFileSync(path.join(ctx.cwd, 'vol1.txt'), Buffer.from([0xb5, 0xda, 0xd2, 0xbb, 0xd5, 0xc2, 0x20, 0xb7, 0xe7, 0xc6, 0xf0]));
  writeFileSync(path.join(ctx.cwd, '设定集.md'), '设'.repeat(30_000));
  const r = await call(srv, { initiation: 'user_asked', title: '精读第一卷', prompt: '精读附带的章节，列出伏笔。', background: BG, mode: SHAPE, files: ['vol1.txt', path.join(ctx.cwd, '设定集.md')] });
  assert.equal(r.isError, undefined, text(r));
  assert.match(text(r), /「空白」会话/);
  assert.match(text(r), /附带的 2 个文件/);
  assert.equal(replays.length, 1);
  const { body, family } = replays[0];
  assert.equal(body.shape, SHAPE);
  assert.equal(family.origin.kind, 'spawn');
  assert.match(body.message, /【任务】\n精读附带的章节/);
  assert.match(body.message, /【附带的文件】/);
  assert.match(body.message, /<document name="vol1.txt" path="[^"]+">\n第一章 风起\n<\/document>/);
  assert.ok(body.message.includes('设'.repeat(30_000)), '超过 2 万字的正文没被截断');
});

test('mode 只配 fresh；认不出的模式 / 读不了的文件 → 不开、照实说', async () => {
  const srv = setup();
  let r = await call(srv, { initiation: 'user_asked', title: 'x', prompt: 'p', context: 'fork', mode: SHAPE });
  assert.equal(r.isError, true); assert.match(text(r), /mode 只能配 context:"fresh"/);
  r = await call(srv, { initiation: 'user_asked', title: 'x', prompt: 'p', background: BG, mode: 'blank' });
  assert.match(JSON.stringify(r), /mode:mode-probe\/blank 或 preset:blank/, '和内置预设重名：给出两个完整写法，不替人挑');
  r = await call(srv, { initiation: 'user_asked', title: 'x', prompt: 'p', background: BG, mode: 'nope' });
  assert.equal(r.isError, true); assert.match(text(r), /没有叫「nope」的运行模式或提示词预设，可选：mode:mode-probe\/blank/);
  r = await call(srv, { initiation: 'user_asked', title: 'x', prompt: 'p', background: BG, files: ['没有这个.txt', ctx.cwd] });
  assert.equal(r.isError, true); assert.match(text(r), /找不到.*是文件夹/s);
  assert.equal(replays.length, 0);
  // 不带 mode：普通会话，请求体不带形态；files 照样放进去
  writeFileSync(path.join(ctx.cwd, 'a.md'), '甲');
  r = await call(srv, { initiation: 'user_asked', title: '普通', prompt: 'p', background: BG, files: ['a.md'] });
  assert.equal(r.isError, undefined, text(r));
  assert.equal(replays[0].body.shape, undefined);
  assert.match(replays[0].body.message, /<document name="a.md"/);
  assert.match(text(r), /附带的 1 个文件已经全文放进/);
});

test('提议卡记下 mode 与 files（路径），点开始时才读全文；插件停了点开始 → 开不成、照实说', async () => {
  const srv = setup();
  writeFileSync(path.join(ctx.cwd, 'b.md'), '乙-旧');
  let r = await call(srv, { initiation: 'own_initiative', title: '精读第二卷', prompt: 'p', background: BG, mode: SHAPE, files: ['b.md'] });
  const id = /task_[0-9a-z]{8}/.exec(text(r))[0];
  const p = P.getProposal(ctx, id);
  assert.equal(p.mode, SHAPE);
  assert.deepEqual(p.files, ['b.md']);
  writeFileSync(path.join(ctx.cwd, 'b.md'), '乙-新');
  r = await call(srv, { proposal_id: id });
  assert.equal(r.isError, undefined, text(r));
  assert.equal(replays.at(-1).body.shape, SHAPE);
  assert.match(replays.at(-1).body.message, /乙-新/);

  r = await call(srv, { initiation: 'own_initiative', title: '精读第三卷', prompt: 'p', background: BG, mode: SHAPE });
  const id2 = /task_[0-9a-z]{8}/.exec(text(r))[0];
  await kernel.setEnabled(PLUGIN, false);
  try {
    r = await call(srv, { proposal_id: id2 });
    assert.equal(r.isError, true);
    assert.match(text(r), /运行模式/);
    assert.equal(P.getProposal(ctx, id2).status, 'start_failed');
  } finally { await kernel.setEnabled(PLUGIN, true); }
});

test('decodeText：UTF-8 / GBK / UTF-16，二进制认不出', () => {
  assert.equal(decodeText(Buffer.from('﻿你好')), '你好');
  assert.equal(decodeText(Buffer.from([0xc4, 0xe3, 0xba, 0xc3])), '你好');
  assert.equal(decodeText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('你好', 'utf16le')])), '你好');
  assert.equal(decodeText(Buffer.from([1, 2, 0, 3])), null);
});
