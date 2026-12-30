// 收轮对账（history.js 的 mergeMessages）：正文指纹一样时不换消息，但指纹不看的「实际答话的模型」要补进屏上那一份。
// 用真的 history.js、servedModels.js，带界面状态的模块换成桩。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(path.join(tmpdir(), 'merge-messages-'));
after(() => rmSync(dir, { recursive: true, force: true }));
writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');

const chat = globalThis.__chat = { messages: [] };
const STUBS = {
  '../api.js': 'export const api = {};',
  '../state.svelte.js': 'export const session = {}, ui = {};',
  '../dock.svelte.js': 'export const forgetTaskTool = () => {};',
  '../cache.js': 'export const cacheMessages = () => {}, getCachedMessagesMeta = async () => null;',
  '../taskModel.js': 'export const taskRunning = (s) => s === "running";',
  '../i18n.js': 'export const t = (s) => s;',
  './store.svelte.js': 'export const chat = globalThis.__chat;',
  './attachments.js': 'export const revokeMessageBlobUrls = () => {}, toUiAttachments = () => [], toDeliverAtts = () => [];',
  './turn.js': 'export const makeTool = (t) => t, noticeFromEvent = (e) => e;',
};
const src = readFileSync(path.join(HERE, 'history.js'), 'utf8').replace(/from\s+'([^']+)'/g, (m, s) => {
  if (STUBS[s] === undefined) return `from '${pathToFileURL(path.join(HERE, s)).href}'`;
  const f = `s${Object.keys(STUBS).indexOf(s)}.js`;
  writeFileSync(path.join(dir, f), STUBS[s]);
  return `from './${f}'`;
});
writeFileSync(path.join(dir, 'history.js'), src);
const { mergeMessages } = await import(pathToFileURL(path.join(dir, 'history.js')).href);

const turn = (servedModel, md = '做完了') => [
  { role: 'user', text: '查一下' },
  { role: 'assistant', segments: [{ kind: 'text', md }, { kind: 'tools', tools: [{ id: 't1', name: 'Agent', task: { status: 'completed', model: 'swap-1', progress: [], ...(servedModel ? { servedModel } : {}) } }] }] },
];

test('正文相同、只多了实际型号：屏上那份原地补上并报有改动，再对一次就没有了', () => {
  chat.messages = turn('');
  const shown = chat.messages[1];
  assert.equal(mergeMessages(turn('other-large-2')), true);
  assert.equal(chat.messages[1], shown, '没有整条换掉');
  assert.equal(shown.segments[1].tools[0].task.servedModel, 'other-large-2');
  assert.equal(mergeMessages(turn('other-large-2')), false);
});

test('正文变了的那条照旧整条换成服务端那份', () => {
  chat.messages = turn('');
  const next = turn('other-large-2', '做完了，另外补一句');
  assert.equal(mergeMessages(next), true);
  assert.equal(chat.messages[1], next[1]);
});
