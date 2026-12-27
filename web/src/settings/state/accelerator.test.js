import test from 'node:test';
import assert from 'node:assert/strict';
import { acceleratorOf, capsOf, mainKey } from './accelerator.js';

test('主键从 code 推：输入法、布局、Shift 都改不了它', () => {
  assert.equal(acceleratorOf({ code: 'Digit2', shiftKey: true, ctrlKey: true }), 'Control+Shift+2');
  assert.equal(acceleratorOf({ code: 'KeyB', ctrlKey: true, altKey: true }), 'Control+Alt+B');
  assert.equal(acceleratorOf({ code: 'F11', ctrlKey: true, altKey: true, shiftKey: true }), 'Control+Alt+Shift+F11');
  assert.equal(acceleratorOf({ code: 'Numpad7', metaKey: true }), 'Super+num7');
});
test('只按了修饰键、认不出来的键：还没录完', () => {
  for (const code of ['ControlLeft', 'AltRight', 'ShiftLeft', 'MetaLeft', 'F25', 'BrowserBack', '']) assert.equal(mainKey(code), '', code);
  assert.equal(acceleratorOf({ code: 'ControlLeft', ctrlKey: true }), '');
});
test('键帽：CommandOrControl 和 Control 在这里是同一个键', () => {
  assert.deepEqual(capsOf('CommandOrControl+Alt+B'), ['Ctrl', 'Alt', 'B']);
  assert.deepEqual(capsOf('Super+Return'), ['Win', 'Enter']);
  assert.deepEqual(capsOf('CommandOrControl+Plus'), ['Ctrl', '+']);
  assert.deepEqual(capsOf(''), []);
});
