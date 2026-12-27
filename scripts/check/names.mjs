#!/usr/bin/env node
// 用了没引入的名字：拆文件、挪函数时漏带一条 import，语法检查、构建、只渲染一两种状态的单测都看不出来，点到那一步才报错。
//   node scripts/check/names.mjs <文件…>
//   node scripts/check/names.mjs --all        全仓（约半分钟）
// 只问一件事：代码里用到的名字，在这个文件里有没有来处（声明、引入、浏览器或 Node 自带）。.svelte 先编成 JS 再查，
// 行号按源码报。类型一概不看，JSDoc 里写的类型名不算；先用 typeof 试探过有没有的也不算。

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const web = createRequire(path.join(ROOT, 'web', 'package.json'));
const ts = createRequire(path.join(ROOT, 'harness', 'package.json'))('typescript');
const load = async (name) => { const m = await import(pathToFileURL(web.resolve(name)).href); return m.default || m; };
const svelte = await load('svelte/compiler'), { decode } = await load('@jridgewell/sourcemap-codec');

// TypeScript 的库里没有、但确实自带的：Node 的，CommonJS 模块里的，浏览器的 WebGPU 常量
const AMBIENT = `
declare var process: any, Buffer: any, global: any, setImmediate: any, clearImmediate: any, NodeJS: any;
declare var require: any, module: any, exports: any, __dirname: any, __filename: any;
declare var GPUTextureUsage: any, GPUBufferUsage: any, GPUShaderStage: any, GPUMapMode: any, GPUColorWrite: any;
`;
// 2304 找不到名字，2552 找不到、有个相近的，2503 找不到命名空间，2580–2584 找不到、像是缺了 Node 或 DOM 的类型，18004 简写属性没有值
const CODES = new Set([2304, 2552, 2503, 2580, 2581, 2582, 2583, 2584, 18004]);

const AREAS = ['src', 'modules', 'scripts', 'web', 'fleet', 'harness/web/src'];
const SCANNED = /\.(svelte|mjs|cjs|js)$/;
const SKIPPED = /(^|\/)(node_modules|dist|public|visuals|\.[^/]+)\/|\.min\.js$/;

function compiled(file, source) {
  if (!file.endsWith('.svelte') && !/\.svelte\.js$/.test(file)) return { code: source, map: null };
  const out = file.endsWith('.svelte')
    ? svelte.compile(source, { filename: file, generate: 'client', dev: false, css: 'external' })
    : svelte.compileModule(source, { filename: file, generate: 'client', dev: false });
  return { code: out.js.code, map: out.js.map };
}

const escape = (name) => name.replace(/[$]/g, '\\$&');
// 源映射里离这个位置最近的一条，换回源码的行；对不上就用名字在源码里第一次出现的那一行
function sourceLine(map, { line, character }, source, name) {
  const hit = (decode(map.mappings)[line] || []).findLast((s) => s[0] <= character && s.length >= 4);
  if (hit) return hit[2] + 1;
  const i = source.search(new RegExp(`(?<![\\w$.])${escape(name)}(?![\\w$])`));
  return i < 0 ? 1 : source.slice(0, i).split('\n').length;
}

/**
 * @param {{ file: string, source: string }[]} inputs file 只用来认扩展名与报位置
 * @returns {{ file: string, line: number, name: string }[] & { broken: string[] }} broken = 编不过、没查成的
 */
export function missingNames(inputs) {
  const files = new Map([['/ambient.d.ts', AMBIENT]]), of = new Map();
  const found = Object.assign([], { broken: [] });
  for (const { file, source } of inputs) {
    let c;
    try { c = compiled(file, source); } catch { found.broken.push(file); continue; }
    const at = `/${file.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\.svelte$/, '.svelte.js')}`;
    files.set(at, c.code);
    of.set(at, { file, source, map: c.map });
  }
  if (!of.size) return found;
  const options = { allowJs: true, checkJs: true, noEmit: true, noResolve: true, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, moduleDetection: ts.ModuleDetectionKind.Force, lib: ['lib.esnext.full.d.ts'], types: [], skipLibCheck: true };
  const host = ts.createCompilerHost(options);
  // 除了要查的这几个，只读 TypeScript 自带的库：引入的东西是什么不重要，有这条引入就算有来处
  const read = host.getSourceFile.bind(host), exists = host.fileExists.bind(host), lib = path.posix.normalize(host.getDefaultLibLocation().replace(/\\/g, '/'));
  host.getSourceFile = (name, version) => (files.has(name) ? ts.createSourceFile(name, files.get(name), version, true, name.endsWith('.d.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS) : name.replace(/\\/g, '/').startsWith(lib) ? read(name, version) : undefined);
  host.fileExists = (name) => files.has(name) || (name.replace(/\\/g, '/').startsWith(lib) && exists(name));
  const program = ts.createProgram([...files.keys()], options, host);
  for (const [at, o] of of) {
    const sf = program.getSourceFile(at);
    const seen = new Set();
    for (const d of program.getSemanticDiagnostics(sf)) {
      const id = CODES.has(d.code) && tokenAt(sf, d.start);
      if (!id || !ts.isIdentifier(id) || inType(id)) continue;
      const name = id.text, pos = sf.getLineAndCharacterOfPosition(d.start), line = o.map ? sourceLine(o.map, pos, o.source, name) : pos.line + 1;
      if (seen.has(name + line) || new RegExp(`typeof\\s+${escape(name)}(?![\\w$])`).test(o.source)) continue;
      seen.add(name + line);
      found.push({ file: o.file, line, name });
    }
  }
  return found;
}
function tokenAt(sf, pos) {
  let hit = sf;
  const visit = (n) => { if (n.getStart(sf, true) <= pos && pos < n.getEnd()) { hit = n; for (const j of n.jsDoc || []) visit(j); ts.forEachChild(n, visit); } };
  visit(sf);
  return hit;
}
const inType = (n) => { for (let p = n; p; p = p.parent) if (ts.isJSDoc(p) || ts.isTypeNode(p)) return true; return false; };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), all = args.includes('--all');
  const list = (all
    ? execFileSync('git', ['-c', 'core.quotepath=false', 'ls-files', '-z', '--', ...AREAS], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 }).split('\0')
    : args).filter((f) => SCANNED.test(f) && !SKIPPED.test(f));
  const bad = missingNames(list.map((file) => ({ file, source: readFileSync(path.resolve(ROOT, file), 'utf8') })));
  for (const b of bad) console.log(`✗ ${b.file}:${b.line}  ${b.name}`);
  if (bad.broken.length) console.log(`编不过、没查成：${bad.broken.join('、')}（原因见「界面多语言」一项）`);
  console.log(`查了 ${list.length} 个文件，${bad.length} 处用到了没有来处的名字`);
  process.exitCode = bad.length ? 1 : 0;
}
