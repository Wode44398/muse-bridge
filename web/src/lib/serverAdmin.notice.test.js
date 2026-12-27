// saConfirm / saToast 转调全局的弹窗与提示：参数写法照旧，对应关系钉在这里。
// 用真的 serverAdmin.svelte.js 编译出来跑，依赖换成记账的桩。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const svelte = path.dirname(createRequire(path.join(HERE, '..', '..', 'package.json')).resolve('svelte/package.json'));
const url = (...p) => pathToFileURL(path.join(...p)).href;
const { compileModule } = await import(url(svelte, 'src/compiler/index.js'));
const dir = mkdtempSync(path.join(tmpdir(), 'sa-notice-'));
after(() => rmSync(dir, { recursive: true, force: true }));
writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');

const got = globalThis.__sa = { toast: [], confirm: [], answer: true };
const STUBS = {
  './api.js': 'export const api = {}, getToken = () => "";', './server.js': 'export const apiUrl = (p) => p;', './i18n.js': 'export const t = (s) => s, locale = () => "zh-CN";',
  './bus.js': 'export const busOn = () => () => {};', './state.svelte.js': 'export const ui = {};',
  './toast.svelte.js': 'export const showToast = (...a) => { globalThis.__sa.toast.push(a); };',
  './dialogs.js': 'export const uiConfirm = async (...a) => { globalThis.__sa.confirm.push(a); return globalThis.__sa.answer; };',
};
const SV = { 'svelte/internal/client': url(svelte, 'src/internal/client/index.js'), 'svelte/internal/disclose-version': url(svelte, 'src/internal/disclose-version.js'), 'svelte/internal/flags/legacy': url(svelte, 'src/internal/flags/legacy.js') };
const code = compileModule(readFileSync(path.join(HERE, 'serverAdmin.svelte.js'), 'utf8'), { filename: 'serverAdmin.svelte.js', generate: 'client' }).js.code;
writeFileSync(path.join(dir, 'sa.js'), code.replace(/((?:from|import)\s*)['"]([^'"]+)['"]/g, (m, kw, s) => {
  if (SV[s]) return `${kw}'${SV[s]}'`;
  if (STUBS[s]) { const f = path.basename(s); writeFileSync(path.join(dir, f), STUBS[s]); return `${kw}'${url(dir, f)}'`; }
  return `${kw}'${url(HERE, s)}'`;
}));
const { saConfirm, saToast } = await import(url(dir, 'sa.js'));

test('确认：标题、说明、按钮、危险与否都带过去，回布尔', async () => {
  assert.equal(await saConfirm('删除「a」？', '无法撤销。', { yes: '删除', danger: true }), true);
  assert.deepEqual(got.confirm.pop(), ['删除「a」？', { detail: '无法撤销。', okLabel: '删除', danger: true, type: 'warning' }]);
  got.answer = false;
  assert.equal(await saConfirm('重启？', ''), false);
  assert.deepEqual(got.confirm.pop(), ['重启？', { detail: '', okLabel: '确认', danger: false, type: 'question' }]);
});

test('提示：第二个参数是真的才算报错', () => {
  saToast('已保存'); saToast('保存失败', true); saToast('x', 0);
  assert.deepEqual(got.toast, [['已保存', 'ok'], ['保存失败', 'err'], ['x', 'ok']]);
});
