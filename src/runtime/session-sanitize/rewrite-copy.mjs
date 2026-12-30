// 整份重写：流式写到同目录的临时文件，追平期间新增的内容，核对无误后换上去。原文件从头到尾没有被写过，
// 所以进程死在哪一步，磁盘上都是完整的旧内容或完整的新内容，最多留下一个临时文件（temp-files.mjs 收）。
import fs, { promises as fsp } from 'node:fs';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { readJsonlBatches } from '../session-jsonl.mjs';
import { cleanLine, deadLine } from './blocks.mjs';
import { BUSY, CHANGED, TRIES, stillWriting } from './common.mjs';
import { closeTemp, openTemp, sweepTemps } from './temp-files.mjs';

const NL = Buffer.from('\n');
const RETRY_MS = 2000;
// Windows 上目标文件只要还有任何打开的句柄（包括本进程正在读它），rename 就会报这几个。
const HELD = new Set(['EPERM', 'EBUSY', 'EACCES']);

class Changed extends Error {}

const sameFile = (a, b) => a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs;

async function writeAll(fh, buf, pos) {
  for (let n = 0; n < buf.length;) {
    const { bytesWritten } = await fh.write(buf, n, buf.length - n, pos + n);
    if (!bytesWritten) throw new Error('临时文件写入失败');
    n += bytesWritten;
  }
}

// 刚写完的文件可能还被杀毒软件拿着，删不掉就稍等再试；最终没删掉的，下次重写同一份时由 sweepTemps 收。
async function discard(tmp) {
  for (let i = 0; i < 4; i++) {
    try { await fsp.rm(tmp, { force: true }); return; } catch { await delay(100); }
  }
}

// 源文件 → 临时文件的进度。反复 catchUp 直到两边对齐。
class Copy {
  constructor(file, tmp, hits, signal) {
    Object.assign(this, { file, tmp, hits, signal });
    this.pos = 0;         // 源文件已抄到哪个字节（总在行尾）
    this.out = 0;         // 临时文件里对应写到哪
    this.total = 0;       // 临时文件现在多长（out + 末尾的半行）
    this.sum = createHash('sha1');   // 抄过的源内容 [0, pos)
    this.seen = null;     // 上次开始抄时源文件的修改时间
    this.cleanOut = 0;    // 扫描过的部分在临时文件里到哪为止：之后追平进来的没扫过，留给下一次
    this.found = 0;
    this.ino = null;
  }

  /** 把源文件现有的内容全部抄过来，返回抄的时候文件的样子（half = 末尾半行的长度）；之后没变才能换上去。 */
  async catchUp() {
    const st = await fsp.stat(this.file, { bigint: true });
    const size = Number(st.size);
    this.ino ??= st.ino;
    if (st.ino !== this.ino || size < this.pos) throw new Changed();
    // 抄的途中有人动过文件：多半只是追加，但也可能是就地改写了抄过的部分，只看大小或末尾几个字节分不出来
    if (this.pos && st.mtimeNs !== this.seen && !(await this.unchangedSoFar())) throw new Changed();
    this.seen = st.mtimeNs;
    if (size === this.pos && this.total === this.out) return { st, half: 0 };
    const fh = await fsp.open(this.tmp, 'r+');
    try {
      if (size > this.pos) await this.copyLines(fh, size);
      const half = size - this.pos;
      if (half) await this.copyRaw(fh, size);
      if (this.total > this.out + half) await fh.truncate(this.out + half);
      this.total = this.out + half;
      await fh.sync();   // 换上去之后断电，不能只剩一个空文件
      return { st, half };
    } finally { await fh.close(); }
  }

  async copyLines(fh, size) {
    const { hits } = this;
    for await (const batch of readJsonlBatches(this.file, this.pos, size, { signal: this.signal })) {
      const parts = [];
      let at = this.pos, out = this.out;
      batch.lines.forEach((line, i) => {
        if (at === hits.done) this.cleanOut = out;
        let dead = null;
        if (hits.dead.has(at)) {
          // 扫描之后又被改写过的话，位置就对不上了
          if (!(dead = deadLine(line))) throw new Changed();
          this.found++;
        }
        const ended = !(batch.open && i === batch.lines.length - 1);
        this.sum.update(line);
        if (ended) this.sum.update(NL);
        const next = cleanLine(line, dead, hits.drop);
        at += line.length + 1;
        if (!next) return;
        parts.push(next); out += next.length;
        if (ended) { parts.push(NL); out++; }
      });
      await writeAll(fh, Buffer.concat(parts), this.out);
      this.pos = batch.done; this.out = out;
      this.total = Math.max(this.total, out);
      if (this.pos === hits.done) this.cleanOut = out;
    }
    if (this.pos >= hits.done && this.found !== hits.dead.size) throw new Changed();
  }

  // 重读一遍源文件里抄过的部分，和抄的时候是不是同一份内容。只在文件被动过时才需要，几百 MB 也就几百毫秒
  async unchangedSoFar() {
    const sum = createHash('sha1');
    const buf = Buffer.allocUnsafe(1 << 20);
    const src = await fsp.open(this.file, 'r');
    try {
      for (let n = 0; n < this.pos;) {
        this.signal?.throwIfAborted();
        const { bytesRead } = await src.read(buf, 0, Math.min(buf.length, this.pos - n), n);
        if (!bytesRead) return false;
        sum.update(buf.subarray(0, bytesRead));
        n += bytesRead;
      }
    } finally { await src.close().catch(() => {}); }
    return sum.digest().equals(this.sum.copy().digest());
  }

  // 末尾的半行原样抄过去，不算进 pos：它要是又长了，下一遍从行首重新抄
  async copyRaw(fh, size) {
    const buf = Buffer.allocUnsafe(1 << 20);
    const src = await fsp.open(this.file, 'r');
    try {
      for (let n = this.pos; n < size;) {
        const { bytesRead } = await src.read(buf, 0, Math.min(buf.length, size - n), n);
        if (!bytesRead) throw new Changed();
        await writeAll(fh, buf.subarray(0, bytesRead), this.out + n - this.pos);
        n += bytesRead;
        this.total = Math.max(this.total, this.out + n - this.pos);
      }
    } finally { await src.close().catch(() => {}); }
  }
}

/** hits = scanDeadThinking 的结果。返回形状见 rewrite.mjs。 */
export async function rewriteCopy(file, hits, { signal } = {}) {
  await sweepTemps(file);
  const tmp = openTemp(file);
  let placed = false;
  try {
    const { mode } = await fsp.stat(file);
    await fsp.writeFile(tmp, '', { flag: 'wx', mode: mode & 0o777 });
    const copy = new Copy(file, tmp, hits, signal);
    let grew = 0, waited = 0, step = 50;
    for (;;) {
      const { st, half } = await copy.catchUp();
      if (await stillWriting(Number(st.mtimeMs), half, signal)) {
        if (++grew >= TRIES) return BUSY;
        continue;
      }
      signal?.throwIfAborted();
      // 核对与换上去之间不能有 await
      if (!sameFile(fs.statSync(file, { bigint: true }), st)) {
        if (++grew >= TRIES) return BUSY;
        continue;
      }
      try { fs.renameSync(tmp, file); placed = true; } catch (e) {
        if (!HELD.has(e.code)) throw e;
        // 不退回去就地覆盖：这一档动辄几百 MB，同步写一遍又会卡住事件循环，而且写到一半被杀就毁了原文件
        if (waited >= RETRY_MS) return { ok: false, reason: `会话记录被占用，无法替换（${e.code}）` };
        await delay(step, undefined, { signal });
        waited += step; step = Math.min(step * 2, 400);
        continue;
      }
      // 追平进来的没扫过：按「只确认到 cleanOut」记，下一次接着扫
      const scanned = copy.cleanOut;
      return { ok: true, touched: hits.touched, dropped: hits.dropped, size: copy.pos === hits.done ? copy.total : scanned, scanned };
    }
  } catch (e) {
    if (e instanceof Changed) return CHANGED;
    throw e;
  } finally {
    if (!placed) await discard(tmp);
    closeTemp(tmp);
  }
}
