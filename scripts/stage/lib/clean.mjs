// 删掉一个 commit 的演出副本。副本里的 node_modules 是指向共用依赖缓存的目录联接：PowerShell 5.1 的
// Remove-Item -Recurse 和一些删除工具会顺着联接把缓存里的文件一起删光，所以先只拆联接、再删目录。

import fs from 'node:fs';
import path from 'node:path';
import { DEP_PACKAGES } from './deps.mjs';
import { readState } from './instance.mjs';
import { alive } from './proc.mjs';

export function cleanRev(dir) {
  if (!fs.existsSync(path.join(dir, '.stage-rev.json'))) throw new Error(`${dir} 不是演出副本（没有 .stage-rev.json），不删`);
  const st = readState(dir);
  if (st && alive(st.pid)) throw new Error(`${path.basename(dir)} 还有演出实例在跑（PID ${st.pid}），先 stage down`);
  for (const pkg of DEP_PACKAGES) {
    const link = path.join(dir, pkg, 'node_modules');
    try { if (fs.lstatSync(link).isSymbolicLink()) fs.unlinkSync(link); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  fs.rmSync(dir, { recursive: true, force: true });
}
