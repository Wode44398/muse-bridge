// 路径通配：检查表里的路径规则用。只认仓库相对路径（正斜杠）。
// 支持 `**`（跨目录，含零层）、`*`（不跨目录）、`?`、`{a,b}`。不用 path.matchesGlob：它在当前 Node 里仍是实验接口。

const cache = new Map();

export function globToRegExp(glob) {
  if (cache.has(glob)) return cache.get(glob);
  let re = '';
  let depth = 0; // 在 {…} 里时逗号当「或」
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') { depth++; re += '(?:'; }
    else if (c === '}' && depth) { depth--; re += ')'; }
    else if (c === ',' && depth) re += '|';
    else if ('\\^$+.()|[]'.includes(c)) re += '\\' + c;
    else re += c;
  }
  const rx = new RegExp('^' + re + '$');
  cache.set(glob, rx);
  return rx;
}

export function matchAny(path, globs = []) {
  return globs.some((g) => globToRegExp(g).test(path));
}
