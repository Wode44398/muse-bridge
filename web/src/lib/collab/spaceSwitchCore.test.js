// node --test web/src/lib/collab/spaceSwitchCore.test.js
// 四个分页文件夹菜单里的协作空间开关：一个文件夹此刻是「设为 / 取消 / 加入」哪一种、点下去发什么。
import test from 'node:test';
import assert from 'node:assert/strict';
import { switchState, switchBody, switchNeedsConfirm, registeredPath, leafName } from './spaceSwitchCore.js';
import { KEY, ws, collabWs } from '../../../scripts/collab-qa/make.mjs';

const BB = collabWs(KEY.bb, 'bridge build', { projects: { claude: { id: 'proj_bb', name: 'bridge build' }, codex: { id: 'cx_bb', name: 'bridge build', ids: ['cx_bb', 'cx_bb_wt'] } } });
const MR = ws(KEY.mr, 'Model Ratings', { projects: { claude: { id: 'proj_mr', name: 'Model Ratings' } } });
// 参与名单里没有 Codex 的协作空间
const DOCS = collabWs(KEY.docs, 'docs', { collab: { agents: ['claude', 'agy'] } });
const ALL = [BB, MR, DOCS];
const BB_PATH = 'D:\\Notes\\bridge build';

test('不在任何协作空间里：设为协作空间，登记这个文件夹自己', () => {
  const st = switchState(ALL, 'claude', { id: 'proj_mr', path: 'D:\\Notes\\Model Ratings', name: 'Model Ratings' });
  assert.equal(st.state, 'off');
  assert.equal(st.path, 'D:\\Notes\\Model Ratings');
  assert.equal(st.name, 'Model Ratings');
  assert.equal(st.own, true);
  assert.deepEqual(switchBody(st), { path: 'D:\\Notes\\Model Ratings', on: true });
  assert.equal(switchNeedsConfirm(st), false, '开启不用确认');
});

test('没有目录、不是绝对路径：出不了这一项', () => {
  assert.equal(switchState(ALL, 'codex', { id: '', path: '' }), null);
  assert.equal(switchState(ALL, 'codex', { path: 'relative/dir' }), null);
  assert.equal(switchState(ALL, 'codex', null), null);
});

test('协作空间就是这个文件夹：取消，要先确认', () => {
  const st = switchState(ALL, 'claude', { id: 'proj_bb', path: BB_PATH });
  assert.equal(st.state, 'on');
  assert.equal(st.own, true);
  assert.equal(st.name, 'bridge build');
  assert.equal(st.key, KEY.bb);
  assert.deepEqual(switchBody(st), { path: BB.path, on: false });
  assert.equal(switchNeedsConfirm(st), true);
});

test('协作空间的子目录：也是取消，但 own 为假（确认框要写明关掉的是上级那个）', () => {
  const st = switchState(ALL, 'agy', { path: BB_PATH + '\\harness', name: 'harness' });
  assert.equal(st.state, 'on');
  assert.equal(st.own, false);
  assert.equal(st.name, 'bridge build');
  assert.equal(st.folder, 'harness');
  assert.deepEqual(switchBody(st), { path: BB.path, on: false });
});

test('worktree 项目按项目 id 归到主仓库的协作空间：算这个文件夹自己的', () => {
  const st = switchState(ALL, 'codex', { id: 'cx_bb_wt', path: 'C:\\Users\\u\\cb-worktree' });
  assert.equal(st.state, 'on');
  assert.equal(st.own, true);
  assert.equal(st.path, BB.path);
});

test('这一家不在参与名单里：加入（把这一家加进名单，别家不动）', () => {
  const st = switchState(ALL, 'codex', { path: 'D:\\Notes\\docs' });
  assert.equal(st.state, 'out');
  assert.deepEqual(st.agents, ['claude', 'agy', 'codex']);
  assert.deepEqual(switchBody(st), { path: DOCS.path, on: true, agents: ['claude', 'agy', 'codex'] });
  assert.equal(switchNeedsConfirm(st), false);
  // 名单里有的那一家看它是普通的协作空间
  assert.equal(switchState(ALL, 'agy', { path: 'D:\\Notes\\docs' }).state, 'on');
});

test('登记里的准确目录：先按路径、再按工作空间键认；对不上回空', () => {
  const st = switchState(ALL, 'codex', { id: 'cx_bb_wt', path: 'C:\\Users\\u\\cb-worktree' });
  const reg = [{ path: 'D:\\Notes\\Bridge Build', key: KEY.bb }, { path: 'D:\\Notes\\docs', key: KEY.docs }];
  assert.equal(registeredPath(st, reg), 'D:\\Notes\\Bridge Build', '盘符路径不分大小写');
  // 总览那一条的路径是 worktree 的（同键第一个登记的项目）：按键对回登记的主仓库目录
  const wt = { ...st, path: 'C:\\Users\\u\\cb-worktree' };
  assert.equal(registeredPath(wt, reg), 'D:\\Notes\\Bridge Build');
  assert.deepEqual(switchBody(wt, registeredPath(wt, reg)), { path: 'D:\\Notes\\Bridge Build', on: false });
  assert.equal(registeredPath(wt, null), '');
  assert.equal(registeredPath(wt, []), '');
  const off = switchState(ALL, 'claude', { path: 'D:\\Notes\\Model Ratings' });
  assert.equal(registeredPath(off, reg), '', '还不是协作空间的不用对');
  // 主仓库与它的 worktree 都登记了（键相同）：在 worktree 的项目上点取消，关的是 worktree 自己登记的那一个
  const both = [...reg, { path: 'C:\\Users\\u\\cb-worktree', key: KEY.bb }];
  assert.equal(registeredPath(st, both), 'C:\\Users\\u\\cb-worktree');
});

test('这一家不参与、而且只能凭项目 id 认出来的协作空间（worktree 归主仓库）：是「加入」，不是「设为」', () => {
  const W = collabWs(KEY.lab, 'lab', { collab: { agents: ['claude'] }, projects: { codex: { id: 'cx_lab', name: 'lab', ids: ['cx_lab', 'cx_lab_wt'] } } });
  const st = switchState([W], 'codex', { id: 'cx_lab_wt', path: 'C:\\Users\\u\\lab-worktree' });
  assert.equal(st.state, 'out');
  assert.equal(st.path, W.path);
  assert.deepEqual(st.agents, ['claude', 'codex']);
});

test('名字：没给就取路径最后一段', () => {
  assert.equal(leafName('D:\\Notes\\lab\\'), 'lab');
  assert.equal(switchState([], 'dimensio', { path: '/home/u/site' }).name, 'site');
});
