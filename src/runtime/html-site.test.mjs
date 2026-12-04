import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { createRouter } from './router.mjs';
import { mountHtmlSite, registerHtmlSiteRoutes, SCROLLBAR_SHIM, KEY_SHIM } from './html-site.mjs';

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'hv-'));
  mkdirSync(path.join(root, 'site', 'sub'), { recursive: true });
  writeFileSync(path.join(root, 'secret.txt'), 'nope');
  writeFileSync(path.join(root, 'site', 'app.js'), 'window.ok=1');
  writeFileSync(path.join(root, 'site', 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><title>x</title></head><body><script src="app.js"></script></body></html>');
  writeFileSync(path.join(root, 'site', 'sub', 'deep.html'), '<!doctype html><link rel="stylesheet" href="../app.css">');
  writeFileSync(path.join(root, 'site', 'app.css'), 'h1{}');
  return root;
}

async function withServer(fn) {
  const router = createRouter();
  registerHtmlSiteRoutes(router);
  const server = http.createServer((req, res) => router.dispatch(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await fn(base); } finally { server.close(); }
}

test('挂载根=HTML 所在目录；相对资源可取、目录外不可取', async () => {
  const root = fixture();
  try {
    const url = mountHtmlSite(path.join(root, 'site', 'index.html'), [root]);
    assert.match(url, /^\/api\/hv\/[\w-]{22}\/index\.html$/);
    await withServer(async (base) => {
      const page = await fetch(base + url);
      assert.equal(page.status, 200);
      assert.match(page.headers.get('content-security-policy'), /^sandbox allow-scripts/);
      assert.doesNotMatch(page.headers.get('content-security-policy'), /allow-same-origin/);
      const html = await page.text();
      // 垫片紧跟 <meta charset>，在页面脚本之前
      assert.ok(html.indexOf('localStorage') > html.indexOf('<meta charset="utf-8">'));
      assert.ok(html.indexOf('localStorage') < html.indexOf('src="app.js"'));
      // 键盘中继也在：紧跟垫片、在页面脚本之前，且只用 postMessage（沙箱不给 allow-same-origin 也能跑）
      const k = html.indexOf('__bridgeHv:"esc"');
      assert.ok(k > html.indexOf('<meta charset="utf-8">') && k < html.indexOf('src="app.js"'));
      assert.equal(html.split(KEY_SHIM).length, 2);
      const js = await fetch(base + url.replace('index.html', 'app.js'));
      assert.equal(js.status, 200);
      assert.match(js.headers.get('content-type'), /javascript/);
      const out = await fetch(base + url.replace('index.html', '%2E%2E/secret.txt'));
      assert.notEqual(out.status, 200);
      const post = await fetch(base + url, { method: 'POST' });
      assert.equal(post.status, 405);
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('../ 引用按层数放宽挂载根，但不越过授权根', () => {
  const root = fixture();
  try {
    const deep = path.join(root, 'site', 'sub', 'deep.html');
    assert.match(mountHtmlSite(deep, [root]), /\/sub\/deep\.html$/);
    // 授权根就是 sub 本身：放宽不出去
    assert.match(mountHtmlSite(deep, [path.join(root, 'site', 'sub')]), /^\/api\/hv\/[\w-]+\/deep\.html$/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('未知挂载 id 回 404', async () => {
  await withServer(async (base) => {
    const r = await fetch(base + '/api/hv/nope/index.html');
    assert.equal(r.status, 404);
  });
});

// 前端 HtmlView 的 srcdoc 回落路径有一份同样的滚动条垫片（写在 Svelte 的 <script> 里，结束标签得写成 <\/script>）。
// 两份不一致时 srcdoc 页的 </script> 可能关不上，把整页吞进脚本成白屏（2026-10-23 出过一次）。
test('HtmlView 的 SB_SHIM 与服务端 SCROLLBAR_SHIM 逐字节一致', () => {
  const svelte = readFileSync(new URL('../../web/src/components/preview/HtmlView.svelte', import.meta.url), 'utf8');
  const m = /const SB_SHIM = (".*");\r?\n/.exec(svelte);
  assert.ok(m, '找不到 SB_SHIM');
  assert.equal(JSON.parse(m[1]), SCROLLBAR_SHIM);   // JSON 认 \/ 转义；多转义一层（<\\/script>）就对不上
  assert.equal(SCROLLBAR_SHIM.match(/<\/script>/g).length, 1);
});

// Esc 中继同理：前端 srcdoc 回落路径的 KEY_SHIM 与服务端注入的必须逐字节一致（父页按同一份消息格式收）
test('HtmlView 的 KEY_SHIM 与服务端 KEY_SHIM 逐字节一致', () => {
  const svelte = readFileSync(new URL('../../web/src/components/preview/HtmlView.svelte', import.meta.url), 'utf8');
  const m = /const KEY_SHIM = '(.*)';\r?\n/.exec(svelte);
  assert.ok(m, '找不到 KEY_SHIM');
  assert.equal(m[1].replaceAll('<\\/', '</'), KEY_SHIM);
  assert.equal(KEY_SHIM.match(/<\/script>/g).length, 1);
  assert.match(KEY_SHIM, /postMessage\(\{__bridgeHv:"ready"\}/);
  assert.match(KEY_SHIM, /postMessage\(\{__bridgeHv:"esc"\}/);
});

// 依赖识别：脚本里拼出来的 ../、外链样式表自己的 ../ 都要把挂载根放宽到位，否则页面开了、图 / 字体 / 数据落在挂载外。
test('脚本与外链样式表里的 ../ 也算进挂载根', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'hv-'));
  try {
    const p = (...s) => path.join(root, ...s);
    mkdirSync(p('proj', 'pages', 'demo', 'css'), { recursive: true });
    mkdirSync(p('proj', 'assets'), { recursive: true });
    writeFileSync(p('proj', 'assets', 'a.png'), 'x');
    // 内联脚本 fetch('../../assets/…')：按文档解析，要上两层
    writeFileSync(p('proj', 'pages', 'demo', 'inline.html'), '<!doctype html><script>fetch(\'../../assets/a.json\').then(r=>r.json())</script>');
    // 外链样式表在 css/ 下，url(../../../assets/…) 按样式表位置解析＝从页面目录上两层
    writeFileSync(p('proj', 'pages', 'demo', 'css', 'site.css'), 'body{background:url("../../../assets/a.png")}');
    writeFileSync(p('proj', 'pages', 'demo', 'styled.html'), '<!doctype html><link rel="stylesheet" href="css/site.css?v=2">');
    // 外链脚本里 img.src = '../x'：按文档解析上一层
    writeFileSync(p('proj', 'pages', 'demo', 'app.js'), 'const i=new Image();i.src = \'../shared/x.png\';');
    writeFileSync(p('proj', 'pages', 'demo', 'scripted.html'), '<!doctype html><script src="app.js"></script>');
    // 只是正文里写了 ../（前面是空白）不算
    writeFileSync(p('proj', 'pages', 'demo', 'prose.html'), '<!doctype html><p>路径写成 ../foo 就行</p>');
    const entry = (name) => mountHtmlSite(p('proj', 'pages', 'demo', name), [root]).replace(/^\/api\/hv\/[\w-]+\//, '');
    assert.equal(entry('inline.html'), 'pages/demo/inline.html');
    assert.equal(entry('styled.html'), 'pages/demo/styled.html');
    assert.equal(entry('scripted.html'), 'demo/scripted.html');
    assert.equal(entry('prose.html'), 'prose.html');
    // 授权根照样夹住：只授权到 pages 时，inline.html 最多放宽到 pages
    assert.equal(mountHtmlSite(p('proj', 'pages', 'demo', 'inline.html'), [p('proj', 'pages')]).replace(/^\/api\/hv\/[\w-]+\//, ''), 'demo/inline.html');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('挂载里的 wasm / 字体 / 字幕按正确类型回（响应带 nosniff）', async () => {
  const root = fixture();
  try {
    writeFileSync(path.join(root, 'site', 'm.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d]));
    writeFileSync(path.join(root, 'site', 'f.woff2'), 'x');
    writeFileSync(path.join(root, 'site', 'c.vtt'), 'WEBVTT');
    const url = mountHtmlSite(path.join(root, 'site', 'index.html'), [root]);
    await withServer(async (base) => {
      const type = async (name) => (await fetch(base + url.replace('index.html', name))).headers.get('content-type');
      assert.equal(await type('m.wasm'), 'application/wasm');
      assert.equal(await type('f.woff2'), 'font/woff2');
      assert.match(await type('c.vtt'), /^text\/vtt/);
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
