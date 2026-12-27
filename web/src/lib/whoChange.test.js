// 换了登录的人（lib/whoChange.svelte.js）：上一个人的数据当场清掉；之前读过的，等下一个人登录了重读一份；同一个人不动。
// 用 svelte 编译器把真的模块编出来跑，me 是真的 $state。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(createRequire(join(here, '..', '..', 'package.json')).resolve('svelte/package.json'));
const at = (...p) => pathToFileURL(join(root, 'src', ...p)).href;
const SV = { svelte: at('index-client.js'), 'svelte/internal/client': at('internal', 'client', 'index.js'), 'svelte/internal/disclose-version': at('internal', 'disclose-version.js'), 'svelte/internal/flags/async': at('internal', 'flags', 'async.js') };
const { compileModule } = await import(at('compiler', 'index.js'));
const { flushSync } = await import(SV.svelte);
const dir = mkdtempSync(join(tmpdir(), 'who-change-'));
writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
const put = (name, src) => writeFileSync(join(dir, name), compileModule(src, { filename: name, generate: 'client' }).js.code.replace(/(from\s+|import\s+)['"](svelte[\w/-]*)['"]/g, (m, kw, s) => (SV[s] ? `${kw}'${SV[s]}'` : m)));
put('state.svelte.js', 'export const me = $state({ kind: "none", user: null });');
put('whoChange.svelte.js', readFileSync(join(here, 'whoChange.svelte.js'), 'utf8'));
const { me } = await import(pathToFileURL(join(dir, 'state.svelte.js')).href);
const { onWhoChange } = await import(pathToFileURL(join(dir, 'whoChange.svelte.js')).href);

test('清掉上一个人的，读过的给下一个人重读；没读过的、还是同一个人的不读', () => {
  let read = false;
  const log = [], be = (kind, user = null) => { Object.assign(me, { kind, user }); flushSync(); };
  onWhoChange(() => read, () => { read = false; log.push('clear'); }, () => log.push('load'));
  flushSync();
  be('user', 'alice');
  assert.deepEqual(log.splice(0), ['clear'], '还没读过：登录进来不替他读');
  read = true;
  be('user', 'alice');
  assert.deepEqual(log, [], '同一个人');
  be('none');
  assert.deepEqual(log.splice(0), ['clear'], '退出：先清掉，没人登录就不读');
  be('user', 'bob');
  assert.deepEqual(log.splice(0), ['clear', 'load'], '换了人登录：之前读过的给他重读');
  read = true;
  be('admin');
  assert.deepEqual(log.splice(0), ['clear', 'load'], '直接换人也一样');
  be('none');
  log.length = 0;
  Object.assign(me, { kind: 'user', user: 'carol' });
  read = true;   // 随登录一起挂出来的组件先读了，清空才轮到：那一次作废，得补一次
  flushSync();
  assert.deepEqual(log, ['clear', 'load']);
});
