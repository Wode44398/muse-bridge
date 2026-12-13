// 工作空间（手机 FilesPanel）撤销用的纯逻辑：一次移动怎么原样搬回去、新建时的不重名默认名。不碰网络和界面，单测直接跑。

const parentOf = (rel) => (rel && rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
const join = (a, b) => [a, b].filter(Boolean).join('/');

/**
 * 一份文件被搬走以后的记录 → 把它搬回去要发的那一次移动。
 * snap：{ rel 原来的相对路径, local 手机本地, nativeLoc 桌面原生位置 id, root 原来所在的服务端根,
 *         movedTo: { dir 搬去的目录, name 落地的名字（重名时服务端会改名）, ws 搬去的那个根 } }
 * 返回 { kind: 'local' | 'native' | 'cloud', path 现在在哪, dest 搬回哪个目录, ws 目标根, fromWs 源根（跨根才有）, locationId }；
 * 没搬成过（没有 movedTo）返回 null。落地时被改过名的，搬回去仍是改过的名字——不替它猜原名有没有被别的东西占了。
 */
export function reverseMove(snap) {
  const to = snap?.movedTo;
  if (!snap?.rel || !to) return null;
  const path = join(to.dir || '', to.name || snap.name || ''), dest = parentOf(snap.rel);
  if (!path) return null;
  if (snap.local) return { kind: 'local', path, dest };
  if (snap.nativeLoc) return { kind: 'native', path, dest, locationId: snap.nativeLoc };
  const ws = snap.root || '', from = to.ws || '';
  return { kind: 'cloud', path, dest, ws, ...(from !== ws ? { fromWs: from } : {}) };
}

/** 不和 names 里任何一个重名（不分大小写）的名字：base、base 2、base 3…（带扩展名的在扩展名前加号） */
export function freeName(base, names) {
  const taken = new Set([...(names || [])].map((n) => String(n).toLowerCase()));
  const s = String(base || ''), dot = s.lastIndexOf('.');
  const stem = dot > 0 ? s.slice(0, dot) : s, ext = dot > 0 ? s.slice(dot) : '';
  let name = s;
  for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${stem} ${i}${ext}`;
  return name;
}

/**
 * 菜单大概多高（放得下放不下、要不要连物件一起挪，得在它画出来之前定）。和 panel.css 的 .pm* 尺寸对着算：
 * 标题 30、快捷格 76、色带 7、行 44（带副文 52）、分隔 7、小标题 30、列表上下各 6。
 */
export function estMenuH(spec) {
  if (!spec) return 0;
  let h = 0;
  if (spec.hero) h += spec.hero.detail ? 66 : 58;
  if (spec.cap) h += 30;
  const items = spec.items || [];
  if (spec.quick?.length) h += 76 + (items.length ? 7 : 0);
  if (items.length) {
    h += 6 + (spec.quick?.length || spec.cap || spec.hero ? 0 : 6);
    for (const it of items) h += it.sep ? 7 : it.head ? 30 : it.detail ? 52 : 44;
  }
  return h;
}
