// 数据层伸到别的文件里的那几处接缝（读源码断言，同 lib/pageMorph.first-open.test.js 的做法）：这些文件各有各的主人，
// 以后改动时别把协作要的这几样悄悄弄丢——「会话被看到了」要带着是哪一家、总线留着读 hello 的口子、dimensio 页的登记有借有还。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...p) => readFileSync(join(src, ...p), 'utf8');

test('noticeSessionSeen 收可选的 agent；Antigravity / Codex 的调用点带上自己是谁，Claude 走 clearSession 时也带', () => {
  const notices = read('lib', 'notices.svelte.js');
  assert.match(notices, /export function noticeSessionSeen\(sid, agent = ''\) \{ clearSession\(sid, agent\); \}/);
  assert.match(notices, /export function onSessionSeen\(fn\)/);
  assert.match(notices, /export function watching\(sid, kind, agent = ''\)/);
  assert.equal((notices.match(/clearSession\([^)]*, 'claude'\)/g) || []).length, 2, 'Claude 页的两处');
  const calls = (text) => [...text.matchAll(/noticeSessionSeen\(([^)]*)\)/g)].map((m) => m[1]);
  assert.deepEqual(calls(read('lib', 'agy', 'store.svelte.js')), ["id, 'agy'"]);
  assert.deepEqual(calls(read('components', 'agy', 'AgyPage.svelte')), ["sid, 'agy'"]);
  assert.deepEqual(calls(read('lib', 'codex', 'store', 'sessions.svelte.js')), ["id, 'codex'"]);
});

test('总线导出 busHello（订阅晚于 hello 的模块补认用），跟随页回放的 hello 里留着 collabV', () => {
  const bus = read('lib', 'bus.js');
  assert.match(bus, /export function busHello\(\) \{ return helloCopy\(\); \}/);
  // 跟随页回放的 hello 留着 collabV：由 lib/busShare.test.js 的快照续写用例钉住
  const hub = read('lib', 'collab', 'hub.svelte.js');
  assert.match(hub, /busOn\(onBus, \{ replay: false \}\);[\s\S]{0,300}busHello\(\)/, 'initCollab 订阅之后补认一次，且不吃总线补播');
});

test('dimensio 页向数据层与通知做的两处登记跟着组件走：卸载时注销；registerNoticeAgent 传 null 是注销', () => {
  const page = read('components', 'HarnessPage.svelte');
  assert.match(page, /\$effect\(\(\) => \{\s*const offSession = registerPageSession\('dimensio',[\s\S]{0,400}return \(\) => \{ offSession\(\); registerNoticeAgent\('dimensio', null\); \};\s*\}\);/);
  assert.equal((page.match(/registerPageSession\(/g) || []).length, 1);
  assert.equal((page.match(/registerNoticeAgent\('dimensio', \{/g) || []).length, 1);
  const notices = read('lib', 'notices.svelte.js');
  assert.match(notices, /export function registerNoticeAgent\(agent, hooks\) \{[\s\S]{0,120}else agentHooks\.delete\(agent\);/);
});
