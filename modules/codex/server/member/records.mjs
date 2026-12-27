// 进沙箱的成员的会话记录与生成的图片在盘上的哪些地方：他每个号的目录、移除账号或换号时留的底，和从别的服务器迁来时放的那份。
import { existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { boxed } from '@bridge/core/runtime/member-box.mjs';
import { ID_RE } from '@bridge/core/jsonfile.mjs';
import { THREAD_RE, hostHomes, movedHome, rolloutsIn } from '../pool/homes.mjs';
import { purgeThreadRows } from '../pool/rollout-rewrite.mjs';
import { seatRoots } from './seats.mjs';

const dirs = (base) => { try { return readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(base, e.name)); } catch { return []; } };
/** 他名下全部存着会话记录的目录（每个下面有 sessions / archived_sessions / generated_images）。不进沙箱的身份 → []。 */
export function recordHomes(ctx) {
  const member = boxed(ctx);
  return member ? [...seatRoots(member).flatMap(dirs), movedHome(member)].filter(Boolean) : [];
}
/** 这个会话画过图的那几处。 */
export const drawnHomes = (ctx, id) => (ID_RE.test(String(id)) ? recordHomes(ctx).filter((h) => existsSync(path.join(h, 'generated_images', id))) : []);

/**
 * 删会话：各处的记录与图片都删，没进沙箱那会儿留在服务器这边的原件也算（会话是不是他的，调用方已核过；沙箱里新建的会话
 * 认下来之前查过服务器这边没有同号的，见 seats.mjs brandNew，所以这边同号的只可能是他自己的）。回删没删到东西。
 */
export function eraseRecords(ctx, id) {
  if (!ID_RE.test(String(id))) return false;
  if (!boxed(ctx)) return false;
  let hit = false;
  const here = recordHomes(ctx), there = THREAD_RE.test(id) ? hostHomes({ moved: true }).filter((home) => !here.includes(home)) : [];
  for (const home of [...here, ...there]) {
    const all = [...rolloutsIn(home, id), path.join(home, 'generated_images', id)];
    if (all.length > 1 && there.includes(home)) { try { purgeThreadRows(home, id); } catch {} }
    for (const p of all) { try { if (existsSync(p)) { rmSync(p, { recursive: true, force: true }); hit = true; } } catch {} }
  }
  return hit;
}
