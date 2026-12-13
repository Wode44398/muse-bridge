import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { readJsStringLiteral, embeddedJsonObjects } from './js-string.mjs';
import { readAsarIndex } from './asar.mjs';
import { assetIndex, readAsset, buildCatalog, lottieNameOf, _setAssetSourceForTest } from './index.mjs';

// 反斜杠单独拼：源码里不直接写反斜杠转义，测的就是解析器自己的转义处理
const BS = '\\';
const lit = (body) => "'" + body + "'";
const read = (body) => readJsStringLiteral(lit(body), 0)?.value;

test('readJsStringLiteral：各种转义', () => {
  assert.equal(read('plain'), 'plain');
  assert.equal(read('it' + BS + "'s"), "it's");
  assert.equal(read('a' + BS + BS + 'b'), 'a' + BS + 'b');
  assert.equal(read(BS + 'n' + BS + 'r' + BS + 't' + BS + 'b' + BS + 'f' + BS + 'v'), '\n\r\t\b\f\v');
  assert.equal(read(BS + 'u00e9'), String.fromCharCode(0xe9));
  assert.equal(read(BS + 'u{1F600}'), String.fromCodePoint(0x1f600));
  assert.equal(read(BS + 'x41'), 'A');
  assert.equal(read(BS + '0'), String.fromCharCode(0));
  assert.equal(read(BS + '"'), '"', '多余的转义按字面');
  assert.equal(read('a' + BS + '\nb'), 'ab', '行接续');
  assert.equal(read('a' + BS + '\r\nb'), 'ab', 'CRLF 行接续');
  assert.equal(read('a' + BS + String.fromCharCode(0x2028) + 'b'), 'ab');
  assert.equal(read('{"k":"' + BS + BS + 'n"}'), '{"k":"' + BS + 'n"}', '双反斜杠留给 JSON 自己解');
  assert.equal(readJsStringLiteral("'never closed", 0), null);
  assert.equal(readJsStringLiteral("'bad" + BS + "xZZ'", 0), null);
  assert.equal(readJsStringLiteral("'bad" + BS + "u{110000}'", 0), null);
  assert.equal(readJsStringLiteral("'raw\nnewline'", 0), null);
  assert.deepEqual(readJsStringLiteral("x='ab'+1", 2), { value: 'ab', end: 6 });
});

test('embeddedJsonObjects：只取 JSON.parse 里以 { 开头的字面量', () => {
  const src = "a=JSON.parse('[1]');b=JSON.parse('{" + '"a":1' + "}');c=JSON.parse(x);d=JSON.parse(\"{" + BS + '"b' + BS + '":2' + "}\")";
  assert.deepEqual([...embeddedJsonObjects(src)], ['{"a":1}', '{"b":2}']);
});

test('lottieNameOf：按 nm 片段认，带日期前缀也认', () => {
  assert.equal(lottieNameOf('Codex_Hello_SL_b_v01_Lottie_6sec'), 'hello');
  assert.equal(lottieNameOf('260625 | CGPT_Icon_Search_PJ_20x20'), 'sidebar-search');
  assert.equal(lottieNameOf('260320 | Cot_Remembering_Reg-Light'), 'memory');
  assert.equal(lottieNameOf('Sidebar Finances Icon'), null);
});

// 拼一个最小的 asar：头部 pickle + JSON 目录 + 数据区
function writeAsar(file, entries) {
  const files = {};
  const blobs = [];
  let offset = 0;
  for (const [p, data] of Object.entries(entries)) {
    const parts = p.split('/');
    let node = files;
    for (const dir of parts.slice(0, -1)) { node[dir] ||= { files: {} }; node = node[dir].files; }
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    node[parts.at(-1)] = { size: buf.length, offset: String(offset) };
    blobs.push(buf);
    offset += buf.length;
  }
  files['unpacked.bin'] = { size: 3, unpacked: true };
  const json = Buffer.from(JSON.stringify({ files }), 'utf8');
  const padded = Math.ceil(json.length / 4) * 4;
  const head = Buffer.alloc(16 + padded);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(8 + padded, 4);
  head.writeUInt32LE(4 + padded, 8);
  head.writeUInt32LE(json.length, 12);
  json.copy(head, 16);
  writeFileSync(file, Buffer.concat([head, ...blobs]));
}

test('目录表：从合成的 asar 里认字体、吉祥物（取最高版本）、转义过的 Lottie 与提示音；缓存可复用', async (tt) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cx-assets-'));
  const cache = path.join(dir, 'cache');
  tt.after(() => { _setAssetSourceForTest(null, null); rmSync(dir, { recursive: true, force: true }); });

  const lottie = { v: '5.7.0', nm: "Codex_Hello_SL_b_v01_Lottie_6sec", layers: [{ nm: "it's" }], note: 'line' + BS + 'n', e: String.fromCharCode(0xe9) };
  // 按打包器的写法转成单引号字面量：反斜杠加倍、单引号转义、非 ASCII 写成 \uXXXX
  const body = JSON.stringify(lottie)
    .split(BS).join(BS + BS)
    .split("'").join(BS + "'")
    .split(String.fromCharCode(0xe9)).join(BS + 'u00e9');
  const chunk = 'export const __webpack_modules__={a(a){a.exports=JSON.parse(' + lit(body) + ')}};';
  const notLottie = "x=JSON.parse('{" + '"nm":"CGPT_Icon_Search"' + "}')";
  writeAsar(path.join(dir, 'app.asar'), {
    'webview/assets/OpenAISans-Regular.ab12.woff2': 'FONT-R',
    'webview/assets/OpenAISans-Bold.ab12.woff2': 'NOPE',
    'webview/assets/codex-spritesheet-v5.aa.webp': 'OLD',
    'webview/assets/codex-spritesheet-v6.bb.webp': 'PET-CODEX',
    'webview/assets/dewey-spritesheet-v5.cc.webp': 'PET-DEWEY',
    'webview/assets/sub/fireball-spritesheet-v5.dd.webp': 'NESTED',
    'webview/assets/async/411645.d2.js': chunk,
    'webview/assets/async/1.e1.js': notLottie,
    'webview/assets/async/big.js': 'x'.repeat(210 * 1024) + "JSON.parse('{\"v\":\"5\",\"nm\":\"Codex_Thinking_SL\",\"layers\":[]}')",
  });
  writeFileSync(path.join(dir, 'codex-notification.wav'), 'RIFF');

  const { files } = await readAsarIndex(path.join(dir, 'app.asar'));
  assert.ok(!files.has('unpacked.bin'));

  _setAssetSourceForTest(dir, cache);
  assert.deepEqual(await assetIndex(), {
    fonts: ['OpenAISans-Regular'], lottie: ['hello'], pets: ['codex', 'dewey'], sounds: ['notification'],
  });
  assert.equal(String(await readAsset('font', 'OpenAISans-Regular')), 'FONT-R');
  assert.equal(String(await readAsset('pet', 'codex')), 'PET-CODEX');
  assert.equal(String(await readAsset('sound', 'notification')), 'RIFF');
  assert.deepEqual(JSON.parse(String(await readAsset('lottie', 'hello'))), lottie);
  assert.equal(await readAsset('pet', 'fireball'), null);
  assert.equal(await readAsset('pet', 'constructor'), null);
  assert.equal(await readAsset('font', 'OpenAISans-Bold'), null);
  assert.equal(await readAsset('lottie', 'loader'), null, '超过大小上限的分块不扫');

  assert.equal(readdirSync(cache).length, 1, '目录表落盘');
  const again = await buildCatalog(dir, { cacheDir: cache });
  assert.deepEqual(Object.keys(again.lottie), ['hello']);
});

test('26.1123 起素材在 webview.asar：优先读它；同版本吉祥物取整张图而不是一行预览', async (tt) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cx-webview-'));
  tt.after(() => { _setAssetSourceForTest(null, null); rmSync(dir, { recursive: true, force: true }); });
  writeAsar(path.join(dir, 'app.asar'), { 'package.json': '{}' });
  writeAsar(path.join(dir, 'webview.asar'), {
    'webview/assets/OpenAISans-Semibold.ab12.woff2': 'FONT-SB',
    'webview/assets/codex-spritesheet-v6.aa.webp': 'FULL-SHEET-BIGGER',
    'webview/assets/codex-spritesheet-v6.bb.webp': 'ROW',
  });
  _setAssetSourceForTest(dir, path.join(dir, 'cache'));
  const idx = await assetIndex();
  assert.deepEqual(idx.fonts, ['OpenAISans-Semibold']);
  assert.equal(String(await readAsset('font', 'OpenAISans-Semibold')), 'FONT-SB');
  assert.equal(String(await readAsset('pet', 'codex')), 'FULL-SHEET-BIGGER');
});

test('没有桌面版：空清单、取素材 404', async (tt) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cx-noassets-'));
  tt.after(() => { _setAssetSourceForTest(null, null); rmSync(dir, { recursive: true, force: true }); });
  _setAssetSourceForTest(path.join(dir, 'missing'), dir);
  assert.deepEqual(await assetIndex(), { fonts: [], lottie: [], pets: [], sounds: [] });
  assert.equal(await readAsset('font', 'OpenAISans-Regular'), null);
});
