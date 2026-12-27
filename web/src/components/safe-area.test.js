// apk 里系统栏高度由原生写在根元素的 --sat / --sab 上，安卓 WebView 的 env() 是 0。
// 组件里把这两个变量重设成 env()，会盖掉真值，页面顶到状态栏底下。只有 app.css 的 :root 可以这样定义。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const SRC = fileURLToPath(new URL('..', import.meta.url));

test('--sat / --sab 只在 app.css 里用 env() 定义', () => {
  const hits = readdirSync(SRC, { recursive: true })
    .map((f) => f.replaceAll('\\', '/'))
    .filter((f) => /\.(svelte|css)$/.test(f))
    .filter((f) => /--sa[tb]\s*:\s*env\(/.test(readFileSync(path.join(SRC, f), 'utf8')));
  assert.deepEqual(hits, ['app.css']);
});
