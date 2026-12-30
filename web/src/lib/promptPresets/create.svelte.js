// 系统提示词预设的前端状态，按产品各建一份（Claude Code、Codex、Antigravity），列表、草稿、选用互不相干。
// 服务端三家同一套接口（src/runtime/prompt-presets/routes.mjs），只有路径前缀不同。
// 两处共用：设置里的「系统提示词」（管预设），对话里选预设的那一行（给这条对话选）。
//   · pp.list / pp.assign / pp.sections：设置页用的全量（loadPresets）；
//   · pp.picks[键]：某条对话（或某个文件夹的新对话）能选哪些、当前是哪套（loadPick，不带正文）；
//   · pp.draft：新对话草稿里选的那套，发首条消息时带上；null = 按文件夹指派的来。
// 别的设备改了预设经总线推来：手上有的那几份重取一次。
import { api } from '../api.js';
import { busOn } from '../bus.js';
import { t, tr } from '../i18n.js';
import { showToast as toast } from '../toast.svelte.js';

/** 内置预设的名字跟界面语言走；自建的原样。 */
export function presetName(p) {
  if (!p) return '';
  if (p.id === 'default') return t('默认');
  if (p.id === 'blank' && (!p.name || p.name === '空白')) return t('空白');   // i18n-ignore 与服务端内置名比对，不显示
  return p.name || p.id;
}

/** 接口报错的一句话（服务端回的是中文，界面是英文时过一遍词典）。 */
export function presetError(e) {
  const d = e?.body && typeof e.body === 'object' ? e.body.error : '';
  return d ? tr(d) : t('操作失败，请重试');
}

/**
 * @param {{
 *   base: string,
 *   event: string,
 *   current: () => { id: string | null, place: string } | null,
 *   sent: (ev: any) => string | null | undefined | false,
 *   query?: (place: string) => string,
 *   fixed?: boolean,
 * }} o
 *   base 接口前缀；event 总线事件的前缀（claude / codex / agy）；current 眼前这条对话：id 为空是新对话，place 是它要开在哪，
 *   这一家的对话页还没加载时回 null；query 把 place 写成 /pick 的参数（缺省是项目 id）；sent 从总线事件里认出「这条对话刚发出一条」；
 *   fixed 对话开始后不能再换
 */
export function createPromptPresets({ base: BASE, event, current, sent, query = (place) => (place ? '?project=' + encodeURIComponent(place) : ''), fixed = false }) {
  const pp = $state({
    rev: 0,
    loaded: false,
    list: [],        // 全量预设（含正文），内置在前
    assign: {},      // 文件夹键 -> { path, preset }，形状以服务端为准
    sections: [],    // 说明的分段目录 [{ id, group, need, skills }]
    picks: {},       // pickKey -> { applies, current, assigned, presets }
    draft: null,
    moved: {},       // 会话 id -> 换之前那套的 id：换过、还没发出下一条消息
  });
  const NONE = { id: null, place: '' }, here = () => current() ?? NONE;
  const pickKey = (sid, place) => (sid ? 's:' + sid : 'p:' + (place || ''));

  // ---- 设置页：全量 -------------------------------------------------------------------------
  let asked = 0, taken = 0;
  async function loadPresets() {
    for (let tries = 0; ; tries++) {
      const n = ++asked, from = pp.rev, r = await api.get(BASE);
      if (n < taken) return r;   // 后发的那次已经用上了
      // 取的路上这边又存过：回来的是存之前的，再取一次。平时 rev 变小（换了服务器、文件重置）照样用
      if (pp.rev !== from && (r.rev || 0) < pp.rev && tries < 3) continue;
      taken = n;
      pp.list = r.presets || [];
      pp.assign = r.assign || {};
      pp.sections = r.sections || [];
      pp.rev = r.rev || 0;
      pp.loaded = true;
      return r;
    }
  }
  const post = (sub, body, opts) => api.post(BASE + sub, body, opts);
  function put(preset, rev = 0) {
    const i = pp.list.findIndex((p) => p.id === preset.id), late = rev < pp.rev;
    // 回包比手上的列表旧：列表里没有是已经删了，有更新的就留着更新的
    if (i < 0) { if (!late) pp.list.push(preset); } else if (!late || (pp.list[i].at || 0) <= (preset.at || 0)) pp.list[i] = preset;
    if (!late) pp.rev = rev;
    return preset;
  }
  async function createPreset({ from, name }) { const r = await post('/create', { from, name }); return put(r.preset, r.rev); }
  /** baseAt = 打开编辑时那份的 at：别处已改过时服务端回 409，不互相盖掉。 */
  async function savePreset(id, patch, baseAt) { const r = await post('/save', { id, patch, baseAt }); return put(r.preset, r.rev); }
  /** 自建的删掉（返回 null）；内置的恢复原样（返回恢复后的那份）。 */
  async function removePreset(id) {
    const r = await post('/remove', { id });
    if (r.preset) return put(r.preset, r.rev);
    pp.list = pp.list.filter((p) => p.id !== id);
    pp.rev = Math.max(pp.rev, r.rev || 0);
    await loadPresets().catch(() => {});   // 指到它的文件夹由服务端改回默认
    return null;
  }
  async function assignPreset(path, preset) {
    const r = await post('/assign', { path, preset });
    if ((r.rev || 0) < pp.rev) { await loadPresets().catch(() => {}); return; }   // 路上别处又改过，这份已经旧了
    pp.assign = r.assign || {};
    pp.rev = r.rev;
  }
  /** picks 按预览里冲突的 n 选；official = 选的时候对着哪一份官方正文（预览回的 official），已经换了版本时回 409。 */
  async function settlePreset(id, picks, { official, baseAt } = {}) { const r = await post('/settle', { id, picks, official, baseAt }); return put(r.preset, r.rev); }
  const officialText = (model) => api.get(BASE + '/official?model=' + encodeURIComponent(model));
  /** retry = 用户点了重试：官方正文刚截取失败过也再取一次，自动刷新不带。 */
  const previewPreset = (id, { patch, cwd, model, retry } = {}, opts) => post('/preview', { id, patch, cwd, model, ...(retry ? { retry: true } : {}) }, opts);

  // ---- 对话：选用 ---------------------------------------------------------------------------
  const pickView = (sid = here().id, place = here().place) => pp.picks[pickKey(sid, place)] || null;

  let pickSeq = 0;
  async function loadPick(sid = here().id, place = here().place) {
    const key = pickKey(sid, place), seq = ++pickSeq;
    const q = sid ? '?session=' + encodeURIComponent(sid) : query(place);
    try {
      const r = await api.get(BASE + '/pick' + q);
      // 同一条对话后发的先回来时，不让旧的盖掉新的
      if ((pp.picks[key]?.seq || 0) <= seq) pp.picks[key] = { ...r, seq };
      return pp.picks[key];
    } catch { return pp.picks[key] || null; }
  }

  /** 这条对话（或草稿）现在用的是哪套：{ id, name, builtin, … } | null（还没取回来 / 不归预设管）。 */
  function currentPreset(sid = here().id, place = here().place) {
    const v = pickView(sid, place);
    if (!v || !v.applies) return null;
    const id = (!sid && pp.draft) || v.current;
    return v.presets.find((p) => p.id === id) || v.presets.find((p) => p.id === v.current) || null;
  }

  /** 界面上换成这一套。moved 记的是上一条消息用的那套：换回去就不算换过。 */
  function show(sid, id) {
    const v = pp.picks['s:' + sid], base = pp.moved[sid] || v?.current;
    // seq 往前推：早先发出、还没回来的 loadPick 带的是换之前的，不能盖回来
    if (v) { v.current = id; v.seq = ++pickSeq; }
    if (base && base !== id) pp.moved[sid] = base; else delete pp.moved[sid];
  }

  /** 正在告诉服务端的那些对话：want 最后选的，ok 服务端认下的 @type {Map<string, { want: string, ok?: string, sent: boolean, busy: Promise<boolean> | null }>} */
  const changing = new Map();

  /** 选一套。新对话只记在草稿里；已有对话当场告诉服务端，从下一条消息起生效。 */
  function choosePreset(id) {
    const sid = here().id, v = pickView();
    if (sid && v?.fixed) return Promise.resolve(false);
    if (!sid) { pp.draft = v && v.current === id ? null : id; return Promise.resolve(true); }
    let c = changing.get(sid);
    if (!c) changing.set(sid, c = { want: id, ok: v?.current, sent: false, busy: null });
    c.want = id;
    show(sid, id);
    return (c.busy ??= tell(sid, c));
  }
  /** 一条对话一次只发一个，连着换几套时只补发最后那套：同时发出去，后到的不一定是后选的。 */
  async function tell(sid, c) {
    let error = null;
    while (c.want !== c.ok) {
      const id = c.want;
      try { await post('/session', { session: sid, preset: id }); c.ok = id; }
      catch (e) { if (c.want === id) { error = e; break; } }
    }
    changing.delete(sid);
    if (!error) return true;
    if (c.ok) show(sid, c.ok);
    if (c.sent) delete pp.moved[sid];
    toast(presetError(error), 'err');
    if (here().id === sid) loadPick();
    return false;
  }
  /** 换预设还在路上时发消息：等它落定再发，这一条才用得上。没有在换的回 null。 */
  function presetSettled(sid) {
    const c = sid && changing.get(sid);
    if (!c) return null;
    let timer = 0;
    return Promise.race([c.busy, new Promise((done) => { timer = setTimeout(done, 5000); })]).finally(() => clearTimeout(timer));
  }

  /** 换过预设、下一条消息才生效：菜单里据此提示。发出一条就清。 */
  const presetMoved = (sid = here().id) => !!(sid && pp.moved[sid]);
  function notePresetSent(sid) {
    if (!sid) return;
    delete pp.moved[sid];
    const c = changing.get(sid); if (c) c.sent = true;
  }

  /** 新会话首轮拿到会话 id：把草稿那份视图转记过去，/pick 回来之前不闪回「默认」。 */
  function adoptPresetDraft(sid) {
    const v = pickView(null), cur = currentPreset(null);
    if (!sid || !v || !cur) return;
    pp.picks[pickKey(sid)] = {
      ...v, current: cur.id, seq: ++pickSeq, ...(fixed ? { fixed: true } : {}),
      presets: v.presets.map((p) => ({ ...p, ok: !fixed && p.tools === cur.tools && p.skills === cur.skills })),
    };
  }

  /** 只有 id 时的名字（侧栏的会话行）：手上哪份列表里有就用哪份，都没有就写类名。 */
  function presetNameOf(id) {
    const p = pp.list.find((x) => x.id === id) || Object.values(pp.picks).flatMap((v) => v.presets || []).find((x) => x.id === id);
    return p ? presetName(p) : id === 'blank' ? t('空白') : t('提示词预设');
  }

  /** 随发送与预热带的字段；只有新对话草稿里真选过才带。 */
  function draftPreset() { return pp.draft || null; }
  function resetPresetDraft() { pp.draft = null; }

  busOn((ev) => {
    if (!ev) return;
    if (ev.type === event + '.prompt-presets') {
      if (pp.loaded && ev.rev !== pp.rev) loadPresets().catch(() => {});
      // 眼前这条对话的先留着，等新的取回来再换，菜单不闪空
      const at = current(), key = at && pickKey(at.id, at.place);
      pp.picks = key && pp.picks[key] ? { [key]: pp.picks[key] } : {};
      if (at) loadPick();
    } else if (ev.type === event + '.prompt-preset') {
      // 自己这边还在换：以这边最后选的为准
      if (!changing.has(ev.sessionId)) show(ev.sessionId, ev.preset);
    } else { const sid = sent(ev); if (sid) notePresetSent(sid); }   // 在别的设备上发的消息：换过的已经用上了
  }, { replay: false });

  return {
    pp, loadPresets, createPreset, savePreset, removePreset, assignPreset, settlePreset, officialText, previewPreset,
    pickView, loadPick, currentPreset, choosePreset, presetSettled, presetMoved, notePresetSent, adoptPresetDraft, presetNameOf, draftPreset, resetPresetDraft,
  };
}
