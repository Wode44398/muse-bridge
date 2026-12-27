// 一条路径是哪个成员的。用户根按字面与真实路径各认一次：配置里写的可能经过符号链接，而项目目录传进来时已经是真实路径。
import path from 'node:path';
import { realpathSync } from 'node:fs';
import { NATIVE_ROOT, SYSTEM_DIR_MEMBER_NAME } from '../../config/index.mjs';

let roots = null;
export function usersRoots() {
  if (roots) return roots;
  const lex = path.resolve(NATIVE_ROOT);
  let real = lex;
  try { real = realpathSync.native(lex); } catch {}
  roots = real === lex ? [lex] : [lex, real];
  return roots;
}
export function _setUsersRootsForTest(list) { roots = list; }

const isMemberDirName = (name) => !!name && !name.startsWith('_') && name !== '.' && name !== '..'
  && !(SYSTEM_DIR_MEMBER_NAME && name.toLowerCase() === SYSTEM_DIR_MEMBER_NAME);

/** abs（已规整的绝对路径）落在哪个成员的目录里 → { id, root, base }（base = 命中的那个用户根）；不在任何人的目录里 → null。 */
export function memberOfPath(abs) {
  for (const base of usersRoots()) {
    if (!abs.startsWith(base) || abs[base.length] !== path.sep) continue;
    const rest = abs.slice(base.length + 1);
    const i = rest.indexOf(path.sep);
    const id = i < 0 ? rest : rest.slice(0, i);
    if (!isMemberDirName(id)) return null;
    return { id, base, root: base + path.sep + id };
  }
  return null;
}

/** 成员目录的真实路径（沙箱里外用同一个绝对路径，会话记录按它存）。 */
export const memberRoot = (id) => path.join(usersRoots()[usersRoots().length - 1], id);

/** 从身份上下文、账号 id 或路径认出成员 id；不是成员 → ''。 */
export function memberIdOf(who) {
  if (!who) return '';
  if (typeof who === 'string') {
    if (path.isAbsolute(who)) return memberOfPath(path.resolve(who))?.id || '';
    return isMemberDirName(who) ? who : '';
  }
  return who.kind === 'user' && who.user ? String(who.user) : '';
}
