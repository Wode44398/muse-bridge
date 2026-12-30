// 「改这首」的编辑签名：音频文件旁边的同名 .sig（媒体库作品是 <id>.sig，桌面 MCP 写在产物旁边）。
import { readFileSync } from 'node:fs';

export const signatureFile = (file) => String(file).replace(/\.[^.\\/]+$/, '') + '.sig';
/** 没有签名回 ''。 */
export function songSignature(file) {
  try { return readFileSync(signatureFile(file), 'utf8'); } catch { return ''; }
}
