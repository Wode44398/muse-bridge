// 样稿台各处路径。样稿目录本身不在仓库里，一律由命令行传入。
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const KIT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const WEB = resolve(KIT, '..');
export const REPO = resolve(WEB, '..');

export const importFrom = (dir, rel) => import(pathToFileURL(join(dir, 'node_modules', rel)).href);
export const importWeb = (rel) => importFrom(WEB, rel);
export const norm = (p) => p.replace(/\\/g, '/');

export function demoPaths(dir) {
  const root = resolve(dir || '.');
  const src = join(root, 'src');
  const pick = (names) => names.map((f) => join(src, f)).find((p) => existsSync(p));
  const config = pick(['demo.config.js', 'demo.config.mjs']);
  const scene = pick(['Scene.svelte', 'scene.js']);
  if (!config) throw new Error(`${root} 里没有 src/demo.config.js（样稿配置）`);
  if (!scene) throw new Error(`${root} 里没有 src/Scene.svelte 或 src/scene.js（样稿本体）`);
  return { root, src, config, scene, name: basename(root) };
}

// 页面标题取配置里的 title 字面量（不执行配置文件：它可能 import 了只在浏览器里成立的东西）；取不到就用目录名
export async function demoTitle(demo) {
  try {
    const m = /\btitle\s*:\s*(['"`])((?:(?!\1).)*)\1/.exec(readFileSync(demo.config, 'utf8'));
    return m ? m[2] : demo.name;
  } catch { return demo.name; }
}
