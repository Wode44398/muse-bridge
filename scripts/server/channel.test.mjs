import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'bridge-channel-'));
process.env.BRIDGE_DATA_ROOT = tmp;   // 下面引的服务端模块别去读真实数据根
delete process.env.BRIDGE_FEEDBACK_RELAY;
test.after(() => rmSync(tmp, { recursive: true, force: true }));

const { writeChannel, isOfficialRemote, OFFICIAL_CHANNEL } = await import('./channel.mjs');
const { channelRelay } = await import('../../src/runtime/feedback-upstream.mjs');
const { channelFeedback, resolveDistro, withChannelFeedback, relayDistro } = await import('../../src/config/distro.mjs');
const box = () => mkdtempSync(path.join(tmp, 'r-'));
const read = (r) => JSON.parse(readFileSync(path.join(r, 'bridge-build.json'), 'utf8'));
const put = (r, o) => writeFileSync(path.join(r, 'bridge-build.json'), typeof o === 'string' ? o : JSON.stringify(o));

test('没有 .git 的程序目录：写上官方渠道，服务端读得到地址和公开去向', () => {
  const r = box();
  assert.equal(writeChannel(r), 'written');
  assert.equal(channelRelay(r), OFFICIAL_CHANNEL.feedbackRelay);
  const d = resolveDistro(withChannelFeedback({}, channelFeedback({ programRoot: r, cfg: {}, env: {} })));
  assert.deepEqual({ ...d.feedback }, { ...OFFICIAL_CHANNEL.feedbackDest });
  assert.equal(relayDistro(d), 'bridge');
  assert.equal(read(r).buildId, undefined, '带上 buildId 会被当成 Windows 打包形态');
  assert.equal(writeChannel(r), 'same');
});

test('按克隆来源：官方仓库写，别的仓库和没有 origin 的不写', () => {
  for (const [url, want] of [['https://github.com/Wode44398/bridge.git', 'written'], ['https://github.com/someone/bridge.git', 'fork'], ['', 'fork']]) {
    const r = box();
    execFileSync('git', ['init', '-q', r]);
    if (url) execFileSync('git', ['-C', r, 'remote', 'add', 'origin', url]);
    assert.equal(writeChannel(r), want, url);
    assert.equal(existsSync(path.join(r, 'bridge-build.json')), want === 'written');
  }
  for (const u of ['git@github.com:Wode44398/bridge.git', 'ssh://git@github.com:22/Wode44398/bridge', 'https://tok@github.com/wode44398/bridge/', 'https://mirror.example/https://github.com/Wode44398/bridge.git']) assert.ok(isOfficialRemote(u), u);
  for (const u of ['https://github.com/Wode44398/bridge-x', 'https://github.com/x/Wode44398/bridge', 'https://notgithub.com/Wode44398/bridge', 'https://gitlab.com/Wode44398/bridge']) assert.ok(!isOfficialRemote(u), u);
});

test('自定义中继不覆盖；改指自己的仓库后拿掉官方地址，换回来还能写上', () => {
  const r = box();
  put(r, { feedbackRelay: 'https://mine.example' });
  assert.equal(writeChannel(r), 'custom');
  assert.deepEqual(read(r), { feedbackRelay: 'https://mine.example' });
  assert.equal(writeChannel(r, { origin: 'https://github.com/x/y.git' }), 'custom');
  put(r, {});
  assert.equal(writeChannel(r), 'written');
  assert.equal(writeChannel(r, { origin: 'https://github.com/x/bridge.git' }), 'fork');
  assert.deepEqual(read(r), {});
  assert.equal(writeChannel(r, { origin: 'https://github.com/Wode44398/bridge.git' }), 'written');
});

test('关掉之后重跑保持关着；已有的其他字段不丢，坏文件不覆盖', () => {
  const r = box();
  put(r, { buildId: '2026.1.1.1+a' });
  assert.equal(writeChannel(r), 'written');
  assert.equal(read(r).buildId, '2026.1.1.1+a');
  assert.equal(writeChannel(r, { off: true }), 'off');
  assert.equal(writeChannel(r), 'off');
  assert.equal(channelRelay(r), '');
  assert.equal(channelFeedback({ programRoot: r, cfg: {}, env: {} }), null);
  assert.equal(read(r).buildId, '2026.1.1.1+a');
  put(r, '{坏');
  assert.throws(() => writeChannel(r));
  assert.equal(readFileSync(path.join(r, 'bridge-build.json'), 'utf8'), '{坏');
});
