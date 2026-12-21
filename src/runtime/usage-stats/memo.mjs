// 旧版路径缓存只用于一次性导入；只取当前账户来源里能匹配上的文件，避免把旧路径当作访问授权。
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export const MEMO_NAME = 'usage-stats-cache.json';
export async function legacySummaries(dir) {
  try {
    const saved = JSON.parse(await readFile(path.join(dir, MEMO_NAME), 'utf8'));
    return saved?.v === 1 ? saved.files : null;
  } catch { return null; }
}
