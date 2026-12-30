import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs, { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sanitizeSessionThinking } from './session-sanitize.mjs';

const MB = 1 << 20;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sanitize-'));
mock.method(console, 'warn', () => {});
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
test.afterEach(() => mock.restoreAll());
test.beforeEach(() => mock.method(console, 'warn', () => {}));

let n = 0;
/** 造一份早就没人写的转录；fresh = 刚写下的（清理会先等它安静下来）。 */
function make(content, { fresh = false } = {}) {
  const f = path.join(dir, `s${n++}.jsonl`);
  fs.writeFileSync(f, content);
  if (!fresh) fs.utimesSync(f, 1000, 1000);
  return f;
}
const read = (f) => fs.readFileSync(f, 'utf8');
const leftovers = (f) => fs.readdirSync(dir).filter((x) => x.startsWith(path.basename(f) + '.'));

const row = (type, uuid, parentUuid, content, more) => JSON.stringify({ parentUuid, uuid, type, message: { role: type, content }, ...more });
const gone = { type: 'thinking', thinking: '', signature: 'c2ln' };
const sealed = { type: 'redacted_thinking', data: 'ZGF0YQ==' };
const text = (t) => ({ type: 'text', text: t });
const user = (id, parent, t = '你好') => row('user', id, parent, [text(t)]);
const dead = (id, parent, block = gone) => row('assistant', id, parent, [block]);
const answer = (id, parent, t = '答') => row('assistant', id, parent, [text(t)]);
/** 一轮：用户 → 空思考 → 回答。接在 parent 后面，返回 [行…]，最后一条是 `${k}a`。 */
const turn = (k, parent, t) => [user(`${k}u`, parent, t), dead(`${k}t`, `${k}u`), answer(`${k}a`, `${k}t`)];
/** 大约 bytes 这么长、没有死块的历史，最后一条的 uuid 是 'h'。 */
function history(bytes) {
  const rows = [];
  for (let size = 0, i = 0; size < bytes; i++) { const r = row('user', `h${i}`, i ? `h${i - 1}` : null, [{ type: 'tool_result', content: '图'.repeat(30000) }]); rows.push(r); size += Buffer.byteLength(r); }
  rows.push(answer('h', `h${rows.length - 1}`));
  return rows;
}
const file = (rows, end = '\n') => rows.join('\n') + end;

// 参照：整份解析的朴素做法，新实现的结果必须与它逐条相等。
function reference(raw) {
  const isDead = (b) => b && (b.type === 'thinking' || b.type === 'redacted_thinking') && !((b.thinking || b.text || '').length) && (b.signature || b.data);
  const up = new Map(), out = [];
  const items = raw.split('\n').map((l) => { try { return { l, o: JSON.parse(l) }; } catch { return { l, o: null }; } });
  for (const it of items) {
    const c = it.o?.message?.content;
    if (!Array.isArray(c) || !c.some(isDead)) continue;
    it.o.message.content = c.filter((b) => !isDead(b));
    if (!it.o.message.content.length) { it.drop = true; up.set(it.o.uuid, it.o.parentUuid ?? null); }
  }
  for (const it of items) {
    if (it.drop) continue;
    if (it.o) while (up.has(it.o.parentUuid)) it.o.parentUuid = up.get(it.o.parentUuid);
    out.push(it.o || it.l.replace(/\r$/, ''));
  }
  return out;
}
const parsed = (raw) => raw.split('\n').map((l) => { try { return JSON.parse(l); } catch { return l.replace(/\r$/, ''); } });

/** 记下对会话文件与临时文件的读写位置。 */
async function trackIo(f) {
  const fh = await fsp.open(f, 'r');
  const proto = Object.getPrototypeOf(fh);
  await fh.close();
  const io = { reads: [], writes: [], truncates: [] };
  const { read: readOrig } = proto, { writeSync, ftruncateSync } = fs;
  mock.method(proto, 'read', function (b, o, len, pos) { io.reads.push([pos, len]); return readOrig.call(this, b, o, len, pos); });
  mock.method(fs, 'writeSync', (fd, b, o, len, pos) => { io.writes.push([pos, len]); return writeSync(fd, b, o, len, pos); });
  mock.method(fs, 'ftruncateSync', (fd, len) => { io.truncates.push(len); return ftruncateSync(fd, len); });
  return io;
}
const total = (list) => list.reduce((s, [, len]) => s + len, 0);
/** 接下来头 times 次调用 fs[name] 之前（或之后）做一件事。 */
function around(name, times, act, when = 'before') {
  const orig = fs[name];
  let left = times;
  return mock.method(fs, name, (...a) => {
    const hit = left > 0 && left--;
    if (hit && when === 'before') act();
    const r = orig(...a);
    if (hit && when === 'after') act();
    return r;
  });
}

test('与整份解析的结果逐条相等：各种形状', async () => {
  const cases = {
    整行: turn('1', null),
    混合: [user('u', null), row('assistant', 'm', 'u', [gone, text('留下'), sealed]), answer('a', 'm')],
    连续死块: [user('u', null), dead('t1', 'u'), dead('t2', 't1', sealed), dead('t3', 't2'), answer('a', 't3')],
    子行在父行前: [user('u', null), answer('a', 't'), dead('t', 'u')],
    首行就是死块: [dead('t', null), answer('a', 't')],
    坏行与空行: [user('u', null), '{坏的 "thinking"', '', dead('t', 'u'), answer('a', 't')],
    有字的思考不动: [user('u', null), row('assistant', 'k', 'u', [{ type: 'thinking', thinking: '在想', signature: 's' }]), dead('t', 'k'), answer('a', 't')],
    里层也有parentUuid: [user('u', null), dead('t', 'u'), row('user', 'x', 'u', [text('x')], { toolUseResult: { parentUuid: 't' } }), answer('a', 't')],
  };
  for (const [name, rows] of Object.entries(cases)) for (const end of ['\n', '', '\n{"type":"user","uuid":"半'])
    for (const eol of ['\n', '\r\n']) {
      const raw = rows.join(eol) + (end.startsWith('\n') ? eol + end.slice(1) : end);
      const f = make(raw);
      const r = await sanitizeSessionThinking(f);
      assert.equal(r.ok, true, name);
      const want = reference(raw);
      // 末行整行删掉时，参照留的是上一行不带换行，新实现留着换行：都是合法的行
      const strip = (list) => list.filter((x) => x !== '');
      assert.deepEqual(strip(parsed(read(f))), strip(want), `${name} 结尾 ${JSON.stringify(end)} 换行 ${JSON.stringify(eol)}`);
      assert.equal(read(f).includes('"signature":"c2ln"') || read(f).includes('ZGF0YQ=='), false, name);
      assert.deepEqual(leftovers(f), []);
    }
});

test('没受影响的行按原字节留下，不重新序列化', async () => {
  const odd = '{ "uuid":"o",  "parentUuid":"u", "type":"user", "n":1.0, "message":{"content":"\\u4f60"} }';
  const quoting = user('q', 'o', '正文里提到 "thinking" 和 "signature":"x" 与 "parentUuid":"t"');
  const f = make(file([user('u', null), odd, quoting, dead('t', 'q'), answer('a', 't')]));
  assert.deepEqual(await sanitizeSessionThinking(f), { ok: true, touched: 1, dropped: 1 });
  assert.deepEqual(read(f).split('\n'), [user('u', null), odd, quoting, answer('a', 'q'), '']);
});

test('没有死块：文件一个字节、修改时间都不动', async () => {
  const f = make(file([user('u', null), answer('a', 'u')]));
  assert.deepEqual(await sanitizeSessionThinking(f), { ok: true, touched: 0, dropped: 0 });
  assert.equal(fs.statSync(f).mtimeMs, 1000_000);
});

test('文件不存在或为空', async () => {
  assert.deepEqual(await sanitizeSessionThinking(path.join(dir, '没有.jsonl')), { ok: false, reason: 'unreadable' });
  const f = make('');
  assert.deepEqual(await sanitizeSessionThinking(f), { ok: true, touched: 0, dropped: 0 });
  assert.equal(read(f), '');
});

test('大文件：处理期间事件循环一直在转', async () => {
  const f = make(file([...turn('1', null), ...history(24 * MB)]));
  let ticks = 0, on = true;
  const spin = () => { ticks++; if (on) setImmediate(spin); };
  setImmediate(spin);
  try {
    const p = sanitizeSessionThinking(f);
    assert.ok(p instanceof Promise);
    assert.equal((await p).dropped, 1);
  } finally { on = false; }
  assert.ok(ticks > 20, `只转了 ${ticks} 圈`);
});

test('清理 → 追加带死块的新行 → 再清理：第二次的读写都只落在末尾一段', async () => {
  const f = make(file([...history(20 * MB), ...turn('1', 'h')]));
  assert.deepEqual(await sanitizeSessionThinking(f), { ok: true, touched: 1, dropped: 1 });
  const size = fs.statSync(f).size;
  const want = reference(read(f) + file(turn('2', '1a')));
  fs.appendFileSync(f, file(turn('2', '1a')));

  const io = await trackIo(f);
  assert.deepEqual(await sanitizeSessionThinking(f), { ok: true, touched: 1, dropped: 1 });
  assert.ok(Math.min(...io.reads.map(([p]) => p)) >= size - 2 * MB, '往前多读了');
  assert.ok(total(io.reads) < 4 * MB, `读了 ${total(io.reads)} 字节`);
  assert.ok(io.writes.length && Math.min(...io.writes.map(([p]) => p)) >= size);
  assert.ok(total(io.writes) < 10_000);
  assert.ok(Math.min(...io.truncates) >= size);
  assert.deepEqual(parsed(read(f)), want);

  io.reads.length = 0;
  assert.deepEqual(await sanitizeSessionThinking(f), { ok: true, touched: 0, dropped: 0 });
  assert.equal(io.reads.length, 0, '没变过的文件不用再读');
});

test('首次整份重写之后，下一次同样只动末尾', async () => {
  const f = make(file([...turn('1', null), ...history(20 * MB)]));
  assert.equal((await sanitizeSessionThinking(f)).dropped, 1);
  const size = fs.statSync(f).size;
  fs.appendFileSync(f, file(turn('2', 'h')));
  const io = await trackIo(f);
  assert.equal((await sanitizeSessionThinking(f)).dropped, 1);
  assert.ok(total(io.reads) < 4 * MB);
  assert.ok(io.writes.length && Math.min(...io.writes.map(([p]) => p)) >= size);
});

test('扫过的部分被别人改写过：从头再扫，不漏', async () => {
  // 开头的死块要离末尾 1MB 以上：只改末尾那一档会往前多看 1MB，近处漏扫的会被它顺手清掉，看不出来
  const f = make(file([user('u', null), ...history(MB)]));
  await sanitizeSessionThinking(f);
  const rows = [...turn('1', null), ...history(3 * MB), ...turn('2', 'h')];
  fs.writeFileSync(f, file(rows));
  assert.equal((await sanitizeSessionThinking(f)).dropped, 2);
  assert.deepEqual(parsed(read(f)), reference(file(rows)));
});

// —— 期间有新内容写进来 ——
const small = () => [user('u', null, '开头'), ...turn('1', 'u')];
const large = () => [...turn('1', null), ...history(18 * MB)];

test('只改末尾：核对之前有人追加 → 重读再来，两边的内容都在', async () => {
  const f = make(file(small()));
  const want = reference(file([...small(), ...turn('2', '1a')]));
  around('fstatSync', 1, () => fs.appendFileSync(f, file(turn('2', '1a'))));
  assert.deepEqual(await sanitizeSessionThinking(f), { ok: true, touched: 2, dropped: 2 });
  assert.deepEqual(parsed(read(f)), want);
});

test('只改末尾：写入与截断之间别的进程追加 → 先还原再重来，不丢新行', async () => {
  const f = make(file(small()));
  const want = reference(file([...small(), ...turn('2', '1a')]));
  around('writeSync', 1, () => fs.appendFileSync(f, file(turn('2', '1a'))), 'after');
  assert.deepEqual(await sanitizeSessionThinking(f), { ok: true, touched: 2, dropped: 2 });
  assert.deepEqual(parsed(read(f)), want);
});

test('只改末尾：一直有人在写 → 放弃这一次，原内容与追加的内容都完好', async () => {
  const f = make(file(small()));
  let want = read(f);
  around('fstatSync', 99, () => { fs.appendFileSync(f, answer('x', 'u') + '\n'); want += answer('x', 'u') + '\n'; });
  const r = await sanitizeSessionThinking(f);
  assert.equal(r.ok, false);
  assert.equal(read(f), want);
});

test('写的一方还没停：先不动手，停下来之后才改', async () => {
  for (const rows of [small(), large()]) {
    const f = make(file(rows), { fresh: true });
    const t = setInterval(() => fs.appendFileSync(f, answer('x', 'u') + '\n'), 40);
    const io = await trackIo(f), rename = mock.method(fs, 'renameSync');
    try { assert.equal((await sanitizeSessionThinking(f)).ok, false); } finally { clearInterval(t); }
    assert.equal(io.writes.length + rename.mock.callCount(), 0);
    assert.equal((await sanitizeSessionThinking(f)).dropped, 1);
    mock.restoreAll();
  }
});

test('只改末尾：写入或截断报错 → 还原成原内容', async () => {
  for (const name of ['writeSync', 'ftruncateSync']) {
    const f = make(file(small()));
    const before = read(f);
    const orig = fs[name];
    let left = 1;
    const m = mock.method(fs, name, (...a) => {
      if (left-- > 0) { if (name === 'writeSync') orig(a[0], a[1], a[2], 10, a[4]); throw Object.assign(new Error('x'), { code: 'EIO' }); }
      return orig(...a);
    });
    assert.deepEqual(await sanitizeSessionThinking(f), { ok: false, reason: 'EIO' });
    m.mock.restore();
    assert.equal(read(f), before, name);
  }
});

test('只改末尾：进程死在写入与截断之间，磁盘上是完整的新内容，只多一串空行', async () => {
  const rows = [...small(), ...turn('2', '1a'), ...turn('3', '2a')];
  const f = make(file(rows));
  // 看的是截断那一刻的文件；让截断报错看不到它，因为那样会走到「写回旧内容」
  let killed = null;
  around('ftruncateSync', 1, () => { killed = read(f); });
  assert.equal((await sanitizeSessionThinking(f)).dropped, 3);
  assert.equal(Buffer.byteLength(killed), Buffer.byteLength(file(rows)));
  assert.deepEqual(killed.split('\n').filter(Boolean).map((l) => JSON.parse(l)), reference(file(rows)).filter((x) => x !== ''));
});

test('重新序列化后反而变长：不就地写，改走整份重写', async () => {
  // 1e20 写回来是 100000000000000000000，多出来的比删掉的思考块还长
  const long = JSON.stringify({ parentUuid: 'u', uuid: 'm', type: 'assistant', message: { role: 'assistant', content: [gone, text('留下')] }, nums: 0 })
    .replace('"nums":0', `"nums":[${Array(40).fill('1e20')}]`);
  const rows = [user('u', null), long, answer('a', 'm')];
  const f = make(file(rows));
  const io = await trackIo(f), rename = mock.method(fs, 'renameSync');
  assert.deepEqual(await sanitizeSessionThinking(f), { ok: true, touched: 1, dropped: 0 });
  assert.ok(fs.statSync(f).size > Buffer.byteLength(file(rows)));
  assert.equal(io.writes.length, 0);
  assert.equal(rename.mock.callCount(), 1);
  assert.deepEqual(parsed(read(f)), reference(file(rows)));
});

test('整份重写：抄写途中原文件被换掉或被就地改写 → 放弃这一次，留下的是对方写的内容', async () => {
  // 都比原来长，只看大小会以为是追加
  const theirs = {
    整体后移: file([user('z', null, '另一份'), ...large()]),
    只改了开头: file([...large(), ...turn('2', 'h')]).replace('"text":"你好"', '"text":"您好"'),
  };
  const acts = {
    换掉: (f, x) => { fs.writeFileSync(`${f}.new`, x); fs.rmSync(f); fs.renameSync(`${f}.new`, f); },
    就地改写: (f, x) => fs.writeFileSync(f, x),
  };
  for (const [how, x] of Object.entries(theirs)) for (const [name, act] of Object.entries(acts)) for (const at of [1, 9]) {
    const f = make(file(large()));
    const fh = await fsp.open(f, 'r');
    const proto = Object.getPrototypeOf(fh);
    await fh.close();
    const { write } = proto;
    let calls = 0;
    mock.method(proto, 'write', async function (...a) {
      const r = await write.apply(this, a);
      if (++calls === at) act(f, x);
      return r;
    });
    const label = `${name} ${how} 第 ${at} 次写入之后`;
    assert.equal((await sanitizeSessionThinking(f)).ok, false, label);
    mock.restoreAll();
    assert.ok(read(f) === x, label);
    assert.deepEqual(leftovers(f), [], label);
    fs.rmSync(f);
  }
});

test('整份重写：抄完、换上去之前有人追加 → 追平再换；追进来的死块下一次清掉', async () => {
  const f = make(file(large()));
  const added = turn('2', 'h');
  around('statSync', 1, () => fs.appendFileSync(f, file(added)));
  const want = reference(file(large()));
  assert.deepEqual(await sanitizeSessionThinking(f), { ok: true, touched: 1, dropped: 1 });
  assert.deepEqual(parsed(read(f)), [...want.slice(0, -1), ...added.map((x) => JSON.parse(x)), '']);
  assert.equal((await sanitizeSessionThinking(f)).dropped, 1);
  assert.deepEqual(parsed(read(f)), reference(file([...large(), ...added])));
  assert.deepEqual(leftovers(f), []);
});

test('整份重写：一直有人在写 → 放弃这一次，原文件完好、临时文件已删', async () => {
  const f = make(file(large()));
  let want = read(f);
  around('statSync', 99, () => { fs.appendFileSync(f, answer('x', 'h') + '\n'); want += answer('x', 'h') + '\n'; });
  assert.equal((await sanitizeSessionThinking(f)).ok, false);
  assert.equal(read(f), want);
  assert.deepEqual(leftovers(f), []);
});

test('整份重写：末尾停在半行上，半行原样留着，写完之后接得上', async () => {
  const last = answer('late', 'h', '写到一半的字');
  const cut = Buffer.from(last).subarray(0, Buffer.byteLength(last) - 25);   // 停在多字节字符附近
  const f = make(Buffer.concat([Buffer.from(file(large())), cut]));
  assert.equal((await sanitizeSessionThinking(f)).dropped, 1);
  fs.appendFileSync(f, Buffer.from(last + '\n').subarray(cut.length));
  assert.deepEqual(parsed(read(f)), reference(file([...large(), last])));
});

test('末尾的半行正在写：等它写完再改，指向死块的 parentUuid 也接好', async () => {
  for (const rows of [[user('u', null), dead('t', 'u')], [...large(), dead('t', 'h')]]) {
    const last = answer('a', 't', '好');
    const f = make(file(rows) + last.slice(0, 40), { fresh: true });
    setTimeout(() => fs.appendFileSync(f, last.slice(40) + '\n'), 700);   // 早过了「刚有人写过」的那一小会儿
    assert.equal((await sanitizeSessionThinking(f)).ok, true);
    assert.deepEqual(parsed(read(f)).at(-2).parentUuid, rows.length === 2 ? 'u' : 'h');
    assert.equal(read(f).trimEnd().split('\n').length, rows.length === 2 ? 2 : rows.length - 1);
  }
});

// —— 换不上去 ——
const eperm = () => Object.assign(new Error('EPERM'), { code: 'EPERM' });

test('rename 先失败后成功：重试期间追加的行也在', async () => {
  const f = make(file(large()));
  const orig = fs.renameSync;
  let left = 2;
  const m = mock.method(fs, 'renameSync', (...a) => {
    if (left-- > 0) { fs.appendFileSync(f, answer(`r${left}`, 'h') + '\n'); throw eperm(); }
    return orig(...a);
  });
  assert.equal((await sanitizeSessionThinking(f)).ok, true);
  assert.equal(m.mock.callCount(), 3);
  assert.deepEqual(parsed(read(f)), reference(file([...large(), answer('r1', 'h'), answer('r0', 'h')])));
  assert.deepEqual(leftovers(f), []);
});

test('rename 一直失败：原文件逐字节不变、没有就地写过、临时文件已删', async () => {
  const f = make(file(large()));
  const before = fs.readFileSync(f);
  const m = mock.method(fs, 'renameSync', () => { throw eperm(); });
  const io = await trackIo(f);
  const t0 = Date.now();
  const r = await sanitizeSessionThinking(f);
  assert.equal(r.ok, false);
  assert.match(r.reason, /EPERM/);
  assert.ok(Date.now() - t0 < 6000);
  assert.ok(m.mock.callCount() > 3);
  assert.equal(io.writes.length, 0);
  assert.ok(fs.readFileSync(f).equals(before));
  assert.deepEqual(leftovers(f), []);
});

test('rename 被真的打开着的句柄挡住：松手后换得上去', { skip: process.platform !== 'win32' && '只有 Windows 会挡' }, async () => {
  const f = make(file(large()));
  const fh = await fsp.open(f, 'r');
  const m = mock.method(fs, 'renameSync');
  setTimeout(() => fh.close(), 700);
  assert.equal((await sanitizeSessionThinking(f)).ok, true);
  assert.ok(m.mock.callCount() > 1, '没有被挡过');
  assert.deepEqual(parsed(read(f)), reference(file(large())));
});

// —— 中止 ——
test('中止：扫描中、抄写中、一开始就中止，都尽快退出且文件不变', async () => {
  const f = make(file([...large(), ...turn('9', 'h')]));
  const before = fs.readFileSync(f);
  const fh = await fsp.open(f, 'r');
  const proto = Object.getPrototypeOf(fh);
  await fh.close();
  for (const [name, after] of [['read', 3], ['write', 2], ['write', 1]]) {
    const ac = new AbortController();
    const orig = proto[name];
    let calls = 0;
    const m = mock.method(proto, name, function (...a) { if (++calls === after) ac.abort(); return orig.apply(this, a); });
    assert.deepEqual(await sanitizeSessionThinking(f, { signal: ac.signal }), { ok: false, reason: 'aborted' });
    assert.ok(calls <= after + 1, `${name} 中止后还在继续：${calls}`);
    m.mock.restore();
    assert.ok(fs.readFileSync(f).equals(before));
    assert.deepEqual(leftovers(f), []);
  }
  assert.deepEqual(await sanitizeSessionThinking(f, { signal: AbortSignal.abort() }), { ok: false, reason: 'aborted' });
  assert.equal((await sanitizeSessionThinking(f)).dropped, 2, '中止过的不能被记成干净');
});

test('分块边界切在多字节字符、行首、死块中间', async () => {
  for (const shift of [-3, -2, -1, 0, 1, 2, 3, 200]) {
    const pad = user('p', null, 'x');
    const first = user('p', null, 'x'.repeat(MB - Buffer.byteLength(pad) - 1 - shift));
    const rows = [first, dead('t', 'p'), answer('a', 't', '好'.repeat(MB)), ...turn('2', 'a', '再问'), answer('z', '2a', '😀'.repeat(10))];
    for (const body of [rows, [...rows, ...history(17 * MB)]]) {
      const f = make(file(body));
      assert.equal((await sanitizeSessionThinking(f)).dropped, 2);
      assert.deepEqual(parsed(read(f)), reference(file(body)), `shift ${shift}`);
      fs.rmSync(f);
    }
  }
});

test('重写到一半被杀留下的临时文件，下次重写时清掉；还活着的进程的不碰', async () => {
  const f = make(file(large()));
  const { pid } = spawnSync(process.execPath, ['-e', '']);
  const stale = `${f}.${pid}.0011aabb.tmp`, busy = `${f}.${process.ppid}.0011aabb.tmp`, other = `${f}.bak`;
  for (const x of [stale, busy, other]) fs.writeFileSync(x, 'x');
  assert.equal((await sanitizeSessionThinking(f)).ok, true);
  assert.deepEqual(leftovers(f).sort(), [path.basename(busy), path.basename(other)].sort());
});

test('进程号被别的程序占用的、旧版固定名的临时文件：一小时没动过才清', async () => {
  const f = make(file(large()));
  const [old, reused, recent] = [`${f}.tmp`, `${f}.${process.ppid}.0011aabb.tmp`, `${f}.${process.ppid}.2233ccdd.tmp`];
  for (const x of [old, reused, recent]) fs.writeFileSync(x, 'x');
  const past = Date.now() / 1000 - 2 * 3600;
  fs.utimesSync(reused, past, past);
  assert.equal((await sanitizeSessionThinking(f)).ok, true);
  assert.deepEqual(leftovers(f).sort(), [path.basename(old), path.basename(recent)].sort(), '刚写过的旧名文件可能是旧版实例正在写');
  fs.utimesSync(old, past, past);
  fs.writeFileSync(f, file(large()));   // 死块又回来了：再走一次整份重写
  assert.equal((await sanitizeSessionThinking(f)).ok, true);
  assert.deepEqual(leftovers(f), [path.basename(recent)]);
});
