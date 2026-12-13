// 会话标题不许漏内部提示词与服务器绝对路径。
//
// 标题取的是第一条用户消息原文；带附件发送时 claude.mjs 会把「[用户上传了以下附件…
// 绝对路径如下]」整段注进 prompt 并写入 transcript。气泡那条通道早就用
// splitAttachments() 剥掉了，标题这条没有——体检时在线上 /api/sessions 实测到
// 「…教我看懂这些数据 [用户上传了以下附件，绝对路径如下，请按需用 Read 工具读取
// （图片也用 Read）] - C:\Users\you\…」。该接口对普通 user 与公开快照访客同样开放。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trimTitle } from './sessions.mjs';

test('「＋新目标」开的规划者会话：标题只留目标，不带出后面那句给模型的话', () => {
  const boot = '（bridge：上面是用户在主页开的一个工作目标，工作组 grp_0a1b2c3d。你是这个组的规划者：先用 bridge 操作 collab.board_set 写下计划，再把活派给合适的 agent；组员的汇报会自动回到你这里。）';
  assert.equal(trimTitle(`核对更新日志\n\n${boot}`), '核对更新日志');
});

const withAtt = (text, ...paths) =>
  `${text}\n\n[用户上传了以下附件，绝对路径如下。图片已经直接附在本条消息里]\n`
  + paths.map((p) => '- ' + p).join('\n');

test('标题剥掉附件注入段，只留用户真正说的话', () => {
  const t = trimTitle(withAtt('这些都是什么意思，教我看懂这些数据',
    'C:\\Users\\you\\claude-bridge\\uploads\\1755000000000-截图.png'));
  assert.equal(t, '这些都是什么意思，教我看懂这些数据');
});

test('标题里绝不出现服务器绝对路径或提示词脚手架', () => {
  const t = trimTitle(withAtt('看看这个', 'C:\\Users\\you\\claude-bridge\\uploads\\1755000000000-a.png'));
  assert.doesNotMatch(t, /用户上传了以下附件/);
  assert.doesNotMatch(t, /C:\\/);
  assert.doesNotMatch(t, /uploads/);
});

test('只传附件、一个字没写时用附件名兜底——不能剥成空标题（空标题会被列表整条丢掉）', () => {
  const t = trimTitle(withAtt('', 'C:\\Users\\you\\claude-bridge\\uploads\\1755000000000-年报.pdf'));
  assert.equal(t, '年报.pdf');
  assert.notEqual(t.trim(), '');
});

test('多个附件时名字都留下，仍然不带路径', () => {
  const t = trimTitle(withAtt('',
    'C:\\Users\\you\\claude-bridge\\uploads\\1-a.png',
    'C:\\Users\\you\\claude-bridge\\uploads\\2-b.png'));
  assert.equal(t, 'a.png、b.png');
  assert.doesNotMatch(t, /C:\\/);
});

test('没有附件的普通标题一字不动，超长照旧截断', () => {
  assert.equal(trimTitle('  帮我看一下  这个  '), '帮我看一下 这个');
  const long = '啊'.repeat(200);
  const t = trimTitle(long);
  assert.equal(t.length, 81);
  assert.ok(t.endsWith('…'));
});

test('拉取请求：Auto-fix 事件不当标题；「创建拉取请求」长提示词显示成 /create-pr', () => {
  assert.equal(trimTitle('<create-pr-command>\n## 概要\n用 `gh pr create` 开 PR\n</create-pr-command>'), '/create-pr');
  assert.equal(trimTitle('<create-pr-command>\n用 `gh pr create --draft` 开草稿 PR\n</create-pr-command>'), '/create-pr --draft');
  assert.equal(trimTitle('<ci-monitor-event>「自动修复拉取请求」正在盯 o/r PR #1</ci-monitor-event>\n顺便看看'), '顺便看看');
});
