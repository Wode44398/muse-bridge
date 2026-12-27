// 他以前的 Antigravity 会话搬进他自己的目录：开沙箱以前聊的、从别的服务器搬来的，都在服务端的租户目录里（<数据根>/agy/tenants/…），沙箱里看不见。
// agy 的会话不记账号，搬过来以后本人有了可用的账号就能接着聊；没有账号时照样能看。服主关了沙箱，就反过来搬回去。
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { releaseBorrowedLogin } from '../pool/borrow-login.mjs';
import { tenantRootOf } from './tenant-dir.mjs';
import { KEEP, agyData } from './seats.mjs';

const MAX = 64 << 20;
const names = (dir) => { try { return readdirSync(dir); } catch { return []; } };
function move(from, to) {
  try { renameSync(from, to); } catch (e) { if (e.code !== 'EXDEV') throw e; cpSync(from, to, { recursive: true }); rmSync(from, { recursive: true, force: true }); }
}

// 文字记录里写着产物的绝对路径，跟着目录一起换。中间哪一层是指到外面去的链接就不碰
async function repath(brain, ids, from, to) {
  const enc = (p) => JSON.stringify(p).slice(1, -1), base = realpathSync(brain) + path.sep;
  for (const id of ids) {
    const logs = path.join(brain, id, '.system_generated', 'logs');
    let here = false; try { here = realpathSync(logs).startsWith(base); } catch {}
    for (const n of here ? names(logs) : []) {
      const file = path.join(logs, n);
      try {
        if (!n.endsWith('.jsonl') || !lstatSync(file).isFile() || statSync(file).size > MAX) continue;
        const text = readFileSync(file, 'utf8');
        if (text.includes(enc(from))) { writeFileSync(file + '.tmp', text.split(enc(from)).join(enc(to)), { mode: 0o600 }); renameSync(file + '.tmp', file); }
      } catch (e) { console.error('[agy] 旧会话里的路径没换成：', e?.code || e?.name || 'Error'); }
    }
    await new Promise((r) => setImmediate(r));   // 会话多的时候别把别人堵住
  }
}

const served = (member) => path.join(tenantRootOf(member), 'antigravity-cli');
/** 把会话与产物从一棵目录搬到另一棵，回搬了几个会话；没有可搬的回 null。 */
async function carry(from, to) {
  const parts = KEEP.filter((k) => k !== 'log' && names(path.join(from, k)).length);
  if (!parts.length) return null;
  const moved = [];
  for (const k of parts) {
    mkdirSync(path.join(to, k), { recursive: true, mode: 0o700 });
    for (const n of names(path.join(from, k))) {
      const a = path.join(from, k, n), b = path.join(to, k, n);
      // 两边都有的留着这边的：同一个会话在这边已经接着聊过了。链接不搬：官方程序不建链接，他的程序写得到的地方却可能有
      if (existsSync(b) || lstatSync(a).isSymbolicLink()) continue;
      move(a, b);
      if (k === 'brain') moved.push(n);
    }
  }
  if (moved.length) await repath(path.join(to, 'brain'), moved, from, to);
  return moved.length;
}
async function adopt(member) {
  const n = await carry(served(member), agyData(member));
  if (n == null) return;
  releaseBorrowedLogin(served(member));   // 以前借给他用的服务器登录，用不着了
  console.log(`[agy] 已把成员 ${member} 以前的 ${n} 个会话搬进他自己的目录`);
}
async function release(member) {
  const n = await carry(agyData(member), served(member));
  if (n != null) console.log(`[agy] 沙箱已关：成员 ${member} 的 ${n} 个会话已搬回服务端的目录`);
}

const done = new Map();   // 成员 → Promise
// 搬完才返回；一条命里只搬一次（开关沙箱要重启）。没搬成不挡路（看不到旧会话，新的照用），下次再试
function once(member, fn) {
  if (!done.has(member)) done.set(member, fn(member).catch((e) => { done.delete(member); console.error('[agy] 成员以前的会话没搬过来：', e?.code || e?.name || 'Error'); }));
  return done.get(member);
}
export const adoptData = (member) => once(member, adopt);
/** 会话放到他现在用的那棵目录里：进沙箱的在他自己的目录，没进的在服务端的租户目录。管理员不归这里管。 */
export const settleData = (ctx) => { const member = boxed(ctx); return member ? adoptData(member) : ctx?.kind === 'user' && ctx.user ? once(ctx.user, release) : null; };
export const _resetAdoptForTest = () => done.clear();
