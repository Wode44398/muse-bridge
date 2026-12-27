import test from 'node:test';
import assert from 'node:assert/strict';
import { sceneOf } from './scene.js';

test('画面名：分页、运行中、盖在上面的东西', () => {
  assert.equal(sceneOf({ screen: 'home' }, false), 'home');
  assert.equal(sceneOf({ screen: 'home', settingsOpen: true }, true), 'home+settings');
  assert.equal(sceneOf({ screen: 'claude' }, true, { dock: { open: true, view: 'files+term' } }), 'claude+run+dock:files');
  assert.equal(sceneOf({ screen: 'chatgpt' }, true), 'chatgpt', 'Claude 在跑不算在别的分页头上');
  // 主页上还留着上一页的工作台状态
  assert.equal(sceneOf({ screen: 'home' }, false, { dock: { open: true, view: 'files' } }), 'home');
});

test('不带会话名、文件名、插件地址', () => {
  const s = sceneOf({ screen: 'app:my-plugin/secret' }, false, { preview: { open: true, kind: 'pdf', name: '合同.pdf', rel: 'a/合同.pdf' } });
  assert.equal(s, 'app+preview:pdf');
});
