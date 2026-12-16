// 「工作空间里的一份（或一叠）文件/文件夹」在全域拖拽里的契约：拖源怎么描述自己、落点怎么接。
//
// 拖源（FilesPanel / FilesDesktop）造 payload 时把三件能力一并交出来：
//   moveInto(destRel)   —— 把整叠搬进【同一个文件系统作用域】里的某个目录（云端/手机本地/桌面原生
//                          各自实现，落点不关心细节），逐项进行、汇总成 { ok, moved, failed, error }
//   materials(direct)   —— 整叠变成「发给 AI」的素材数组（走 /api/files/to-upload 那条既有链路）
//   add(item)           —— 拖拽进行中再拎一份进来（iOS「点其他文件加进叠放」），同作用域且不重复才收
// 落点只按 type 与 ctx 判断能不能接，不去猜来源是谁。
//
// 为什么把「同源」判定放这儿：跨作用域（手机 SAF ↔ 云端 ↔ 桌面另一个位置）的搬运没有
// 单一原子接口，做成半成功的搬家比不给做更糟；所以这些跨作用域一律不给「移动」，只给「发给 AI」。
// 例外（2026-09-12）：云端 ↔ 云端（工作台里以项目目录为根的面板 ↔ 整页 vault 根页）两边都是
// 服务端自己的盘，/api/files/move 带 fromWs 一次搬完——维护者视频里「拎着 SUMMER 项目的文件夹
// 跳到工作空间页松手没反应」就是这条被一刀切拒掉了（还零反馈）。
import { compose, studioInbox } from './state.svelte.js';
import { api, authHeaders } from './api.js';
import { cloudFileUrl } from './preview.svelte.js';
import { dropToast } from './dragdrop.svelte.js';
import { nativeLocLocalOnly } from './nativeDesktop.js';
import { pcLocalMaterial } from './pcLocal.js';
import { ensureModule } from '../modules/services.svelte.js';
import { t, tr } from './i18n.js';

export const WS_FILE = 'ws-file';

// 作用域指纹：origin（cloud/local/native）+ 云端 ws 根 + 桌面原生位置 id
export const fsKey = (c) => JSON.stringify([c?.origin || '', c?.ws || '', c?.locationId || '']);
export const sameFs = (a, b) => fsKey(a) === fsKey(b);

const parentOf = (rel) => (rel && rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');

// 能不能把这一叠放进 destRel（同一作用域内的目录相对路径，'' = 根）：
//   · 必须同作用域   · 任何一份都不能放进自己或自己的子目录   · 全都已经在那儿了就没意义
// 云端 ↔ 云端但根不同＝跨作用域可搬（见文件头例外）；其余跨作用域一律不接。
export const crossCloud = (a, b) => !sameFs(a, b) && a?.origin === 'cloud' && b?.origin === 'cloud';

export function canMoveInto(payload, destCtx, destRel) {
  if (!payload || payload.type !== WS_FILE || !payload.moveInto) return false;
  const cross = !sameFs(payload.ctx, destCtx);
  if (cross && !crossCloud(payload.ctx, destCtx)) return false;
  const dest = destRel || '';
  let movable = 0;
  for (const it of payload.items || []) {
    const rel = it.rel || '';
    if (!rel) return false;
    if (cross) { movable++; continue; }   // 不同根：不存在「放进自己」「已在那儿」这两种情况
    if (dest === rel || dest.startsWith(rel + '/')) return false;
    if (parentOf(rel) !== dest) movable++;
  }
  return movable > 0;
}

// —— 落点①：某个文件夹 / 某一级面包屑 / 当前目录空白处 ——
// name 只用来写提示语（「移到 xxx」）；spring 给了就支持「悬停打开」。
export function folderDropZone({ key, name, ctx, rel, onDone, disabled = false, spring = null }) {
  return {
    key,
    effect: 'move',
    disabled,
    spring,
    // 没给 name 时中文仍是「移到「这里」」，英文说 Move here——所以有无 name 各一个键
    label: (p) => (p?.count > 1
      ? (name ? t('移动 {n} 项到「{name}」', { n: p.count, name }) : t('移动 {n} 项到此处', { n: p.count }))
      : (name ? t('移动到「{name}」', { name }) : t('移动到此处'))),
    accept: (p) => canMoveInto(p, ctx, rel),
    async drop(p) {
      dropToast(t('正在移动…'));
      const r = await p.moveInto(rel, ctx);
      const where = name || t('目标文件夹');
      if (r?.ok) dropToast(r.moved > 1 ? t('已将 {n} 项移至「{name}」', { n: r.moved, name: where }) : t('已移至「{name}」', { name: where }));
      else if (r?.moved) {
        const o = { n: r.moved, f: r.failed, name: where };
        dropToast(r.error ? t('{n} 项已移到「{name}」，{f} 项失败：{reason}', { ...o, reason: tr(r.error) }) : t('{n} 项已移到「{name}」，{f} 项失败', o));
      } else dropToast(r?.error ? t('移动失败：{reason}', { reason: tr(r.error) }) : t('移动失败'));
      if (r?.moved) onDone?.();
    },
  };
}

// —— 落点②：某个 agent 的对话（挂进它的输入栏）——
// 语义刻意不是「移动」而是「发送」：文件留在工作空间原地，只是这次对话多了一份附件。
const AGENT_LABEL = { claude: 'Claude Code', agy: 'Antigravity' };

async function pushAttachment(target, att) {
  if (!att) return false;
  // 同一份文件已经挂着就不再挂一遍（同 lib/chat/kernel.js 的口径）：输入栏的附件列表按路径当键，重复的键会让整排渲染出错
  if (target === 'claude') { if (!(att.path && compose.attachments.some((x) => x.path === att.path))) compose.attachments.push(att); return true; }
  if (target === 'agy') {
    const m = await ensureModule('agy');
    return Boolean(m?.agyFileTarget?.attach(att));
  }
  return false;
}

// —— 落点③：Media Studio（主页方块、工作空间「发到 Media Studio」）——
// 按第一份文件的类型挑创作页与角色：图片 → 图像页「改这张图」（target 指定 video 时当首帧）、音频 → 配音页参考音频、
// 文本 → 读出来填进输入岛。身份工作空间根里的文件走 path（零拷贝，过路径守卫）；别的作用域先备成 uploads 素材。
// 交给 lib/state.svelte.js 的 studioInbox，由 Studio 页消费——核心不 import studio 扩展的代码。
const STUDIO_EXT = {
  image: /\.(png|jpe?g|webp|gif|bmp|heic)$/i,
  audio: /\.(mp3|wav|m4a|aac|flac|ogg|opus)$/i,
  text: /\.(txt|md|markdown|srt|lrc)$/i,
};
export const studioFileKind = (name) => Object.keys(STUDIO_EXT).find((k) => STUDIO_EXT[k].test(String(name || ''))) || null;

export async function filesToStudio(payload, page = '') {
  const it = payload?.items?.[0];
  if (!it || it.isDir) return false;
  const kind = studioFileKind(it.name);
  if (!kind) { dropToast(t('Media Studio 不支持此类文件')); return false; }
  const ws = payload.ctx?.ws || '';
  const direct = payload.ctx?.origin === 'cloud' && !ws && !nativeLocLocalOnly(payload.ctx?.locationId);
  if (kind === 'text') {
    let text = null;
    try {
      if (payload.ctx?.origin === 'cloud') {
        const res = await fetch(cloudFileUrl(it.rel, { ws, http: true }), { headers: authHeaders(), credentials: 'same-origin' });
        if (res.ok) text = (await res.text()).slice(0, 30000);
      }
    } catch {}
    if (text == null) { dropToast(t('读取失败')); return false; }
    studioInbox.items.push({ page: page || 'voice', text });
    return true;
  }
  const role = kind === 'audio' ? 'audio' : page === 'video' ? 'first' : 'edit';
  const target = kind === 'audio' ? (page === 'music' ? 'music' : 'voice') : (page === 'video' ? 'video' : 'image');
  let input;
  if (direct) input = { role, path: it.rel, url: kind === 'image' ? cloudFileUrl(it.rel, { thumb: true }) : '', name: it.name, kind };
  else {
    dropToast(t('正在准备…'));
    const att = (await payload.materials?.(false).catch(() => null))?.[0];
    if (!att?.path) { dropToast(t('准备失败')); return false; }
    input = { role, upload: att.path, url: att.url || '', name: it.name, kind };
  }
  studioInbox.items.push({ page: target, input });
  return true;
}

export async function attachToAgent(payload, target) {
  if (!payload?.materials) return false;
  dropToast(t('正在准备…'));
  const atts = await payload.materials(target === 'claude');
  const want = payload.count || 1;
  if (!atts?.length) { dropToast(want > 1 ? t('准备失败') : (payload.isDir && payload.ctx?.origin === 'local' ? t('无法发送手机本地文件夹') : t('准备失败'))); return false; }
  let ok = 0;
  for (const att of atts) if (await pushAttachment(target, att)) ok++;
  if (!ok) return false;
  const who = AGENT_LABEL[target] || t('对话');
  dropToast(ok < want ? t('已将 {ok}/{n} 项添加到 {agent} 输入框', { ok, n: want, agent: who }) : (ok > 1 ? t('已将 {n} 项添加到 {agent} 输入框', { n: ok, agent: who }) : t('已添加到 {agent} 输入框', { agent: who })));
  return true;
}

export function agentDropZone(target, { key = 'chat:' + target, label = t('添加到此对话'), disabled = false } = {}) {
  return {
    key,
    effect: 'send',
    // label 是调用方给的一整句动作（已按界面语言翻好）；英文把件数放括号里，避免拆动作短语
    label: (p) => (p?.count > 1 ? t('将 {n} 项{action}', { n: p.count, action: label }) : label),
    disabled,
    accept: (p) => p?.type === WS_FILE && !!p.materials,
    drop: (p) => attachToAgent(p, target),
  };
}

// —— 桌面（鼠标）那半边：HTML5 拖拽 ——
// 手指走的是上面那套 pointer 拖拽；鼠标在电脑版工作空间里走的是浏览器原生 HTML5 拖拽
// （它同时也是「拖去资源管理器/微信」的通道）。两套语义要一致，就让 HTML5 侧也带上同一份
// 描述符：拖进对话时按 rel 现场备素材，落点表现与手指那套完全一样。
export const WS_DT = 'application/x-bridge-ws';

export const dtHasWsFiles = (e) => Array.prototype.indexOf.call(e.dataTransfer?.types || [], WS_DT) !== -1;

// 只有 drop 事件读得到 getData（dragover 阶段浏览器出于隐私只给 types）。
export function wsDescriptorFrom(dt) {
  try {
    const d = JSON.parse(dt?.getData(WS_DT) || 'null');
    return Array.isArray(d?.rels) && d.rels.length ? d : null;
  } catch { return null; }
}

export async function attachDescriptorToAgent(desc, target) {
  if (!desc) return false;
  dropToast(t('正在准备…'));
  let ok = 0;
  for (const [i, rel] of desc.rels.entries()) {
    const name = String(rel).split('/').pop() || 'file';
    const isImg = /\.(png|jpe?g|gif|webp|bmp|svg|heic)$/i.test(name);
    try {
      // 服务端不认识的原生位置（这台电脑 / 额外授权位置）：按 rel 去服务端取会取错，现读现传
      if (nativeLocLocalOnly(desc.locationId)) {
        const att = await pcLocalMaterial({ rel, name, isDir: Boolean(desc.dirs?.[i]), locationId: desc.locationId, forClaude: target === 'claude' });
        if (await pushAttachment(target, att)) ok++;
        continue;
      }
      const up = await api.fileToUpload(rel, target !== 'claude', desc.ws || '');
      const att = { path: up.path, name: up.name, kind: isImg ? 'image' : 'file', url: isImg ? cloudFileUrl(rel, { ws: desc.ws || '' }) : null };
      if (await pushAttachment(target, att)) ok++;
    } catch {}
  }
  dropToast(ok ? t('已添加到 {agent} 输入框', { agent: AGENT_LABEL[target] || t('对话') }) : t('准备失败'));
  return ok > 0;
}

// 拖源造 payload 的统一入口——字段名固定下来，落点才不用认来源。
//   items      [{ rel, name, isDir, size, mtime }]，起拖那一刻的【快照】（拖到一半源页面可能已翻走/卸载）
//   moveOne    (item, destRel, destCtx?) → { ok, error }   单项搬运（destCtx 非空＝跨根，目标按它解析；
//              不要在里面刷新列表——整叠搬完统一 afterMove）
//   materialOne(item, direct) → att | null       单项备成素材
//   afterMove  () 整叠搬完后的对账（源面板还在的话刷新一下）
// 兼容字段 name/isDir/rel 指向第一份：落点的提示语/幽灵只看它。
export function wsFilePayload({ items, ctx, moveOne, materialOne, afterMove = null }) {
  const list = [...(items || [])];
  const has = (rel) => list.some((it) => it.rel === rel);
  const payload = {
    type: WS_FILE,
    ctx,
    items: list,
    get count() { return list.length; },
    get name() { return list[0]?.name || ''; },
    get isDir() { return !!list[0]?.isDir; },
    get rel() { return list[0]?.rel || ''; },
    get rels() { return list.map((it) => it.rel); },
    get dirs() { return list.map((it) => !!it.isDir); },
    add(item) {
      if (!item?.rel || has(item.rel)) return false;
      // 不许把某份的祖先/后代叠在一起搬：搬完一个另一个就不在原地了
      for (const it of list) if (item.rel.startsWith(it.rel + '/') || it.rel.startsWith(item.rel + '/')) return false;
      list.push(item);
      return true;
    },
    // destCtx：落点的作用域；与本叠不同根（云端 ↔ 云端）时原样交给 moveOne 做跨根搬运
    async moveInto(destRel, destCtx = null) {
      const dest = destRel || '';
      const cross = !!destCtx && !sameFs(ctx, destCtx);
      let moved = 0, failed = 0, error = '';
      for (const it of list) {
        if (!cross && parentOf(it.rel) === dest) continue;   // 已经在那儿
        let r = null;
        try { r = await moveOne(it, dest, cross ? destCtx : null); } catch (e) { r = { ok: false, error: e?.message || '' }; }
        if (r?.ok) moved++;
        else { failed++; error = error || r?.error || ''; }
      }
      try { await afterMove?.(); } catch {}
      return { ok: failed === 0 && moved > 0, moved, failed, error };
    },
    async materials(direct) {
      const out = [];
      for (const it of list) {
        try { const a = await materialOne(it, direct); if (a) out.push(a); } catch {}
      }
      return out;
    },
    material: (direct) => materialOne(list[0], direct),
    moveOne,
  };
  return payload;
}
