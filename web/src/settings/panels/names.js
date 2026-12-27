// 面板文件的路径 ↔ 清单里写的名字。单独一个文件：单测在 node 里也用它，那里没有 import.meta.glob。
/** './sheets/Rename.svelte' → 'Rename'；'../ext/codex/panels/Accounts.svelte' → 'codex/Accounts' @param {string} path */
export function nameOf(path) {
  const ext = /(?:^|\/)ext\/([^/]+)\//.exec(path)?.[1];
  const name = path.slice(path.lastIndexOf('/') + 1).replace(/\.svelte$/, '');
  return ext ? `${ext}/${name}` : name;
}
const SUB = { panel: '', sheet: 'sheets/', hero: 'heroes/' };
/** 反过来：名字该在 settings/ 下的哪个文件 @param {string} name @param {'panel' | 'sheet' | 'hero'} [kind] */
export function pathOf(name, kind = 'panel') {
  const i = name.indexOf('/');
  return (i < 0 ? 'panels/' : `ext/${name.slice(0, i)}/panels/`) + SUB[kind] + name.slice(i + 1) + '.svelte';
}
