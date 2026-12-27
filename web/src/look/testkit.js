// 只给本目录的测试用：把组件编成服务端产物放进临时目录，在 node 里真渲染一遍；图标名从 settingsIcons.js 里读。
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compile, compileModule } from 'svelte/compiler';

const HERE = path.dirname(fileURLToPath(import.meta.url)), SRC = path.resolve(HERE, '..');
export const SI = [...readFileSync(path.join(SRC, 'lib/settingsIcons.js'), 'utf8').matchAll(/^ {2}([a-z]+): '</gm)].map((m) => m[1]);

export async function compileAll() {
  const dir = mkdtempSync(path.join(tmpdir(), 'look-ssr-')), warnings = [], out = (f) => path.join(dir, path.relative(SRC, f).replace(/[\\/]/g, '__') + '.mjs'), done = new Set();
  writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}'); mkdirSync(path.join(dir, 'x'), { recursive: true });
  const link = (code, file) => code.replace(/^import\s+['"][^'"]+\.css['"];?\s*$/gm, '').replace(/((?:from|import)\s*\(?\s*)(['"])([^'"]+)\2/g, (m, head, q, spec) => {
    if (!spec.startsWith('.')) return spec === 'svelte' || spec.startsWith('svelte/') ? `${head}'${import.meta.resolve(spec)}'` : m;
    const to = path.resolve(path.dirname(file), spec); one(to); return `${head}'${pathToFileURL(out(to)).href}'`;
  });
  function one(file) {
    if (done.has(file)) return; done.add(file);
    if (file.endsWith('.svg')) { writeFileSync(out(file), `export default 'svg:${path.basename(file)}';`); return; }
    if (file.includes(`${path.sep}i18n${path.sep}en${path.sep}`)) { writeFileSync(out(file), 'export default {};'); return; }
    const src = readFileSync(file, 'utf8'), name = path.relative(SRC, file); let js = src;
    if (file.endsWith('.svelte')) { const r = compile(src, { filename: name, generate: 'server' }); warnings.push(...r.warnings.map((w) => `${name}：${w.code}`)); js = r.js.code; } else if (file.endsWith('.svelte.js')) js = compileModule(src, { filename: name, generate: 'server' }).js.code;
    writeFileSync(out(file), link(js, file).replaceAll('import.meta.env', '({})'));
  }
  const parts = {}; for (const f of readdirSync(HERE)) if (f.endsWith('.svelte')) one(path.join(HERE, f));
  for (const f of readdirSync(HERE)) if (f.endsWith('.svelte')) parts[f.slice(0, -7)] = (await import(pathToFileURL(out(path.join(HERE, f))).href)).default;
  return { parts, warnings, close: () => { try { rmSync(dir, { recursive: true, force: true }); } catch {} } };
}
