import path from 'node:path';
import { attachmentNote } from './chat-quote.mjs';

export const IMAGE_ATTACHMENT = /\.(?:png|jpe?g|webp|gif)$/i;

export function imageAttachments(content) {
  return (Array.isArray(content) ? content : []).filter(c => c?.type === 'localImage' && c.path)
    .map(c => ({ path: c.path, name: path.basename(c.path), kind: 'image' }));
}

export function inputText(content) {
  return (Array.isArray(content) ? content : []).filter(c => c?.type === 'text').map(c => c.text).join('\n');
}

// Codex 入队会把 localImage 变成内嵌图片，丢掉原路径。排队时沿用普通发送的附件说明，
// 只在图片数量及整段说明完全匹配时还原，编辑和立即插话仍由服务端重新检查路径。
export function unpackQueued(content) {
  const text = inputText(content);
  const images = (Array.isArray(content) ? content : []).filter(c => c?.type === 'image' || c?.type === 'localImage');
  if (!images.length || !text.startsWith('本轮附件（')) return content;
  const paths = text.split('\n\n', 1)[0].split('\n').slice(1).map(line => line.slice(2));
  const note = attachmentNote(paths);
  if (!note || (!text.startsWith(note) && text !== note.trimEnd()) || paths.length !== images.length
      || !paths.every(p => path.isAbsolute(p) && IMAGE_ATTACHMENT.test(p))) return content;
  return followupContent(text.slice(note.length), paths);
}

export function followupContent(text, paths, queue = false) {
  const images = paths.filter(p => IMAGE_ATTACHMENT.test(p));
  const body = (queue ? attachmentNote(images) : '') + attachmentNote(paths.filter(p => !IMAGE_ATTACHMENT.test(p))) + String(text || '').slice(0, 100_000);
  return [
    ...(body.trim() ? [{ type: 'text', text: body }] : []),
    ...images.map(path => ({ type: 'localImage', path })),
  ];
}
