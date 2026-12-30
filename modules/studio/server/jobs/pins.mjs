// 排队任务的工作空间素材：受理时复制一份，轮到时用这一份。
// 工作空间的文件名是调用方自己定的，脚本常用同一个文件名准一张、提交一张；轮到时再去读原处，拿到的就是别的图，照样计费。
// 「改这首」的编辑签名是音频旁边的同名 .sig，要一起复制：少了它上游按纯器乐直接改，照常计费，得到的不是接着改的结果。
// 作品（按 id）和上传（文件名带时间戳）内容不会变，不用复制。

import path from 'node:path';
import { copyFileSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { studioOwnerDir } from '@bridge/core/runtime/studio-settings.mjs';
import { unavailable } from './errors.mjs';
import { signatureFile } from './signature.mjs';

const rootOf = (owner) => path.join(studioOwnerDir(owner), 'queued-inputs');
const fileOf = (owner, id, i, rel) => path.join(rootOf(owner), id, i + path.extname(String(rel)).toLowerCase());
// 副本改名成 <序号>.<扩展名>，签名跟着叫 <序号>.sig，读的一方照旧在音频旁边找
function pinSignature(owner, id, i, x) {
  try { copyFileSync(signatureFile(x.file), signatureFile(fileOf(owner, id, i, x.pub.path))); }
  catch (e) { if (e?.code !== 'ENOENT') throw e; }   // 没有签名的歌照样能改；有却复制不下来就不受理
}
const has = (inputs) => (inputs || []).some((x) => x?.path);

/** inputs = resolveInput 的结果。复制不下来就抛（不受理）。 */
export function pinInputs(owner, id, inputs) {
  if (!has(inputs.map((x) => x.pub))) return;
  try {
    mkdirSync(path.join(rootOf(owner), id), { recursive: true });
    inputs.forEach((x, i) => {
      if (!x.pub.path) return;
      copyFileSync(x.file, fileOf(owner, id, i, x.pub.path));
      if (x.pub.role === 'song') pinSignature(owner, id, i, x);
    });
  } catch (e) {
    console.error('[studio] 排队素材暂存失败：', e?.code || e?.message || e);
    dropPins({ owner, id, inputs: inputs.map((x) => x.pub) });
    throw unavailable('排队素材暂存失败');
  }
}
/** 第 i 件素材的那一份，形状同 resolveInput；不在了回 null。 */
export function pinnedInput(job, x, i) {
  const file = fileOf(job.owner, job.id, i, x.path);
  try { return { pub: x, file, size: statSync(file).size, role: x.role, asset: null, name: path.basename(x.path) }; } catch { return null; }
}
export function dropPins(job) {
  if (has(job.inputs)) try { rmSync(path.join(rootOf(job.owner), job.id), { recursive: true, force: true }); } catch {}
}
/** 复制完还没记下任务就退出的，没人会来删：隔天清掉。 */
export function sweepPins(owner, known) {
  try {
    for (const id of readdirSync(rootOf(owner))) {
      const d = path.join(rootOf(owner), id);
      if (!known(id) && Date.now() - statSync(d).mtimeMs > 86_400_000) rmSync(d, { recursive: true, force: true });
    }
  } catch {}
}
