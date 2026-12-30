// 系统提示词预设的接口，各产品一套（/api/claude、/api/codex、/api/agy 下的 prompt-presets）：
//   GET  <base>                    — 全部预设、文件夹指派、说明分段目录
//   GET  <base>/pick?session= | ?project= | ?cwd=
//                                  — 选用列表（不带正文）：当前是哪套、文件夹指派的是哪套、哪些能换
//   GET  <base>/official?model=    — 这一版程序的官方正文（没有就现取一次，约几秒）
//   POST …/create { from?, name }  …/save { id, patch, baseAt? }  …/remove { id }（内置的 = 恢复原样）
//   POST …/assign { path, preset|null }  …/session { session, preset }  …/settle { id, picks, official: { version, model }, baseAt? }
//        picks 按预览里冲突的 n 选；official = 选的时候对着哪一份官方正文，对不上回 409
//   POST …/preview { id, patch?, cwd?, model?, retry? } — 实际会发出去的全文，patch = 还没保存的改动
// 只给主机账号：成员的沙箱说明不能被预设换掉。改动经总线 {type:'<事件前缀>.prompt-presets'} 推给同账号的设备。
import { requireCtx } from '../identity.mjs';
import { readBody } from '../body.mjs';
import { busPublish } from '../bus.mjs';
import { cwdFor, folderKeyFor } from '../permissions.mjs';
import { authorizeProjectPath } from '../../claude-projects.mjs';
import { PresetError } from './store.mjs';
import { settleTweak } from './tweak.mjs';

const BODY_MAX = 4 * 1024 * 1024;   // 一套预设里正文、追加内容、对照的官方原文都可能很长
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

/**
 * @param {object} o
 *   base 接口前缀；event 总线事件前缀；product 官方正文是谁的（报错里用）；
 *   store createPresetStore 的返回；eligible(ctx)；sections() 分段目录；
 *   modelKey(m) 模型名规范化；defaultModel 查官方正文没说型号时用哪个（缺省 = 必须说）；officialFor(ctx, model, { retry })；preview(ctx, { preset, cwd, model, retry })；
 *   sessionId 会话 id 的格式；presetForNew(ctx, { cwd })；cwdOf(ctx, { session, project })（缺省按 Claude 的项目与会话算）；
 *   session：{ info(ctx, id) → { applies, fixed?, current }, canSwitch(ctx, id, preset), refuse 换不了时怎么说, set(ctx, id, preset) }；
 *   row(p)：选用列表每行多带的字段
 */
export function registerPresetRoutes(router, { identify, base, event, product, store, eligible, sections, modelKey, defaultModel = '', officialFor, preview, sessionId, presetForNew, cwdOf = cwdForClaude, session: S, row = () => ({}) }) {
  const { assignFolder, assignedPreset, createPreset, draftPreset, getPreset, listPresets, onPromptPresets, removePreset, updatePreset } = store;
  onPromptPresets((ctx) => busPublish(ctx.key, { type: event + '.prompt-presets', rev: listPresets(ctx).rev }));

  const on = (method, sub, handler) => router.on(method, base + sub, async (req, res, url) => {
    const ctx = requireCtx(identify, req, res);
    if (!ctx) return;
    if (!eligible(ctx)) return json(res, 403, { error: '系统提示词预设仅限主机账号使用' });
    try {
      let body = {};
      if (method === 'POST') {
        try { body = JSON.parse(await readBody(req, BODY_MAX)) || {}; } catch (e) { throw new PresetError(e?.message === 'body too large' ? '内容过长' : '请求格式不正确', e?.message === 'body too large' ? 413 : 400); }
      }
      json(res, 200, { ok: true, ...await handler(ctx, body, url) });
    } catch (e) { json(res, e?.status || 500, { error: e?.message || String(e) }); }
  });
  const baseAt = (b) => (Number.isFinite(b.baseAt) ? { baseAt: b.baseAt } : {});
  const idOf = (b) => String(b.id || '');
  const modelOf = (m) => modelKey(m).slice(0, 120);
  const noOfficial = () => new PresetError(`未能读取 ${product} 的官方正文，请稍后重试`, 503);

  on('GET', '', (ctx) => ({ ...listPresets(ctx), sections: sections() }));

  on('GET', '/pick', async (ctx, _b, url) => {
    const q = (k) => String(url.searchParams.get(k) || '').trim();
    const session = q('session');
    if (session && !sessionId.test(session)) throw new PresetError('会话标识不正确');
    const cwd = q('cwd') ? authorizeProjectPath(ctx, q('cwd')) : await cwdOf(ctx, { session, project: q('project') });
    const { rev, presets } = listPresets(ctx);
    const info = session ? await S.info(ctx, session) : { applies: true, current: presetForNew(ctx, { cwd }).id };
    return {
      rev, applies: info.applies, ...(info.fixed == null ? {} : { fixed: info.fixed }),
      current: info.current,
      assigned: assignedPreset(ctx, folderKeyFor(ctx, cwd)) || 'default',
      presets: presets.map((p) => ({ id: p.id, name: p.name, builtin: p.builtin, ...row(p), body: p.body, ok: info.applies && !info.fixed && (!session || S.canSwitch(ctx, session, p)) })),
    };
  });

  on('GET', '/official', async (ctx, _b, url) => {
    const model = modelOf(url.searchParams.get('model')) || defaultModel;
    if (!model) throw new PresetError('缺少模型');
    const o = await officialFor(ctx, model, { retry: true });
    if (!o) throw noOfficial();
    return { version: o.version, model: o.model, text: o.text, at: o.at };
  });

  on('POST', '/create', (ctx, { from, name }) => ({ preset: createPreset(ctx, { ...(from ? { from: String(from) } : {}), name }), rev: listPresets(ctx).rev }));
  on('POST', '/save', (ctx, b) => ({ preset: updatePreset(ctx, idOf(b), b.patch, baseAt(b)), rev: listPresets(ctx).rev }));
  on('POST', '/remove', (ctx, b) => ({ preset: removePreset(ctx, idOf(b)), rev: listPresets(ctx).rev }));

  on('POST', '/assign', (ctx, { path: p, preset }) => {
    const dir = authorizeProjectPath(ctx, p);
    assignFolder(ctx, folderKeyFor(ctx, dir), dir, preset == null ? null : String(preset));
    const { rev, assign } = listPresets(ctx);
    return { rev, assign };
  });

  on('POST', '/session', async (ctx, { session, preset }) => {
    const sid = String(session || '');
    if (!sessionId.test(sid)) throw new PresetError('会话标识不正确');
    const p = getPreset(ctx, String(preset || ''));
    if (!p) throw new PresetError('该预设已被删除', 404);
    const info = await S.info(ctx, sid);
    if (!info.applies) throw new PresetError('此对话不使用提示词预设', 409);
    if (info.fixed || !S.canSwitch(ctx, sid, p)) throw new PresetError(S.refuse, 409);
    await S.set(ctx, sid, p);
    busPublish(ctx.key, { type: event + '.prompt-preset', sessionId: sid, preset: p.id });
    return { preset: p.id };
  });

  on('POST', '/settle', async (ctx, b) => {
    const p = getPreset(ctx, idOf(b));
    if (!p) throw new PresetError('该预设已被删除', 404);
    if (p.body !== 'tweak' || !p.tweak) throw new PresetError('该预设没有微调官方正文');
    const seen = b.official && typeof b.official === 'object' ? b.official : {};
    const o = await officialFor(ctx, modelOf(seen.model) || p.tweak.base.model);
    if (!o) throw noOfficial();
    if (o.version !== seen.version) throw new PresetError('官方正文已更新，请按最新内容重新选择', 409);
    const next = settleTweak(p.tweak, o, b.picks && typeof b.picks === 'object' ? b.picks : {});
    return { preset: updatePreset(ctx, p.id, { tweak: next }, baseAt(b)), rev: listPresets(ctx).rev };
  });

  on('POST', '/preview', async (ctx, b) => {
    const preset = draftPreset(ctx, idOf(b), b.patch && typeof b.patch === 'object' ? b.patch : {});
    const cwd = b.cwd ? authorizeProjectPath(ctx, b.cwd) : undefined;
    return preview(ctx, { preset, cwd, model: typeof b.model === 'string' && b.model ? b.model.slice(0, 160) : undefined, retry: b.retry === true });
  });
}

const cwdForClaude = (ctx, { session, project }) => cwdFor(ctx, { sessionId: session || undefined, projectId: project || undefined });
