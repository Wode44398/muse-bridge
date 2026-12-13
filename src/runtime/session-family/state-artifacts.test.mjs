// withArtifacts（12-09 协作反馈第 7 条）：汇报截到上限，截掉的部分里的本地文件链接补在末尾
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withArtifacts, REPORT_CHARS, NOTE_CHARS } from './state.mjs';

test('没超长原样（去首尾空白）；超长截断带省略号；网址 / 锚点 / mailto 不补', () => {
  assert.equal(withArtifacts('  短  ', 100), '短');
  const s = 'a'.repeat(50) + ' [x](https://a.b) [y](#top) [z](mailto:q@w.e)';
  assert.equal(withArtifacts(s, 20), 'a'.repeat(20) + '…');
  assert.ok(REPORT_CHARS > NOTE_CHARS);
});
test('被截断处劈开的链接整条挪到后面；去重；最多 6 个', () => {
  const s = 'x'.repeat(15) + '[文件](docs/a.md) 尾巴 ' + Array.from({ length: 8 }, (_, i) => `[f${i}](d/${i}.md)`).join(' ') + ' [文件](docs/a.md)';
  const out = withArtifacts(s, 20);
  assert.ok(out.startsWith('x'.repeat(15) + '…'), out);
  const tail = /（后文还提到：(.*)）$/.exec(out)[1].split('、');
  assert.equal(tail.length, 6);
  assert.equal(tail[0], '[文件](docs/a.md)');
});
