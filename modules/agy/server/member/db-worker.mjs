// 在成员的沙箱里跑的小进程：一行一个会话库的路径，回一行它的步骤状态。只读得到他自己的文件。
import { createInterface } from 'node:readline';
import { readActivity } from '../db-activity.mjs';

createInterface({ input: process.stdin }).on('line', (line) => {
  let q;
  try { q = JSON.parse(line); } catch { return; }
  process.stdout.write(JSON.stringify({ n: q.n, res: readActivity(String(q.file)) }) + '\n');
}).on('close', () => process.exit(0));
