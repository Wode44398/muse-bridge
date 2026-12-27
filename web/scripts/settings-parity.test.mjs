// 在临时 git 仓库里走一遍：登记、搬走、被人改了、确认、挪起点。跑法：node --test web/scripts/settings-parity.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { UsageError, accept, add, blobs, driftAt, load, main, ofBatch, stale, take } from './settings-parity.mjs';
import { settingsDrift } from '../../scripts/release/request.mjs';

const OLD = 'web/src/old/甲 页.svelte', OTHER = 'web/src/old/b.js';

function repo(t, { autocrlf = false } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'parity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q'); git('config', 'user.email', 'x@example.com'); git('config', 'user.name', 'x'); git('config', 'core.autocrlf', String(autocrlf)); git('config', 'core.safecrlf', 'false');
  mkdirSync(path.join(root, 'web/src/old'), { recursive: true }); mkdirSync(path.join(root, 'web/src/settings/parity'), { recursive: true });
  const write = (f, s) => writeFileSync(path.join(root, f), s);
  const commit = () => { git('add', '-A'); git('commit', '-qm', 'x', '--no-verify'); return git('rev-parse', 'HEAD'); };
  write(OLD, 'one\ntwo\n'); write(OTHER, 'x\n');
  const start = commit();
  add(root, load(root), [OLD, OTHER], { name: 'device', batch: 'B3', from: start, what: '外观' });
  const run = async (...argv) => { const out = []; const code = await main(argv, { root, start, log: (s) => out.push(s) }); return { code, out: out.join('\n') }; };
  return { root, git, write, commit, run, start };
}

test('没搬走的旧文件随便改；搬走以后又被改就失败，说清写到哪一页、怎么确认', async (t) => {
  const { root, write, run } = repo(t);
  write(OLD, 'one\nchanged\n');
  assert.equal((await run()).code, 0);
  take(root, load(root), [OLD], { name: 'device', page: 'device/look', what: '明暗' });
  assert.equal((await run()).code, 0);
  write(OLD, 'one\nagain\n');
  const r = await run();
  assert.equal(r.code, 1);
  assert.match(r.out, /甲 页\.svelte 的内容已经搬到新设置页，它又被改了/);
  assert.match(r.out, /device\/look（明暗）：把同样的改动写进/);
  assert.match(r.out, /accept web\/src\/old\/甲 页\.svelte --page device\/look/);
  assert.equal((await run('check', OTHER)).code, 0, '点名了别的文件就只看它');
  assert.equal((await run('accept', OLD, '--page', 'device/look')).code, 0);
  assert.equal((await run()).code, 0);
  unlinkSync(path.join(root, OLD));
  assert.match((await run()).out, /这个文件却没有了/);
});

test('搬到几页的文件，每一页都要确认过', (t) => {
  const { root, write } = repo(t);
  take(root, load(root), [OLD], { name: 'device', page: 'device/look' });
  take(root, load(root), [OLD], { name: 'tail', page: 'tail/about' });
  assert.deepEqual(load(root).tail[OLD].batch, ['B3'], '记到别的清单时起点和批次照抄');
  write(OLD, 'changed\n');
  assert.throws(() => accept(root, load(root), [OLD]), /device\/look、tail\/about，每一页都要确认过/);
  accept(root, load(root), [OLD], { page: 'tail/about' });
  assert.deepEqual(stale(root, load(root)).map((x) => x.page), ['device/look']);
});

test('暂存区和某个提交分开看', async (t) => {
  const { root, git, write, commit, run } = repo(t);
  take(root, load(root), [OLD], { name: 'device', page: 'device/look' });
  const good = commit();
  write(OLD, 'changed\n');
  assert.equal((await run('--staged')).code, 0, '改了还没暂存');
  git('add', OLD);
  assert.equal((await run('--staged')).code, 1);
  const bad = commit();
  assert.equal((await run('--at', good)).code, 0);
  assert.equal((await run('--at', bad)).code, 1);
});

test('提交钩子：只拦这次暂存的，记录要一起暂存；并冲突时不替另一边拦', async (t) => {
  const { root, git, write, commit, run } = repo(t);
  take(root, load(root), [OLD], { name: 'device', page: 'device/look' });
  commit();
  write(OLD, 'changed\n');
  assert.equal((await run('hook')).code, 0, '没暂存');
  git('add', OLD);
  const r = await run('hook');
  assert.equal(r.code, 1); assert.match(r.out, /accept .* --page device\/look --staged/);
  await run('accept', OLD, '--page', 'device/look');
  assert.equal((await run('hook')).code, 1, '记录改了，没一起暂存');
  git('add', '-A');
  assert.equal((await run('hook')).code, 0);
  git('reset', '-q', '--hard');

  const base = git('rev-parse', 'HEAD');
  write(OLD, 'theirs\n'); write(OTHER, 'theirs\n'); commit();
  const theirs = git('rev-parse', 'HEAD');
  write('note.txt', 'x'); git('add', 'note.txt');
  assert.equal((await run('hook')).code, 0, '别人早先漏下的，和这次提交无关');
  git('reset', '-q', '--hard', base);
  write(OTHER, 'mine\n'); commit();
  assert.throws(() => git('merge', '-q', theirs));
  write(OTHER, 'both\n'); git('add', '-A');
  assert.equal((await run('hook')).code, 0, '旧文件是另一边改的');
  write(OLD, 'mine too\n'); git('add', '-A');
  assert.equal((await run('hook')).code, 1, '并的时候自己又改了');
});

test('同一个旧文件、同一份记录里混着别人没提交的改动：照提示做就能提交，别人的不带上', async (t) => {
  const { root, git, write, commit, run } = repo(t);
  const body = Array.from({ length: 20 }, (_, i) => `line ${i}\n`), REC = 'web/src/settings/parity/device.json';
  write(OLD, body.join('')); commit();
  take(root, load(root), [OLD], { name: 'device', page: 'device/look' });
  commit();
  const mine = body.with(2, 'mine\n');
  write(OLD, mine.join('')); git('add', OLD);
  write(OLD, mine.with(15, 'others\n').join(''));
  add(root, load(root), [OTHER], { name: 'device', batch: 'B9', from: 'HEAD' });   // 别人正在改同一份记录
  const r = await run('hook');
  assert.equal(r.code, 1);
  await run(...follow(r.out, 'accept'));
  assert.equal((await run('hook')).code, 0, '不用再 git add');
  assert.doesNotMatch(git('diff', '--cached', '--', REC), /B9/, '别人改的那几条没有带进来');
  assert.match(readFileSync(path.join(root, REC), 'utf8'), /B9/, '也没有冲掉');
  git('commit', '-qm', 'x', '--no-verify');
  assert.equal((await run('--at', 'HEAD')).code, 0);
  assert.equal((await run()).code, 1, '别人那几行还没写进新页，照样提醒他');
  git('add', OLD); const again = await run('hook');
  assert.equal(again.code, 1);
  await run(...follow(again.out, 'accept'));
  assert.deepEqual([(await run('hook')).code, (await run()).code], [0, 0], '轮到他提交，同样照提示做一遍');
});

/** 带真钩子的仓库：旧文件在钩子认的目录里，已经搬走 */
function hooked(t) {
  const r = repo(t), f = 'web/src/components/settings/A.svelte';
  mkdirSync(path.join(r.root, 'web/src/components/settings'), { recursive: true }); mkdirSync(path.join(r.root, 'web/scripts'), { recursive: true });
  copyFileSync(new URL('./settings-parity.mjs', import.meta.url), path.join(r.root, 'web/scripts/settings-parity.mjs'));
  r.write(f, 'one\n'); r.commit();
  take(r.root, { device: { [f]: { from: 'x', batch: ['B3'] } } }, [f], { name: 'device', page: 'device/look' });
  r.commit();
  writeFileSync(path.join(r.root, '.git/hooks/pre-commit'), readFileSync(new URL('../../scripts/git-hooks/pre-commit', import.meta.url), 'utf8').replaceAll('\r\n', '\n'), { mode: 0o755 });
  const tryCommit = (...a) => { try { r.git('commit', '-qm', 'y', ...a); return ''; } catch (e) { return String(e.stdout) + e.stderr; } };
  return { ...r, f, tryCommit };
}
for (const [how, args] of [['commit -a', (f) => ['-a']], ['commit <文件>', (f) => ['--', f]]]) {
  test(`用 ${how} 提交被拦：没暂存就 accept --staged 会报错并说清怎么做，照提示做能提交`, async (t) => {
    const { git, write, run, f, tryCommit } = hooked(t);
    write(f, 'changed\n');
    const out = tryCommit(...args(f));
    assert.match(out, /先 git add/); assert.match(out, /不带 -a/); assert.match(out, /不带文件路径/);
    const was = git('status', '--porcelain');
    await assert.rejects(run(...follow(out, 'accept')), (e) => e instanceof UsageError && /暂存区里没有 .*A\.svelte 的改动/.test(e.message) && e.message.includes(`git add ${f}`));
    assert.equal(git('status', '--porcelain'), was, '什么都没记');
    git('add', f);
    assert.equal((await run(...follow(out, 'accept'))).code, 0);
    assert.equal(tryCommit(), '');
    assert.equal(git('status', '--porcelain'), '');
    assert.equal((await run()).code, 0);
  });
}

test('记录文件自己也有冲突：说清是哪一份、怎么办，不抛调用栈', async (t) => {
  const { git, write, commit, run } = repo(t), REC = 'web/src/settings/parity/device.json';
  write(OLD, 'one\ntwo\n'); await run('add', OLD, '--to', 'device', '--batch', 'B3');
  const root = git('rev-parse', '--show-toplevel');
  take(root, load(root), [OLD], { name: 'device', page: 'device/look' });
  const base = commit();
  write(OLD, 'theirs\ntwo\n'); await run('accept', OLD); commit();
  const theirs = git('rev-parse', 'HEAD');
  git('reset', '-q', '--hard', base);
  write(OLD, 'mine\ntwo\n'); await run('accept', OLD); commit();
  assert.throws(() => git('cherry-pick', theirs));
  write(OLD, 'both\ntwo\n'); git('add', OLD);
  for (const argv of [['accept', OLD, '--staged'], ['accept', OLD]]) {
    await assert.rejects(run(...argv), (e) => e instanceof UsageError && e.message.includes(REC) && /冲突/.test(e.message), argv.join(' '));
  }
  git('checkout', '--ours', '--', REC); git('add', REC);
  await run('accept', OLD, '--staged');
  assert.equal((await run('hook')).code, 0);
});

test('拣选有冲突、解决后再提交：被拣的提交改过的不拦，另外自己又改的照拦', async (t) => {
  const { root, git, write, commit, run } = repo(t);
  take(root, load(root), [OLD], { name: 'device', page: 'device/look' });
  take(root, load(root), [OTHER], { name: 'device', page: 'device/look' });
  const base = commit();
  write(OLD, 'theirs\ntwo\n'); write('note.txt', 'theirs\n'); commit();
  const theirs = git('rev-parse', 'HEAD');
  git('reset', '-q', '--hard', base);
  write('note.txt', 'mine\n'); commit();
  assert.throws(() => git('cherry-pick', theirs));
  write('note.txt', 'both\n'); git('add', '-A');
  assert.equal((await run('hook')).code, 0);
  write(OTHER, 'mine too\n'); git('add', '-A');
  assert.equal((await run('hook')).code, 1);
});

test('钩子脚本先按路径筛一遍：登记过的旧文件都要在它认的目录里', () => {
  const src = readFileSync(new URL('../../scripts/git-hooks/pre-commit', import.meta.url), 'utf8');
  const re = new RegExp(/grep -qE '([^']+)'/.exec(src)[1]);
  for (const f of Object.values(load()).flatMap((x) => Object.keys(x))) assert.match(f, re);
});

test('登记发版时的提醒：写明哪个文件、哪次提交、哪一页；读的是那个提交里的记录，核对出错也不拦', async (t) => {
  const { root, git, write, commit } = repo(t);
  take(root, load(root), [OLD], { name: 'device', page: 'device/look' });
  const good = commit();
  write(OLD, 'changed\n'); git('add', '-A'); git('commit', '-qm', '改外观', '--no-verify');
  const bad = git('rev-parse', 'HEAD');
  write(OTHER, 'later\n'); const later = commit();
  accept(root, load(root), [OLD], { page: 'device/look' });
  assert.deepEqual(await settingsDrift(root, good), []);
  const [line, ...rest] = await settingsDrift(root, later);
  assert.equal(rest.length, 0);
  assert.match(line, /甲 页\.svelte/); assert.ok(line.includes(bad.slice(0, 7)) && line.includes('改外观')); assert.match(line, /device\/look/);
  assert.equal(driftAt(root, git('rev-parse', 'HEAD~3')).length, 0, '还没有记录的老提交');
  assert.match((await settingsDrift(path.join(root, '没有'), bad))[0], /没能核对/);
});

test('工作区换行不同不算改动', (t) => {
  const { root, write } = repo(t, { autocrlf: true });
  const was = blobs(root, [OLD], { at: 'HEAD' }).get(OLD);
  write(OLD, 'one\r\ntwo\r\n');
  assert.equal(blobs(root, [OLD]).get(OLD), was);
});

test('diff 列出这一批从起点到现在的改动；挪起点以后从新的提交算', async (t) => {
  const { root, write, commit, run } = repo(t);
  write(OLD, 'one\nthree\n');
  const r = await run('diff', 'b3');
  assert.match(r.out, /外观/); assert.match(r.out, /\+three/); assert.match(r.out, /2 个旧文件，清点以后改过 1 个/);
  const to = commit();
  await run('rebase', OLD, '--to', to);
  assert.match((await run('diff', 'B3')).out, /改过 0 个/);
  assert.equal(ofBatch(load(root), 'B3a').length, 2, 'B2a、B2b 这种分次合入的认同一批');
  await assert.rejects(run('diff', 'B9'), /没有「B9」这一批/);
});

test('写错用法时不动记录', async (t) => {
  const { root, run } = repo(t);
  const file = path.join(root, 'web/src/settings/parity/device.json');
  const was = readFileSync(file, 'utf8');
  for (const argv of [['take', OLD], ['accept', OLD], ['accept', 'web/none.js'], ['rebase', OLD], ['rebase', OLD, '--to', '没有的提交'], ['add', OLD], ['add', 'web/none.js', '--to', 'device', '--batch', 'B3'], ['mv', OLD], ['mv', OLD, OTHER], ['drop', OLD], ['diff'], ['--nope'], ['take', OLD, '--page']]) {
    await assert.rejects(run(...argv), UsageError, argv.join(' '));
  }
  assert.throws(() => take(root, load(root), ['web/src/old/none.js'], { name: 'device', page: 'x/y' }), UsageError);
  assert.equal(readFileSync(file, 'utf8'), was);
});

/** 检查提示里给的那条命令，把占位换掉照着跑一遍 */
const follow = (out, verb, fill = {}) => {
  const line = out.split('\n').find((l) => l.includes(`settings-parity.mjs ${verb} `));
  assert.ok(line, `提示里没有 ${verb}：${out}`);
  const words = line.slice(line.indexOf(`${verb} `)).trim();
  return Object.entries(fill).reduce((s, [k, v]) => s.replace(k, v), words).split(/ (?=--|web\/)|(?<=--\S+) /);
};

test('清点以后新加的旧文件：检查拦下来，照提示登记就过；开工前的 diff 从头列出它', async (t) => {
  const { root, write, commit, run } = repo(t);
  mkdirSync(path.join(root, 'web/src/components/settings/ios'), { recursive: true });
  const NEW = 'web/src/components/settings/ios/NewThing.svelte';
  write(NEW, 'fresh\n'); write('web/src/components/settings/ios/x.test.js', ''); write('web/src/components/settings/ios/x.css', '');
  const r = await run();
  assert.equal(r.code, 1);
  assert.match(r.out, /NewThing\.svelte 是旧设置目录里的新文件/); assert.doesNotMatch(r.out, /x\.(test|css)/);
  assert.equal((await run('--staged')).code, 0, '提交钩子只看搬走的');
  await run(...follow(r.out, 'add', { '<清单名>': 'device', '<批次>': 'B3' }));
  assert.equal((await run()).code, 0, '还没提交也能登记');
  assert.match((await run('diff', 'B3')).out, /NewThing\.svelte[^]*新文件，还没加进 git[^]*改过 1 个/);
  const at = commit();
  assert.match((await run('diff', 'B3')).out, /\+fresh/, '提交以后整个文件都算清点以后的改动');
  await assert.rejects(run('add', NEW, '--to', 'device', '--batch', 'B4', '--from', `${at}~1`), /里没有 .*NewThing/, '点名了提交就必须在里面');
  await run('add', OTHER, '--to', 'tail', '--batch', 'B4', '--from', at);
  assert.equal(load(root).tail[OTHER].from, at.slice(0, 12));
});

test('搬走以后改名：照提示把记录搬过去，diff 仍接得上改名前', async (t) => {
  const { root, git, write, commit, run } = repo(t);
  const body = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n') + '\n', NOW = 'web/src/old/A2.svelte';
  write(OLD, body); const from = commit(); await run('rebase', OLD, '--to', from);
  take(root, load(root), [OLD], { name: 'device', page: 'device/look' });
  take(root, load(root), [OLD], { name: 'tail', page: 'tail/about' });
  commit();
  await assert.rejects(run('mv', OLD, 'web/src/old/A2.svelte'), /还在，没有改名/);
  git('mv', OLD, NOW);
  const r = await run();
  assert.equal(r.code, 1);
  assert.match(r.out, /这个文件却没有了/); assert.doesNotMatch(r.out, /accept/, '不许提示一条必然报错的命令');
  await assert.rejects(run('accept', OLD, '--page', 'device/look'), /改了名用 mv，删掉了用 drop/);
  await run(...follow(r.out, 'mv', { '<新路径>': NOW }));
  assert.equal((await run()).code, 0, '几份记录一起跟过去');
  assert.deepEqual([load(root).device[OLD], load(root).tail[OLD]], [undefined, undefined]);
  write(NOW, body.replace('line 3\n', 'line three\n'));
  assert.equal((await run()).code, 1, '改名以后又改了照样拦');
  const d = (await run('diff', 'B3')).out;
  assert.match(d, /\+line three/); assert.doesNotMatch(d, /[-+]line 7/);
  const to = commit(); await run('rebase', NOW, '--to', to);
  assert.equal(load(root).device[NOW].was, undefined);
  renameSync(path.join(root, NOW), path.join(root, 'web/src/old/A3.svelte'));
  await run('mv', NOW, 'web/src/old/A3.svelte');
  await run('mv', 'web/src/old/A3.svelte', NOW).catch((e) => assert.match(e.message, /还在/));
  assert.equal(load(root).device['web/src/old/A3.svelte'].was, NOW);
});

test('搬走以后删掉：一页一页确认，全确认完才能把整条记录去掉', async (t) => {
  const { root, run } = repo(t);
  take(root, load(root), [OLD], { name: 'device', page: 'device/look' });
  take(root, load(root), [OLD], { name: 'tail', page: 'tail/about' });
  await assert.rejects(run('drop', OLD, '--page', 'device/look'), /还在，不能当成删掉了/);
  unlinkSync(path.join(root, OLD));
  const r = await run();
  await assert.rejects(run('drop', OLD), /device\/look、tail\/about，每一页都要确认过/);
  await run(...follow(r.out, 'drop'));
  assert.equal((await run()).code, 1);
  await run('drop', OLD, '--page', 'tail/about');
  assert.equal((await run()).code, 0);
  assert.match((await run('diff', 'B3')).out, /-one/, '没开工的批次仍看得到它没了');
  await run('drop', OLD);
  assert.deepEqual([load(root).device[OLD], load(root).tail[OLD]], [undefined, undefined]);
});

test('--changed：只有这次改的算失败，别人留下的只提醒', async (t) => {
  const { root, write, run } = repo(t);
  take(root, load(root), [OLD], { name: 'device', page: 'device/look' });
  write(OLD, 'changed\n');
  mkdirSync(path.join(root, 'web/src/lib/settings'), { recursive: true });
  write('web/src/lib/settings/new.js', '');
  const r = await run('--changed', OTHER);
  assert.deepEqual([r.code, /^提醒：另有 2 个旧设置文件/.test(r.out)], [0, true]);
  assert.equal((await run('--changed')).code, 0, '一个旧文件都没改到');
  const mine = await run('--changed', OLD);
  assert.equal(mine.code, 1); assert.match(mine.out, /它又被改了/); assert.match(mine.out, /提醒：另有 1 个/);
  assert.equal((await run()).code, 1, '不带就看全部');
});

test('仓库里本来就存成 CRLF 的文件，没改过就不算改过', (t) => {
  const { root, git, write, commit } = repo(t);
  const f = 'web/src/old/crlf.js';
  write(f, 'a\r\nb\r\n'); commit();
  git('config', 'core.autocrlf', 'true');
  assert.equal(git('status', '--porcelain', '--', f), '');
  const inGit = blobs(root, [f], { at: 'HEAD' }).get(f);
  assert.equal(blobs(root, [f]).get(f), inGit);
  write(f, 'a\r\nc\r\n');
  assert.notEqual(blobs(root, [f]).get(f), inGit);
});
