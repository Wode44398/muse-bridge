// 一轮的产物：从生成图片目录、动态工具的图片结果、最终回复里的 Markdown 文件链接里找出交付给用户的文件。
// 工具 stdout 与 fileChange 清单只是过程证据，不当交付物（否则每个状态报告里提到的源码路径都成了附件卡）。

import { readdirSync, realpathSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { fileExtension, isPathInside, mimeType } from '@bridge/core/runtime/http-file.mjs';

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'heic', 'heif', 'avif']);
const VIDEO_EXT = new Set(['mp4', 'webm', 'mov', 'm4v', 'avi', 'mkv']);
const AUDIO_EXT = new Set(['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus']);
const ARTIFACT_EXT = 'png|jpe?g|gif|webp|bmp|heic|heif|avif|svg|pdf|md|txt|json|csv|tsv|html?|mp4|webm|mov|m4v|avi|mkv|mp3|wav|m4a|aac|ogg|flac|opus|docx?|xlsx?|pptx?|zip|tar|gz';
const MAX_ATTACHMENTS = 12;

export function kindOf(name = '') {
  const ext = fileExtension(name);
  if (IMAGE_EXT.has(ext) || ext === 'svg') return 'image';
  if (VIDEO_EXT.has(ext)) return 'video';
  if (AUDIO_EXT.has(ext)) return 'audio';
  if (ext === 'pdf') return 'pdf';
  if (['md', 'txt', 'json', 'csv', 'tsv', 'html', 'htm', 'js', 'mjs', 'ts', 'tsx', 'jsx', 'css', 'py', 'ps1', 'sh', 'yaml', 'yml', 'xml', 'log'].includes(ext)) return 'text';
  if (['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'].includes(ext)) return 'office';
  return 'file';
}

export function artifactFor(file, source = 'generated') {
  try {
    const real = realpathSync(file);
    const st = statSync(real);
    if (!st.isFile()) return null;
    return { name: path.basename(real), path: real, kind: kindOf(real), size: st.size, mime: mimeType(real, { fallback: '' }), source };
  } catch { return null; }
}

/** Codex 生图落盘的目录：<CODEX_HOME>/generated_images/<threadId>（每个号自己的 home）。 */
export function generatedDir(home, threadId) {
  return home && threadId ? path.join(home, 'generated_images', threadId) : '';
}

export function generatedFiles(home, threadId) {
  const dir = generatedDir(home, threadId);
  if (!dir) return [];
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(dir, entry.name));
  } catch { return []; }
}

export function pathsFromText(value, cwd, source) {
  const text = String(value || '');
  const out = [];
  // 只认 Markdown 链接：讲解时顺口提到的路径不是交付物，作者要交付就会写成链接
  const linked = new RegExp('\\]\\(([^)\\r\\n]+?\\.(?:' + ARTIFACT_EXT + '))\\)', 'gi');
  let match;
  while ((match = linked.exec(text))) {
    const raw = match[1].trim();
    if (!raw || /^(?:https?|data):/i.test(raw)) continue;
    out.push({ path: path.isAbsolute(raw) ? raw : path.resolve(cwd, raw), source });
  }
  return out;
}

export function pathsFromTool(tool, _cwd) {
  const out = [];
  if (tool?.kind === 'dynamic_tool' && tool.status === 'completed') {
    for (const item of (tool.contentItems || [])) {
      if (item?.type === 'inputImage' && /^file:/i.test(item.imageUrl || '')) {
        try { out.push({ path: fileURLToPath(item.imageUrl), source: 'dynamic_tool' }); } catch {}
      }
    }
  }
  return out;
}

/**
 * 一轮里的产物候选收集器。noteTool 在工具事件上调；collect 在轮末调。
 * @param {{ cwd:string, home:string, uploads?:string, threadId?:string|null }} o
 */
export function artifactCollector({ cwd, home, uploads = '', threadId = null }) {
  const candidates = new Map();
  const before = new Set(generatedFiles(home, threadId).map((file) => path.resolve(file)));
  return {
    /** 撞线换号后生图落在新号的 home 里 */
    setHome(next) { if (next) home = next; },
    noteTool(tool) {
      for (const c of pathsFromTool(tool, cwd)) candidates.set(path.resolve(c.path), c.source);
    },
    collect(convId, finalText) {
      for (const file of generatedFiles(home, convId)) {
        if (!before.has(path.resolve(file))) candidates.set(path.resolve(file), 'generated');
      }
      for (const c of pathsFromText(finalText, cwd, 'assistant_link')) candidates.set(path.resolve(c.path), c.source);
      const roots = [cwd, uploads, generatedDir(home, convId)].filter(Boolean);
      const out = [];
      for (const [file, source] of candidates) {
        const artifact = artifactFor(file, source);
        if (!artifact) continue;
        if (!roots.some((root) => isPathInside(artifact.path, root))) continue;
        out.push(artifact);
        if (out.length >= MAX_ATTACHMENTS) break;
      }
      return out;
    },
  };
}
