// 剧本里的 id → bridge 里的真实 id（会话 uuid、记录 uuid、toolu_…、msg_…）。全部由「剧本种子 + 名字」散列得出：
// 同一份剧本每次装载、每次演出产生的 id 完全相同，录两遍逐帧一致、刷新前后 data-stage-key 对得上。

import crypto from 'node:crypto';

const h = (seed, name) => crypto.createHash('sha256').update(String(seed) + '\0' + String(name)).digest();

/** v4 形状的 uuid（版本位、变体位照规范置好，CLI 与前端的校验都认）。 */
export function uuidFor(seed, name) {
  const b = h(seed, name);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const x = b.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`;
}

const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
function b62(buf, len) {
  let out = '';
  for (let i = 0; out.length < len; i++) out += B62[buf[i % buf.length] % 62];
  return out;
}
export const toolUseId = (seed, name) => 'toolu_01' + b62(h(seed, 'tool:' + name), 22);
export const messageId = (seed, name) => 'msg_01' + b62(h(seed, 'msg:' + name), 22);
export const requestId = (seed, name) => 'req_01' + b62(h(seed, 'req:' + name), 22);
/** 后台任务 id（CLI 的形状：9 位小写字母数字）。 */
export const taskId = (seed, name) => b62(h(seed, 'task:' + name), 9).toLowerCase();
/** 工作流 agent id（a + 16 位十六进制）。 */
export const agentId = (seed, name) => 'a' + h(seed, 'agent:' + name).toString('hex').slice(0, 16);
export const runId = (seed, name) => 'wf_' + h(seed, 'run:' + name).toString('hex').slice(0, 8) + '-' + h(seed, 'run2:' + name).toString('hex').slice(0, 3);
