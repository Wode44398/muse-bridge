import { setTimeout as delay } from 'node:timers/promises';

export const BUSY = { ok: false, reason: '会话记录正在被写入' };
export const CHANGED = { ok: false, reason: '会话记录在清理期间被改写' };

/** 期间有新内容写进来时，最多重来几遍。 */
export const TRIES = 5;

const QUIET_MS = 200, HALF_MS = 2000;

/**
 * 刚有人写过这份文件就先等一等（返回 true：等过了，重新读一遍再说）。
 * 核对大小与截断 / 替换之间的几十微秒里，别的进程追加的内容是救不回来的；正在写的一方多半接连地写，等它安静下来再动手，
 * 基本碰不上那个空当。末尾是半行（half）时等得更久：它的 parentUuid 还认不准，现在改写会让它写完之后指向已删掉的行；
 * 早就没人写的半行（写的进程死了）不用等，原样留着。
 */
export async function stillWriting(mtimeMs, half, signal) {
  const need = half ? HALF_MS : QUIET_MS, age = Date.now() - mtimeMs;
  if (age >= need || age < -1000) return false;   // 时间在未来：两边的钟对不上，等下去没有意义
  await delay(Math.min(need - age, 500), undefined, { signal });
  return true;
}
