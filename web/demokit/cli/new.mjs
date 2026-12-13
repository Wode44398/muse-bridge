// 新建样稿：从模板拷一份骨架（配置 + 本体 + README + 现状/），在当前目录（或 --dir）下建 <名字>/。
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { KIT } from './paths.mjs';

function fill(dir, vars) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) { fill(p, vars); continue; }
    const text = readFileSync(p, 'utf8');
    const out = text.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? vars[k] : m));
    if (out !== text) writeFileSync(p, out);
  }
}

export function scaffold(name, { dir = process.cwd(), title } = {}) {
  if (!name || /[\\/:*?"<>|]/.test(name)) throw new Error('样稿名不合法：' + name);
  const root = resolve(dir, name);
  // 维护者常把同一句需求同时发给几条会话：同名目录已经有人在做，就别覆盖
  if (existsSync(root)) throw new Error(`已经有 ${root}，换个名字（可能是另一条会话在做同一件事）`);
  cpSync(join(KIT, 'template'), root, { recursive: true });
  mkdirSync(join(root, '现状'), { recursive: true });
  fill(root, { id: name.replace(/-demo$/, ''), title: title || name });
  return root;
}
