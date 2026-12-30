// 续聊前的清理与台账上的「启动准备」标记：大会话清理期间标着，不论清成、清不成还是被停止，返回时都已撤下；小会话不标。
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, promises as fsp } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { initInflight, beginInflight } from '../../runtime/inflight.mjs';
import { prepareResume } from './prepare-resume.mjs';

const root = mkdtempSync(path.join(tmpdir(), 'prepare-resume-'));
test.after(() => rmSync(root, { recursive: true, force: true }));
initInflight(root);

const MB = 1024 * 1024;
const prep = (sid) => 'prep' in JSON.parse(readFileSync(path.join(root, 'inflight-runs.json'), 'utf8')).find((r) => r.sessionId === sid);
const line = (o) => JSON.stringify(o) + '\n';
const ASK = line({ type: 'user', uuid: 'u-1', parentUuid: null, message: { role: 'user', content: '看图' } });
const DEAD = line({ type: 'assistant', uuid: 't-1', parentUuid: 'u-1', message: { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'sig' }] } });
const SAY = line({ type: 'assistant', uuid: 'a-1', parentUuid: 't-1', message: { role: 'assistant', content: [{ type: 'text', text: '好' }] } });

let n = 0;
/** 一份 mb MB 的会话记录，跑一遍清理；seen = 清理期间台账上有没有标记。 */
async function clean(mb, onOpen = () => {}) {
  const sessionId = 's-' + (++n), file = path.join(root, sessionId + '.jsonl');
  const pic = line({ type: 'user', uuid: 'p-1', parentUuid: 'u-1', message: { role: 'user', content: [{ type: 'image', source: { type: 'base64', data: '' } }] } });
  const fill = pic.replace('"data":""', () => '"data":"' + 'A'.repeat(Math.max(0, mb * MB)) + '"');
  writeFileSync(file, ASK + (mb ? fill : '') + DEAD + SAY);
  beginInflight({ key: 'admin', sessionId });
  const run = { plan: { sessionId, ctx: { key: 'admin' } }, abort: new AbortController() };
  const seen = [], real = fsp.open;
  const m = mock.method(fsp, 'open', async function (p, ...rest) {
    if (path.resolve(String(p)) === file) { seen.push(prep(sessionId)); onOpen(run); }
    return real.call(this, p, ...rest);
  });
  try { await prepareResume(run, file); } finally { m.mock.restore(); }
  assert.ok(seen.length, '读过会话记录');
  return { seen: seen[0], after: prep(sessionId), cleaned: !readFileSync(file).includes('"t-1","parentUuid"') };
}

test('大会话：清理期间标着，清成后撤下', async () => {
  assert.deepEqual(await clean(64), { seen: true, after: false, cleaned: true });
});

test('大会话清不成（打不开）：标记照样撤下', async () => {
  const r = await clean(64, () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); });
  assert.deepEqual(r, { seen: true, after: false, cleaned: false });
});

test('清理途中用户停止：标记照样撤下', async () => {
  assert.deepEqual(await clean(64, (run) => run.abort.abort()), { seen: true, after: false, cleaned: false });
});

test('小会话不标', async () => {
  assert.deepEqual(await clean(1), { seen: false, after: false, cleaned: true });
});

test('会话记录不在：不标，也不报错', async () => {
  beginInflight({ key: 'admin', sessionId: 'none' });
  await prepareResume({ plan: { sessionId: 'none', ctx: { key: 'admin' } }, abort: new AbortController() }, path.join(root, 'none.jsonl'));
  assert.equal(prep('none'), false);
});
