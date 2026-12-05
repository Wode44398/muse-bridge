// Codex / agy 的技能清单（extensions.mjs 的 skillIndex）：说明是技能的触发入口，「什么时候用」常在第二句以后，
// 所以按长度截、不按句截；只去成对的加粗记号，**/*.ts 这类通配写法原样留着。临时数据根，不碰真实扩展中心。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'skill-index-')));
process.env.BRIDGE_DATA_ROOT = root;
process.env.BRIDGE_CLAUDE_IN_CHROME = '0';
const ext = await import('./extensions.mjs');
after(() => rmSync(root, { recursive: true, force: true }));

function install(name, description) {
  const d = mkdtempSync(path.join(os.tmpdir(), 'skill-index-src-'));
  try {
    writeFileSync(path.join(d, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\nbody\n`);
    return ext.installSkillFromDir(d);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
}

test('技能清单：第二句以后的触发条件留着；只去成对加粗、通配写法不动；超长按 300 字截并标省略', () => {
  install('canvas', 'Create and edit canvas files. Use when the user mentions **Canvas** files or `**/*.canvas` globs.');
  install('long', 'x'.repeat(400));
  const codex = ext.codexExtensionParams().instructions;
  const agy = ext.agyExtensionParams().instructions;
  for (const s of [codex, agy]) {
    assert.ok(s.includes('Use when the user mentions Canvas files or `**/*.canvas` globs.'), s);
    assert.ok(s.includes('x'.repeat(300) + '…') && !s.includes('x'.repeat(301)), s);
    assert.ok(s.includes(path.join(root, 'extensions', 'skills', '<名称>', 'SKILL.md')), '默认目录写成一个通配路径');
    assert.ok(!s.includes(path.join(root, 'extensions', 'skills', 'canvas')), '默认目录里的技能只写名字');
  }
  assert.match(codex, /^- canvas — Create and edit/m);
  assert.match(agy, /^ {2}- canvas：Create and edit/m);
});
