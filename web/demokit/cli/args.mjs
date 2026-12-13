// --key value / --flag / 位置参数
export function parseArgs(argv) {
  const pos = [], opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) { opt[a.slice(2, eq)] = a.slice(eq + 1); continue; }
      const k = a.slice(2), n = argv[i + 1];
      if (n != null && !n.startsWith('--')) { opt[k] = n; i++; } else opt[k] = true;
    } else pos.push(a);
  }
  return { pos, opt };
}
