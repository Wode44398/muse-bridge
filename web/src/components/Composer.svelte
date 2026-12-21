<script>
  import { uiAlert } from '../lib/dialogs.js';
  import { dragOut, attDragSrc } from '../lib/dragOut.js';
  import { session, settings, caps, compose, status, prefs, ui } from '../lib/state.svelte.js';
  import { send, stop, bgHoldNow, steer, queueSend, queuedItems, editLastQueued, retractableSteers, retractLastSteer, forceSteer, prewarmNewChat, chat, requestSync } from '../lib/chat.svelte.js';
  import SlashMenu from './SlashMenu.svelte';
  import { loadCommands, filterCommands } from '../lib/slashCommands.js';
  import { pluginUi, filterPluginCommands, matchPluginAction, runPluginUi } from '../lib/pluginUi.svelte.js';   // 插件的「/」命令与「＋」菜单项（ctx.ui.*）
  import { api } from '../lib/api.js';
  import ModelPicker from './ModelPicker.svelte';
  import EffortPanel from './EffortPanel.svelte';
  import QuotaRing from './QuotaRing.svelte';
  import AddMenu from './AddMenu.svelte';
  import SendKey from './claude/SendKey.svelte';
  import { menuIcon } from '../lib/menuIcons.svelte.js';
  import { IS_CSNAP } from '../lib/csnap.js';
  import { claudeDefaultModel, claudeEffortFallback } from '../lib/caps.js';
  import { cp, customModelInfo, isCustomModel, ensureCustomModels, effortsFor, effortChoices, defaultEffortFor, effectiveEffort, modelSpeeds } from '../lib/claudeProviders.svelte.js';   // 自定义 API 的模型（设置 › Claude › 模型服务）
  import { dropHasDirs, entriesFromDrop, walkEntries, itemsFromDirInput, groupByRoot, skipNote, pool } from '../lib/dirDrop.js';
  import { nativePathForFile } from '../lib/nativeDesktop.js';
  import { canRefDeviceFolder, localPathOf, deviceFolderAttachment, thisDeviceName } from '../lib/deviceRefs.js';
  import { filesFromInput, removeAttachment, uploadAttachment } from '../lib/attachments.js';
  import { untrack } from 'svelte';
  import { effectiveTier, TIER_NAME } from '../lib/speedTier.js';
  import { claudeSpeedMark } from '../lib/claudeSpeedMark.js';   // 速度档：芯片后面画生效档的记号
  import { reduced } from '../lib/motion.js';
  import { draft, registerComposerReader } from '../lib/composerBridge.svelte.js';
  import { draftText, noteComposerText, startComposerDrafts, uploadThumbUrl } from '../lib/composerDrafts.svelte.js';
  import { t } from '../lib/i18n.js';
  import { openPreview } from '../lib/preview.svelte.js';
  import { rectOf, openChatItem } from '../lib/chatGallery.js';
  import { currentOutputStyle, outputStyleLabel } from '../lib/outputStyle.svelte.js';   // 输出风格芯片（占原「回复语气」芯片的位置）
  import { cs as claudeCs } from '../lib/claudeSettings.svelte.js';   // 设置 › Claude › 对话 › 输入建议（服务端为准）
  import { chipMarquee } from '../lib/chipMarquee.js';   // 模型名挤不下时：右缘渐隐 + 循环滚动播放
  import { pushBackLayer } from '../lib/nav.js';

  let { placeholder = 'Type / for skills' } = $props();
  let field = $state();
  let pickerOpen = $state(false), modelBtn = $state(), pickerDir = $state('up');
  let effortOpen = $state(false), effortBtn = $state(), effortDir = $state('up');
  let menuOpen = $state(false), plusBtn = $state(), menuDir = $state('up'), menuStart = $state('main');
  let fileInput = $state();
  let photoInput = $state();
  let dirInput = $state();

  // —— 外部预填（lib/composerBridge：refusalRetry 的「编辑并重试」等）——
  // 只订阅 nonce：同一段文本连填两次也各生效一次。innerText 赋值把 \n 变成 <br>（textContent
  // 会把换行压成一行，submit 读的正是 innerText）；用完即清 draft.text，换会话 / 转场重挂的
  // 输入栏不会再灌一遍旧草稿。
  $effect(() => {
    const n = draft.nonce;
    if (!n || !field) return;
    const txt = untrack(() => draft.text);
    if (!txt) return;
    const andSend = untrack(() => draft.send);
    untrack(() => { draft.text = ''; draft.send = false; });
    field.innerText = txt;
    onInput();   // 「/」菜单状态跟着重算（预填的是 /xxx 也要弹菜单）
    field.focus();
    placeCaretEnd(field);
    if (andSend) untrack(() => { slashQ = null; submit(); });   // 插件动作回 { insert, send: true }：灌进去顺手发出
  });
  // —— 会话草稿缓存（lib/composerDrafts）：每个会话一份没发出去的文字 + 附件，切走 / 关窗口不丢 ——
  // 本模块写进来的文字不算用户输入（不上报、不触发新会话预热），只重算占位与「/」菜单状态。
  startComposerDrafts();
  $effect(() => {
    draftText.nonce;
    if (!field) return;
    const txt = untrack(() => draftText.text);
    // 两边都空（最常见：切到没草稿的会话）直接收工——读 innerText 要强制整页排版，换会话这一拍新对话刚挂上，
    // 真机上光这一读就 15ms
    if (!txt && !field.firstChild) return;
    if ((field.innerText || '').replace(/ /g, ' ') === txt) return;
    if (txt) field.innerText = txt; else field.replaceChildren();
    syncFieldState();
    if (document.activeElement !== field) slashQ = null;   // 恢复的草稿是 /xxx 也别凭空弹菜单
  });
  // 登记「输入框里有没有草稿」读取器：官方 Edit prompt and retry 在非空时拒绝，不冲掉人正在写的东西。
  $effect(() => registerComposerReader(() => !!(field?.innerText || '').replace(/ /g, ' ').trim()));

  function togglePicker() {
    if (!pickerOpen && modelBtn) { const r = modelBtn.getBoundingClientRect(); pickerDir = (window.innerHeight - r.bottom) >= r.top ? 'down' : 'up'; }
    pickerOpen = !pickerOpen;
  }
  function toggleEffort() {
    if (!effortOpen && effortBtn) { const r = effortBtn.getBoundingClientRect(); effortDir = (window.innerHeight - r.bottom) >= r.top ? 'down' : 'up'; }
    effortOpen = !effortOpen;
  }
  // 这个会话实际生效的输出风格（会话覆盖 → 设置里的默认）；不是「默认」就在工具条亮羽毛芯片
  const effOStyle = $derived(currentOutputStyle() || claudeCs.values.outputStyle || 'default');
  const oStyleOn = $derived(!IS_CSNAP && String(effOStyle).toLowerCase() !== 'default');
  function toggleMenu(start = 'main') {
    menuStart = typeof start === 'string' ? start : 'main';
    if (!menuOpen && plusBtn) { const r = plusBtn.getBoundingClientRect(); menuDir = (window.innerHeight - r.bottom) >= r.top ? 'down' : 'up'; }
    menuOpen = !menuOpen;
  }

  const nameOf = (list, id) => (list.find((x) => x.id === id) || {}).name || id;
  // 自定义 API 的模型并进来：芯片显示它的名字（custom:<服务>:<模型>）
  const modelList = $derived([...(caps.data?.claude?.models || []), ...cp.models]);
  const curModel = $derived(settings.model || claudeDefaultModel(caps.data));
  const curCustom = $derived(isCustomModel(curModel));
  // 自定义模型清单还没到（冷启动、总线 hello 之前）：芯片先灰着显示占位，推理强度芯片先不判；到了才分得清「已停用」
  const customPending = $derived(curCustom && !cp.modelsReady && !customModelInfo(curModel));
  $effect(() => { if (curCustom && !cp.modelsReady) ensureCustomModels(); });
  // 选中的自定义模型已被删 / 停用：芯片别露出 custom:p-… 这串 id
  const modelName = $derived(curCustom && !customModelInfo(curModel) ? (customPending ? t('自定义模型') : t('已停用的自定义模型')) : nameOf(modelList, curModel));
  // 自定义模型的推理强度按它自己的档位表（设置 › Claude › 模型服务）；表是空的也留着芯片（只有「默认」一项），
  // 面板里还能勾 Ultracode。模型已删 / 清单没到才不显示
  const effortHidden = $derived(curCustom && (customPending || !effortChoices(curModel, caps.data).length));
  // 会话实际模型 ≠ 所选：安全栅门自动回退（system/model_refusal_fallback，scope session）后内核在
  // status.models[sid] 记下「本会话已切到 X」，settings.model 也随 session{swapped} 换成 X——两者
  // 一致时芯片就是 X，什么也不标；人再手动切回原模型才会不一致 → 点线下划 + title 说明
  //（复用 effort mismatch 的样式）。下一轮 bridge 显式传所选模型，这是用户的主动选择，不拦。
  const sessionModel = $derived(session.id ? (status.models || {})[session.id] : null);
  const modelMismatch = $derived(!!(sessionModel && sessionModel.id) && sessionModel.id !== curModel);
  // from 非空 = 安全栅门换来的；为空 = 服务端夹紧后的实况（快照禁 Fable 之类），别把「安全栅门」扣上去
  const modelTitle = $derived(modelMismatch
    ? (sessionModel.from
      ? t('本会话已因安全回退切换到 {model}。所选 {selected} 将于下一轮生效。', { model: nameOf(modelList, sessionModel.id), selected: modelName })
      : t('本会话当前使用 {model}。所选 {selected} 将于下一轮生效。', { model: nameOf(modelList, sessionModel.id), selected: modelName }))
    : '');
  // effort 芯片显示【实际生效】档位（SDK 0.3.257：Stop hook 回报本轮真正发给 API 的档，经组织
  // 上限 / 模型不支持降档之后）——但用户刚改过选择（effortAt 更新）就先显示选择，等下一轮
  // 跑完再以实况为准；实况 ≠ 选择时芯片加点线下划 + title 说明。
  const effortList = $derived(curCustom ? effortChoices(curModel, caps.data) : (caps.data?.claude?.efforts || []));
  // 自定义模型没有「实况」：CLI 回报的是它眼里的官方档位，真正发出去的是代理按档位表写的值——只显示所选
  const effortLive = $derived.by(() => {
    const a = session.id ? status.efforts[session.id] : null;
    return a && a.at > (settings.effortAt || 0) ? a : null;
  });
  const effortApplied = $derived(!curCustom && effortLive && effortLive.level ? effortLive.level : null);
  // 没选 effort = 该模型的 API 默认档（Opus 5.5 是 medium，其余 high；capabilities.effortDefaults）；
  // 自定义模型 = 它的默认档，默认档为空就是「默认」（什么都不发）。选的不在它表里（换模型带过来的）按没选算。
  const effortChosen = $derived(curCustom ? (effectiveEffort(curModel, settings.effort) || defaultEffortFor(curModel) || '') : (settings.effort || claudeEffortFallback(caps.data, curModel)));
  const effortName = $derived(nameOf(effortList, effortApplied || effortChosen));
  // Ultracode（与档位独立的勾选）：芯片不另写「Ultracode」，档名变紫就是开着。实况同 effort：上一轮 getSettings
  // 回报的 applied.ultracode（自定义模型也有），用户刚改过就先按所选；勾着却没真开（工作流被关 / 模型不支持）→ 褪回灰 + 点线
  const ultraChosen = $derived(!!settings.ultracode && !IS_CSNAP);
  const ultraApplied = $derived(effortLive && typeof effortLive.ultracode === 'boolean' ? effortLive.ultracode : null);
  const ultraOn = $derived(ultraApplied ?? ultraChosen);
  const levelMismatch = $derived(!!effortApplied && effortApplied !== effortChosen);
  const ultraMismatch = $derived(ultraApplied !== null && ultraApplied !== ultraChosen);
  const effortMismatch = $derived(levelMismatch || ultraMismatch);
  const effortTitle = $derived(levelMismatch ? t('已选 {selected}，本会话实际生效 {active}', { selected: nameOf(effortList, effortChosen), active: effortName })
    : ultraMismatch ? (ultraChosen ? t('已选择 Ultracode，但上一轮未生效：动态工作流未开启，或模型不支持') : t('上一轮已开启 Ultracode，取消选择将于下一轮生效'))
    : ultraOn ? effortName + ' · Ultracode' : '');
  // 速度档：芯片后面画当前模型上实际生效的档（闪电 / 两枚叠放的闪电；Standard 不画），和模型菜单里拨档上的是同一枚。
  // 想要的档在 settings.speed，型号没有这一档就往下就近，没有速度档就不画（服务端按同一判定发）
  const speedOn = $derived(effectiveTier(settings.speed, modelSpeeds(curModel, caps.data)));
  // 换档：新的一份从下面升上来、旧的往上退，只动 transform / opacity
  function sufIn() {
    if (reduced()) return { duration: 0 };
    return { duration: 260, easing: (k) => 1 - Math.pow(1 - k, 3), css: (k) => `opacity:${k};transform:translateY(${(1 - k) * 7}px)` };
  }
  // 旧的那份退场时脱离布局、原地淡出：position 不能写进 css（那是关键帧，position 不动画、写了等于没写），退场一开始按它此刻的位置直接设上
  function sufOut(node) {
    const l = node.offsetLeft, top = node.offsetTop;
    node.style.position = 'absolute';
    node.style.left = l + 'px';
    node.style.top = top + 'px';
    if (reduced()) return { duration: 0 };
    return { duration: 160, css: (k) => `opacity:${k};transform:translateY(${(k - 1) * 6}px)` };
  }

  // —— 「/」命令菜单：输入框内容整体是 `/xxx`（单 token、无空白）时打开；空格/换行即关。
  // 数据来自 /api/commands（SDK supportedCommands + terminal_slash_commands 段已在数据层藏掉）。
  let slashQ = $state(null);      // null = 关；'' 或查询串 = 开
  let slashIdx = $state(0);
  // 插件命令（ctx.ui.command）排前、按插件分组；内置命令跟后（SlashMenu 画组头）
  const slashItems = $derived(slashQ == null ? [] : [...(IS_CSNAP ? [] : filterPluginCommands(slashQ)), ...filterCommands(status.commands, slashQ)]);
  const slashOn = $derived(slashQ != null && slashItems.length > 0);
  $effect(() => { if (slashOn) return pushBackLayer(() => { slashQ = null; }, { name: 'slash-menu' }); });   // 系统返回先收命令菜单

  // —— 输入建议（官方 prompt suggestion）：上一轮定局后 CLI 预测的下一句（status.suggestions，总线推来）。
  // 输入框空着时替掉占位文字显示；Tab（手机点「填入」键帽）把它填进输入框，改不改都由人再按发送；
  // Esc 收起这一条。在跑 / 快照 / 设置里关了都不显示。
  let empty = $state(true);
  const suggestion = $derived.by(() => {
    if (claudeCs.values.promptSuggestions === false || IS_CSNAP || session.busy || !session.id) return '';
    const s = status.suggestions[session.id];
    return s && !s.dismissed ? s.text : '';
  });
  const showSugg = $derived(!!suggestion && empty && slashQ == null);
  function acceptSuggestion() {
    if (!suggestion || !field) return;
    // 以 DOM 为准再核一次：有字就绝不覆盖（万一哪条路径灌了文本却没触发 input）
    if ((field.innerText || '').trim()) { empty = false; return; }
    field.innerText = suggestion;
    onInput();
    field.focus();
    placeCaretEnd(field);
  }
  function dismissSuggestion() {
    const s = session.id ? status.suggestions[session.id] : null;
    if (s) s.dismissed = true;
  }

  function onInput() {
    syncFieldState();
    noteComposerText(empty ? '' : field?.innerText || '');
    // 新对话里开始打字：让服务端提前起好 CLI（只对新会话生效、自带节流，见 prewarmNewChat）
    if (!empty) prewarmNewChat();
  }
  // 输入框内容 → 占位 / 「/」菜单状态（用户输入与草稿恢复共用）
  function syncFieldState() {
    const raw = field?.innerText || '';
    empty = !raw.trim();   // trim 连 contenteditable 的 &nbsp; 填充一起去掉
    // 删空后 contenteditable 常留一个 <br>：:empty 不再命中，占位文字（含输入建议）就出不来——没字了就清干净。
    if (empty && field && field.firstChild && field.textContent === '') field.replaceChildren();
    const txt = raw.replace(/ /g, ' ');
    const m = /^\s*\/([^\s/]*)\s*$/.exec(txt);
    const q = m && !/\n/.test(txt.trim()) ? m[1] : null;
    if (q !== slashQ) slashIdx = 0;
    slashQ = q;
    if (q != null) loadCommands();
  }
  function placeCaretEnd(el) {
    try { const r = document.createRange(); r.selectNodeContents(el); r.collapse(false); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); } catch {}
  }
  function pickSlash(c) {
    if (!c || !field) return;
    // 插件的模板命令：选中 = 把模板换进输入框（人改完再发）；动作命令同内置——填「/名字 」等人补参数，发送时交给插件（见 submit）
    if (c.plugin && c.mode === 'template') {
      field.innerText = String(c.template || '');
      slashQ = null;
      onInput();
      field.focus();
      placeCaretEnd(field);
      return;
    }
    field.textContent = '/' + c.name + ' ';
    empty = false;
    slashQ = null;
    noteComposerText(field.innerText);
    field.focus();
    placeCaretEnd(field);
  }

  // 「＋」菜单里插件的动作（ctx.ui.composerAction）：把输入框此刻的文字交给插件，回的 insert 换掉输入框内容
  function runComposerAction(a) {
    runPluginUi(a, 'composerAction', { sessionId: session.id || null, text: fieldText() });
  }

  // —— Add files：选文件 / 粘贴(Ctrl+V) / 拖拽 → /api/upload（base64）→ 暂存附件 ——
  function pickFiles() { fileInput && fileInput.click(); }
  function pickPhotos() { photoInput && photoInput.click(); }
  // 统一附件入口：选文件 / 粘贴图片 / 拖拽文件三条路都汇到这里。逐个上传，pending 期间显示占位。
  // 桌面壳零拷贝（#7）：OS 文件自带本机绝对路径（webUtils.getPathForFile）→ 非图片直接
  // 引用原路径当附件，不读字节、无 20MB 上限；图片保持上传——vision 与历史缩略图链路
  // 依赖 uploads 副本。粘贴的剪贴板图片没有路径，天然走上传。
  async function addFiles(fileList) {
    for (const f of [...(fileList || [])]) {
      if (!f) continue;
      const isImgFile = (f.type || '').startsWith('image/');
      // 视频：留一个本地 blob 地址（vurl，不进 url——url 只给图片用，发出去的气泡也只认图片的 url），瓦片用 <video> 定格首帧当封面、点开直接播
      const vurl = !isImgFile && isVideoFile(f) ? URL.createObjectURL(f) : '';
      const localPath = isImgFile ? '' : nativePathForFile(f);
      if (localPath) {
        compose.attachments.push({ path: localPath, name: f.name || localPath.split(/[\\/]/).pop(), kind: 'file', url: null, pending: false, local: true, ...(vurl ? { vurl } : {}) });
        continue;
      }
      // 走 /api/upload-chunk 流式落盘（服务端上限 2 GB）；老的 base64 单发 /api/upload 封顶 20MB，手机录屏动辄超。
      // 先放占位（pending）再上传——上传期间附件先可见，用户点发送会被 uploading 拦住。
      const isImg = (f.type || '').startsWith('image/');
      const name = f.name || (isImg ? 'image.png' : 'file');   // 粘贴的截图常无文件名，兜底
      await uploadAttachment(compose.attachments, f, {
        draft: { path: null, name, kind: isImg ? 'image' : 'file', url: isImg ? URL.createObjectURL(f) : null, pending: true, ...(vurl ? { vurl } : {}) },
        upload: (file) => api.uploadBlob(name, file),
        onError: () => { if (vurl) { try { URL.revokeObjectURL(vurl); } catch {} } uiAlert(t('上传失败：{name}', { name })); },
      });
    }
  }
  // e.target.files 是活的 FileList——必须先浅拷贝再清 value，否则 value='' 原地清空列表，
  // addFiles 永远拿到空（选文件通路全灭，手机端唯一入口就是它；粘贴/拖拽传真数组不受影响）。
  async function onFiles(e) { await addFiles(filesFromInput(e)); }
  function removeAtt(a) {
    if (a.vurl) { try { URL.revokeObjectURL(a.vurl); } catch {} }
    removeAttachment(compose.attachments, a);
  }
  // —— 视频附件：和图片一样显示成方形瓦片（封面 + 播放标），点开进统一查看器播 ——
  // 封面依次试：本地 blob 用 <video> 定格首帧（本机引用 / 上传中 / 刚传完都有）→ 已传上去的走服务端抽帧（/api/upload/raw?thumb=1，
  // 刷新后恢复的草稿只剩这条）；浏览器解不了的编码（HEVC 之类）两条都不通时落回原来的文件名卡。
  const VIDEO_RE = /\.(mp4|webm|mov|m4v|mkv|avi|3gp)$/i;
  const isVideoFile = (f) => (f.type || '').startsWith('video/') || VIDEO_RE.test(f.name || '');
  const uploadedFile = (a) => (!a.pending && !a.local && a.path ? (UPLOAD_FILE_RE.exec(a.path) || [])[1] || '' : '');
  function vidCover(a) {
    if (a.kind === 'image' || a.kind === 'folder' || a.kind === 'chat') return null;
    if (!a.vurl && !VIDEO_RE.test(a.name || a.path || '')) return null;
    if (a.vurl && !a.vdead) return { video: a.vurl };
    if (uploadedFile(a) && !a.tdead) return { img: uploadThumbUrl(a.path, '1') };
    return null;
  }
  // 点输入栏里的图片 / 视频瓦片：统一查看器，在已附的几项之间左右切（还没发出去，不进会话画廊）。
  // 图片用本地 blob: 预览地址，零网络；视频传完了走 uploads 原件（服务端 Range 流），还没传完 / 本机引用就播本地 blob。量瓦片位置给开场动画。
  function openAttMedia(a, el) {
    const list = compose.attachments.filter((x) => (x.kind === 'image' && x.url) || vidCover(x));
    const i = list.indexOf(a);
    if (i < 0) return;
    const r = rectOf(el);
    openPreview(list.map((x, j) => {
      const geo = j === i && r ? { originRect: r } : {};
      if (x.kind === 'image') return { origin: 'url', key: 'cmp:' + (x.path || x.url), url: x.url, name: x.name, kind: 'image', ...geo };
      const file = uploadedFile(x);
      if (file) return { origin: 'upload', key: 'att:' + file, file, name: x.name, kind: 'video', ...geo };
      return { origin: 'url', key: 'cmp:' + (x.path || x.vurl), url: x.vurl, name: x.name, kind: 'video', ...geo };
    }), i);
  }
  // 已传上去的文件附件（pdf / 文档 / 音视频…）点名字预览 uploads 里的原件；本机引用、上传中的不给点
  const UPLOAD_FILE_RE = /[\\/]uploads[\\/]([^\\/]+)$/;
  function composeDesc(a) {
    if (a.pending || a.local || !a.path) return null;
    const file = (UPLOAD_FILE_RE.exec(a.path) || [])[1];
    return file ? { origin: 'upload', key: 'att:' + file, file, name: a.name } : null;
  }
  const uploading = $derived(compose.attachments.some((a) => a.pending));
  // 发送键上的墨位：在传的附件里有进度的（文件夹）取平均；都没有进度（单个文件一次传完）给 -1，键自己慢慢爬到一半等着
  const uploadProg = $derived.by(() => {
    const pend = compose.attachments.filter((a) => a.pending);
    if (!pend.length) return null;
    const known = pend.filter((a) => typeof a.prog === 'number');
    return known.length ? known.reduce((n, a) => n + a.prog, 0) / known.length : -1;
  });
  let sendKey = $state();   // 右下角那颗键（components/claude/SendKey）：真的发出去时叫它演一下

  // —— 挂载文件夹（Claude Design 那种「挂上去，按需读」）——
  // 整个目录树原样传进本人 uploads/<时间戳>-<名字>/，只把【文件夹绝对路径】作为一条附件带走；
  // 后端提示词让 Claude 用 Read/Glob/Grep 按需读，不把内容一股脑塞进上下文。
  function pickFolder() { dirInput && dirInput.click(); }
  async function onDirInput(e) {
    const fl = [...(e.target.files || [])];
    e.target.value = '';
    // 桌面壳零拷贝：从首个文件的绝对路径反推所选文件夹的本机路径，直接引用原目录。
    const root = localFolderRoot(fl);
    if (root) { pushLocalFolder(root.path, root.name); return; }
    // 服务端在别处：默认只引用电脑上的这个文件夹（卡上可改为上传）
    const dref = canRefDeviceFolder() ? localFolderRoot(fl, localPathOf) : null;
    if (dref) { pushDeviceFolder(dref.path, dref.name, { files: fl }); return; }
    const { items, stat } = itemsFromDirInput(fl);
    if (!items.length) return;
    for (const g of groupByRoot(items)) await addFolder(g.name, g.items, stat);
  }

  // webkitdirectory 的 FileList：file.webkitRelativePath = "选中文件夹/子路径"，
  // 绝对路径以「\子路径」结尾 → 截掉即得文件夹本身的绝对路径。空文件夹选不出文件，
  // 推不出路径（也没东西可挂），回落原上传通路自然空转。
  // pathOf：默认 nativePathForFile（服务端在本机才给路径）；引用电脑上的文件夹时传 localPathOf（不看服务端在哪）。
  function localFolderRoot(files, pathOf = nativePathForFile) {
    const f = files?.[0];
    const rel = f?.webkitRelativePath || '';
    if (!rel.includes('/')) return null;
    const abs = pathOf(f);
    if (!abs) return null;
    const sep = abs.includes('\\') ? '\\' : '/';
    const norm = abs.replace(/[\\/]/g, sep);
    const sub = rel.slice(rel.indexOf('/')).replace(/\//g, sep);
    if (!norm.toLowerCase().endsWith(sub.toLowerCase())) return null;
    return { path: norm.slice(0, norm.length - sub.length), name: rel.split('/')[0] };
  }
  function pushLocalFolder(localPath, name) {
    compose.attachments.push({ path: localPath, name, kind: 'folder', url: null, count: null, note: '', pending: false, local: true });
  }

  // —— 引用电脑上的文件夹（服务端在别处时，lib/deviceRefs.js）——
  // 不上传，只把「这台设备 + 路径」交给 Claude，它经设备工具按需读。卡上「改为上传」再整树传一份副本：
  // 选文件夹得到的 File 列表 / 拖进来的目录条目留在这里备用——不进 $state（上万个 File 进深代理白耗）。
  const refSources = new Map();   // 附件 path → { files } | { entry }
  function pushDeviceFolder(localPath, name, src) {
    const att = deviceFolderAttachment(localPath, name);
    if (compose.attachments.some((x) => x.path === att.path)) return;
    if (src) refSources.set(att.path, src);
    compose.attachments.push(att);
  }
  async function refToUpload(a) {
    const src = refSources.get(a.path);
    refSources.delete(a.path);
    removeAtt(a);
    if (src?.files) {
      const { items, stat } = itemsFromDirInput(src.files);
      for (const g of groupByRoot(items)) await addFolder(g.name, g.items, stat);
    } else if (src?.entry) await addDropped([src.entry]);
  }

  async function addFolder(name, items, stat) {
    const att = { path: null, name, kind: 'folder', url: null, count: items.length, prog: 0, note: '', pending: true };
    compose.attachments.push(att);
    const live = compose.attachments[compose.attachments.length - 1];   // 代理引用，直改才驱动 UI
    try {
      const root = await api.uploadFolderInit(name);
      let done = 0;
      await pool(items, 5, async (it) => {
        // rel 带着顶层文件夹名（"我的项目/src/a.js"），而挂载根【本身就是】这个文件夹——
        // 原样传会套两层（<根>/我的项目/src/...），Claude 还得多下一级。剥掉首段。
        const frel = it.rel.split('/').slice(1).join('/') || it.file.name;
        await api.uploadBlob(it.file.name || 'file', it.file, { fdir: root.dirName, frel });
        live.prog = ++done / items.length;
      });
      live.path = root.path; live.pending = false;
      // 「跳过了 node_modules / 超限截断」写进卡片副行——绝不能用 window.alert：
      // 它会把主线程整个挡住（自动化里更是直接挂死），而这只是条附带说明。
      live.note = stat ? skipNote(stat) : '';
    } catch {
      uiAlert(t('文件夹上传失败：{name}', { name }));
      compose.attachments = compose.attachments.filter((x) => x !== live);
    }
  }

  // —— 拖拽文件进输入栏（桌面）——把文件拖到卡片上直接当附件。只对「文件」拖拽响应，拖文本不干扰。
  let dragOver = $state(false);
  function dtHasFiles(dt) { return !!dt && Array.from(dt.types || []).includes('Files'); }
  function onDragOver(e) { if (!dtHasFiles(e.dataTransfer)) return; e.preventDefault(); dragOver = true; }
  function onDragLeave(e) { if (!e.currentTarget.contains(e.relatedTarget)) dragOver = false; }   // 离开子元素不算，离开整块才灭
  function onDrop(e) {
    if (!dtHasFiles(e.dataTransfer)) { dragOver = false; return; }
    e.preventDefault();
    dragOver = false;
    // 桌面壳：顶层文件夹拿得到本机路径 → 零拷贝挂载原目录（20GB 目录秒挂，不复制）；
    // 散文件交给 addFiles（非图片同样零拷贝）。任何文件夹拿不到路径（旧壳/网页）→
    // 整批回落原整树上传。所有 dataTransfer 读取必须在【同步段】完成。
    if (refDirsFromDrop(e, canRefDeviceFolder())) return;
    // 拖进来的有文件夹 → 走整树「挂载」；纯文件维持原来的逐个附件上传。
    // entriesFromDrop 必须在这里【同步】调用：await 之后 dataTransfer 就废了。
    if (dropHasDirs(e)) { addDropped(entriesFromDrop(e)); return; }
    addFiles(e.dataTransfer.files);
  }
  // device：服务端在别处——文件夹改成「引用电脑上的」（目录条目留着，卡上改为上传时用）
  function refDirsFromDrop(e, device = false) {
    const items = [...(e.dataTransfer?.items || [])].filter((it) => it.kind === 'file');
    const dirs = [];
    const files = [];
    for (const it of items) {
      const entry = it.webkitGetAsEntry?.();
      const f = it.getAsFile?.();
      if (entry?.isDirectory) {
        const p = f ? (device ? localPathOf(f) : nativePathForFile(f)) : '';
        if (!p) return false;
        dirs.push({ path: p, name: (f && f.name) || entry.name, entry });
      } else if (f) files.push(f);
    }
    if (!dirs.length) return false;
    for (const d of dirs) device ? pushDeviceFolder(d.path, d.name, { entry: d.entry }) : pushLocalFolder(d.path, d.name);
    if (files.length) addFiles(files);
    return true;
  }
  // 一次拖拽可能文件夹与散文件混着来：文件夹各挂一条，散文件照旧逐个当附件。
  async function addDropped(entries) {
    const { items, stat } = await walkEntries(entries);
    if (!items.length) return;
    for (const g of groupByRoot(items)) {
      if (g.isDir) await addFolder(g.name, g.items, stat);
      else await addFiles(g.items.map((x) => x.file));
    }
  }

  // 挂起中（模型已停笔、只在等后台任务）：输入栏按空闲处理——发送键照常，新消息接力进同一个进程，
  // 后台任务照跑。停后台任务走工作台「任务」页（逐条 ⏹ / 结束等待），不再只剩一个会连带杀掉它们的停止键。
  const holding = $derived(!!bgHoldNow());
  const busyNow = $derived(session.busy && !holding);
  // 这个会话在不在跑还没经服务端确认（切会话 / 回前台后的头几百毫秒；网络慢时更久）：
  // 发送键换成缓冲圈、暂不放行——它要是其实在跑，这时发出去会被当成新一轮、把在跑的那轮顶掉。
  // 离线不算（离线发送有自己的明确报错）。确认一到（在跑 → 停止键；没跑 → 发送键）立刻换回。
  const verifying = $derived(chat.unverified && !!session.id && !session.busy && !ui.offline && !IS_CSNAP);

  // innerText（非 textContent）：保留 contenteditable 里 <br>/<div> 代表的换行，
  // 多行 prompt / 粘贴的代码不再被压成一行。\u00a0 是 contenteditable 的填充空格。
  const fieldText = () => (field?.innerText || '').replace(/\u00a0/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  const clearField = () => { field.textContent = ''; empty = true; noteComposerText(''); };
  const refill = (txt) => { if (field && !fieldText()) { field.innerText = txt; onInput(); } };

  // 官方 Code 页：Claude 工作中 回车 = 插话（priority next，做完手头这一步就读，不打断），
  // Ctrl/Cmd+Enter = 稍后发送（排进队列，这一轮结束后合并发出）；空闲时两者都是普通发送。
  // 快照访客没有插话/排队（服务端也不给）：运行中照旧只有停止键。
  const canSteer = $derived(!IS_CSNAP && !!session.id);
  function submit(mode = 'send', viaKey = false) {
    if (uploading) return;   // 附件还在上传——发送按钮已是禁用态，等传完再发
    const txt = fieldText();
    if (!txt && !compose.attachments.length) return;
    // 插件的动作命令（/名字 后面的文字）：不发给 Claude，交给插件的 handler；回的 insert / send / toast 由 lib/pluginUi 落地
    const pa = IS_CSNAP ? null : matchPluginAction(txt);
    if (pa) {
      clearField();
      runPluginUi(pa.cmd, 'command', { args: pa.args, sessionId: session.id || null }).then((r) => { if (!r) refill(txt); });
      return;
    }
    if (verifying) { requestSync('send-wait'); return; }   // 文字留在输入框里，确认后再按一次
    if (busyNow) {
      if (!canSteer) return;
      sendKey?.fx(mode === 'queue' ? 'queue' : 'steer', viaKey);
      clearField();
      (mode === 'queue' ? queueSend(txt) : steer(txt)).then((ok) => { if (!ok) refill(txt); });
      return;
    }
    // 挂起等后台任务时 Ctrl+Enter 也排队（官方：在跑就排）；回车照旧接力进同一个进程
    if (mode === 'queue' && holding && canSteer) {
      sendKey?.fx('queue', viaKey);
      clearField();
      queueSend(txt).then((ok) => { if (!ok) refill(txt); });
      return;
    }
    sendKey?.fx('send', viaKey);
    clearField();
    send(txt);
  }
  // 触屏（手机软键盘没有 Shift）：Enter = 换行，发送靠按钮——与 claude.ai 移动端一致。
  // 桌面保持 Enter 发送 / Shift+Enter 换行。
  const touchUI = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
  function onKey(e) {
    // 「/」菜单开着：上下选、Enter/Tab 选中、Esc 关；其余键照常输入（oninput 会重算过滤）。
    if (slashQ != null && slashItems.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); slashIdx = (slashIdx + 1) % slashItems.length; return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); slashIdx = (slashIdx - 1 + slashItems.length) % slashItems.length; return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pickSlash(slashItems[slashIdx]); return; }
      if (e.key === 'Escape') { e.preventDefault(); slashQ = null; return; }
    }
    // 输入建议亮着（输入框空）：Tab 填入、Esc 收起。输入框有字时 Tab 照旧（移焦点）。
    if (showSugg && !e.isComposing) {
      if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) { e.preventDefault(); acceptSuggestion(); return; }
      if (e.key === 'Escape') { e.preventDefault(); dismissSuggestion(); return; }
    }
    // Ctrl/Cmd+Enter：工作中 = 稍后发送；空闲 = 普通发送（触屏也认外接键盘）
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit('queue', true); return; }
    if (e.key === 'Enter' && !e.shiftKey && !touchUI) { e.preventDefault(); submit('send', true); return; }
    // 输入框空着按 ↑：取回最后一条排队消息编辑（官方 handleDequeueLastQueued）
    if (e.key === 'ArrowUp' && empty && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && queuedItems(session.id).length) {
      e.preventDefault(); editLastQueued(); return;
    }
    // 工作中 Shift+Esc：最后一条还没读到的插话「立即打断」——停下当前这一步、马上发出它（不碰输入框里的字）
    if (e.key === 'Escape' && e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && session.busy && retractableSteers().length) {
      e.preventDefault(); forceSteer(retractableSteers()[0].uuid); return;
    }
    // 没有排队消息时，↑ / 工作中 Esc 撤回最后一条 Claude 还没读到的插话（它还是虚的）
    if ((e.key === 'ArrowUp' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey || e.key === 'Escape' && session.busy) && empty && !queuedItems(session.id).length && retractableSteers().length) {
      e.preventDefault(); retractLastSteer(); return;
    }
    // 工作中按 Esc：先把最后一条排队消息召回输入框（官方 onEscapeRecall）
    if (e.key === 'Escape' && empty && session.busy && queuedItems(session.id).length) { e.preventDefault(); editLastQueued(); return; }
    // 工作中按 Esc：停下（和终端里一样）。上面几条——收菜单、撤回插话、召回排队消息——先接手；模型 / 档位 / ＋ 菜单开着时 Esc 归它们；
    // 组字中的 Esc 是取消候选，不算。屏幕上的停止键跟着按一下。
    if (e.key === 'Escape' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && !e.isComposing && busyNow && !pickerOpen && !effortOpen && !menuOpen) {
      e.preventDefault(); sendKey?.stopViaKey();
    }
  }
  // 官方整卡 cursor-text：点卡片空白处（内边距、工具条空档）等于点输入框——聚焦并把光标放到末尾。
  // 只认「空白容器」本身被点中；按钮、弹层、附件卡各管各的。从输入框里拖选到空白处松手时
  // click 落在公共祖先上，这时有选区，不去收拢它。
  function onCardClick(e) {
    if (!field || !(e.target === e.currentTarget || e.target.matches?.('.toolbar, .left, .right, .field-wrap, .attachments'))) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && field.contains(sel.anchorNode)) return;
    field.focus();
    placeCaretEnd(field);
  }
  // 粘贴：剪贴板里有文件（截图 / 复制的图片）→ 当附件上传；否则纯文本插入（富文本不带样式）。
  function onPaste(e) {
    const dt = e.clipboardData;
    if (!dt) return;
    const files = [];
    if (dt.files && dt.files.length) files.push(...dt.files);
    else if (dt.items) { for (const it of dt.items) if (it.kind === 'file') { const f = it.getAsFile(); if (f) files.push(f); } }
    if (files.length) { e.preventDefault(); addFiles(files); return; }
    const txt = dt.getData('text/plain');
    if (txt == null) return;
    e.preventDefault();
    try { document.execCommand('insertText', false, txt); } catch {}
  }
</script>

<!-- 点空白聚焦只是指针便利，键盘本就能 Tab 进输入框 -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<div class="composer" data-stage="composer" data-pet-ground="desk" data-pet-pref="3" data-pet-inset="14" class:drag-over={dragOver} ondragover={onDragOver} ondragleave={onDragLeave} ondrop={onDrop} onclick={onCardClick} role="group">
  {#if dragOver}
    <div class="drop-veil">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V4M8 8l4-4 4 4"/><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/></svg>
      <span>{t('拖放到此处以添加附件 · 支持整个文件夹')}</span>
    </div>
  {/if}
  {#if compose.attachments.length}
    <div class="attachments">
      {#each compose.attachments as a, ai (a.path || 'pending-' + ai)}
        {@const vc = vidCover(a)}
        <div class="att" class:img={a.kind === 'image' || !!vc} class:pending={a.pending} class:dir={a.kind === 'folder' || a.kind === 'chat'} use:dragOut={() => attDragSrc(a)}>
          {#if a.kind === 'image' && a.url}
            <button class="att-view" aria-label={t('预览图片')} onclick={(e) => openAttMedia(a, e.currentTarget)}><img src={a.url} alt={a.name} data-fallback={a.local ? undefined : uploadThumbUrl(a.path)} /></button>
          {:else if vc}
            <button class="att-view att-vid" aria-label={t('预览 {name}', { name: a.name })} title={a.name} onclick={(e) => openAttMedia(a, e.currentTarget)}>
              {#if vc.video}
                <!-- svelte-ignore a11y_media_has_caption -->
                <video src={vc.video + '#t=0.1'} muted playsinline preload="metadata" tabindex="-1" onerror={() => { a.vdead = true; }}></video>
              {:else}
                <img src={vc.img} alt={a.name} onerror={() => { a.tdead = true; }} />
              {/if}
              {#if !a.pending}<span class="att-play" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M9.2 6.6v10.8a.7.7 0 0 0 1.07.6l8.5-5.4a.7.7 0 0 0 0-1.2l-8.5-5.4a.7.7 0 0 0-1.07.6Z"/></svg></span>{/if}
            </button>
          {:else if a.kind === 'chat'}
            <!-- 引用对话（侧栏拖一条会话进来，lib/chatQuote.js）：对话气泡图标 + 标题 + 条数 -->
            <span class="att-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12.2c0 3.9-3.6 7-8 7-1.1 0-2.2-.2-3.1-.6L4.5 20l1.2-3.5C4.6 15.3 4 13.8 4 12.2c0-3.9 3.6-7 8-7s8 3.1 8 7z"/><path d="M8.6 11h6.8M8.6 14h4.2"/></svg></span>
            <span class="att-col">
              <span class="att-name">{a.name}</span>
              <span class="att-sub">{a.pending ? t('正在整理对话…') : t('引用对话 · {n} 条消息', { n: a.count || 0 })}</span>
            </span>
          {:else if a.kind === 'folder'}
            <span class="att-ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 7.2c0-1.5 1.2-2.7 2.7-2.7h3.4l2 2.3h6.2c1.5 0 2.7 1.2 2.7 2.7v8.3c0 1.5-1.2 2.7-2.7 2.7H6.2c-1.5 0-2.7-1.2-2.7-2.7z"/></svg></span>
            <span class="att-col">
              <span class="att-name">{a.name}</span>
              {#if a.device}
                <!-- 引用电脑上的文件夹（没上传）：Claude 经设备工具按需读；还留着原始文件时可改为上传一份副本 -->
                <span class="att-sub" title={t('未上传。Claude 将从此电脑按需读取，需保持客户端运行。')}>{t('位于「{device}」 · 按需读取', { device: a.device.name || thisDeviceName() || t('此电脑') })}{#if refSources.has(a.path)}{' · '}<button class="att-link" onclick={() => refToUpload(a)}>{t('改为上传')}</button>{/if}</span>
              {:else}
                <span class="att-sub">{a.pending ? t('上传中 {pct}%', { pct: Math.round((a.prog || 0) * 100) }) : a.count == null ? t('本机引用 · 按需读取') : t('{n} 个文件 · 按需读取{note}', { n: a.count, note: a.note ? ' · ' + a.note : '' })}</span>
              {/if}
            </span>
          {:else}
            {@const desc = composeDesc(a)}
            {#if desc}<button class="att-name att-open" title={t('预览 {name}', { name: a.name })} onclick={(e) => openChatItem(desc, e.currentTarget)}>{a.name}</button>
            {:else}<span class="att-name">{a.name}</span>{/if}
          {/if}
          {#if a.pending && a.kind !== 'folder' && a.kind !== 'chat'}<span class="att-spin"></span>{/if}
          <button class="att-x" aria-label={t('移除')} onclick={() => removeAtt(a)}>×</button>
        </div>
      {/each}
    </div>
  {/if}

  {#if slashQ != null && slashItems.length}<SlashMenu items={slashItems} active={slashIdx} onPick={pickSlash} onHover={(i) => (slashIdx = i)} />{/if}
  <div class="field-wrap">
    <div class="field" class:sugg={showSugg} bind:this={field} data-stage="composer.input" data-sel-composer contenteditable="true" data-ph={showSugg ? suggestion : placeholder} role="textbox" tabindex="0" aria-multiline="true" onkeydown={onKey} oninput={onInput} onpaste={onPaste} onfocus={prewarmNewChat} onblur={() => setTimeout(() => (slashQ = null), 120)}></div>
    {#if showSugg}
      <!-- mousedown 不抢焦点：桌面上点键帽等同按 Tab；手机没有 Tab 键，这是唯一入口 -->
      <button class="sg-key" type="button" tabindex="-1" title={t('填入建议（Tab）· 收起（Esc）')} aria-label={t('填入建议：{text}', { text: suggestion })} onmousedown={(e) => e.preventDefault()} onclick={acceptSuggestion}>{touchUI ? t('填入') : 'Tab'}</button>
    {/if}
  </div>

  <div class="toolbar">
    <div class="left">
      <div class="plus-wrap">
        <button class="tbtn plus" data-stage="composer.attach" bind:this={plusBtn} aria-label={t('附件与功能')} onclick={toggleMenu}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
        </button>
        {#if menuOpen}<AddMenu dir={menuDir} onClose={() => (menuOpen = false)} onPickFiles={pickFiles} onPickPhotos={pickPhotos} onPickFolder={pickFolder} startView={menuStart}
          pluginActions={IS_CSNAP ? [] : pluginUi.composerActions} onPluginAction={runComposerAction} />{/if}
      </div>
      {#if settings.research}
        <button class="chip" aria-label={t('Research 已开启')} onclick={toggleMenu}>
          <svg viewBox="0 0 20 20" fill="currentColor"><path d={menuIcon('research')} /></svg>
        </button>
      {/if}
      {#if oStyleOn}
        <button class="chip" aria-label={t('输出风格：{name}', { name: outputStyleLabel(effOStyle) })} title={t('输出风格：{name}', { name: outputStyleLabel(effOStyle) })} onclick={() => toggleMenu('ostyle')}>
          <svg viewBox="0 0 20 20" fill="currentColor"><path d={menuIcon('feather')} /></svg>
        </button>
      {/if}
      <!-- 一颗环 = 权限模式 + 用量：环色是当前档位（手动灰 / 接受编辑紫 / 计划青 / 自动橙 / 绕过权限红），填充是上下文占比，
           点开上半选模式、下半看用量（Ctrl+Shift+M）。快照访客固定手动，不给。放左侧空位：右侧只留「模型 / Effort / 发送」，
           窄屏（折叠屏分屏、小窗）不会被挤到把发送键顶出卡片 -->
      {#if !IS_CSNAP}<QuotaRing model={curModel} custom={curCustom} />{/if}
    </div>
    <div class="right">
      <div class="model-wrap">
        <button class="model" class:mismatch={modelMismatch} class:pending={customPending} title={modelTitle || (curCustom && customModelInfo(curModel)?.hidden ? t('此服务已在模型菜单中隐藏') : '')} bind:this={modelBtn} data-stage="composer.model" onclick={togglePicker}><span class="mtxt" use:chipMarquee><span>{modelName}</span></span>{#key speedOn}{#if speedOn !== 'standard'}<span class="model-suf" role="img" aria-label={TIER_NAME[speedOn]} title={TIER_NAME[speedOn]} in:sufIn out:sufOut>{@html claudeSpeedMark(speedOn)}</span>{/if}{/key}</button>
        {#if pickerOpen}<ModelPicker onClose={() => (pickerOpen = false)} dir={pickerDir} />{/if}
      </div>
      {#if !effortHidden}
      <div class="model-wrap eff">
        <button class="model lvl" class:mismatch={effortMismatch} class:ultra={ultraOn} title={effortTitle} bind:this={effortBtn} onclick={toggleEffort}><span class="mtxt">{effortName}</span></button>
        {#if effortOpen}<EffortPanel onClose={() => (effortOpen = false)} dir={effortDir} />{/if}
      </div>
      {/if}
      <!-- 发送 / 停止键：空着是淡键，有字墨漫上来；干活时是停止，又打了字就两颗并排（停止在左、发送在最右）；
           「稍后发送」在 Ctrl+Enter、长按和右键里。造型与动效见 components/claude/SendKey -->
      <SendKey bind:this={sendKey} busy={busyNow} has={!empty || compose.attachments.length > 0} upload={uploadProg} {verifying} {canSteer} touch={touchUI}
        scope={session.id || ''} onsend={(mode) => submit(mode)} onstop={() => stop()} />
    </div>
  </div>

  <input type="file" multiple hidden bind:this={fileInput} onchange={onFiles} />
  <!-- 只收图片和视频：安卓壳据此改开系统照片选择器（MainActivity.onShowFileChooser，两样都列） -->
  <input type="file" multiple hidden accept="image/*,video/*" bind:this={photoInput} onchange={onFiles} />
  <!-- webkitdirectory：选文件夹（触屏没有文件夹拖拽，这是手机端唯一入口） -->
  <input type="file" hidden bind:this={dirInput} onchange={onDirInput} webkitdirectory="" directory="" />
</div>

<style>
  /* claude.ai 输入栏原件（ion-dist shared-14 容器 + CSS 的 shadow-composer / -hover / -focus 三态）：
     常态 = 淡描边 + 3.5% 软投影；悬停（且没悬在里面的按钮上）= 描边加深；聚焦（focus-within）=
     描边加深 + 投影加深到 7.5%。描边暗色走 1px 内圈、亮色走 1px 外圈（官方 --cds-ring-inner/outer），
     颜色 = 正文色 10% → 20%（--cds-border → --cds-border-strong）。圆角 20px、200ms 过渡、整卡 cursor:text。 */
  .composer {
    --cmp-ring: rgba(255,255,255,.10); --cmp-ring-strong: rgba(255,255,255,.20);
    --cmp-ring-in: 1px; --cmp-ring-out: 0px;
    --cmp-shadow: 0 4px 20px rgba(0,0,0,.035), inset 0 0 0 var(--cmp-ring-in) var(--cmp-ring), 0 0 0 var(--cmp-ring-out) var(--cmp-ring);
    --cmp-shadow-hover: 0 4px 20px rgba(0,0,0,.035), inset 0 0 0 var(--cmp-ring-in) var(--cmp-ring-strong), 0 0 0 var(--cmp-ring-out) var(--cmp-ring-strong);
    --cmp-shadow-focus: 0 4px 20px rgba(0,0,0,.075), inset 0 0 0 var(--cmp-ring-in) var(--cmp-ring-strong), 0 0 0 var(--cmp-ring-out) var(--cmp-ring-strong);
    position: relative; width: 100%; background: var(--card); border-radius: 20px; box-shadow: var(--cmp-shadow); padding: 14px 12px 10px;
    cursor: text; transition: background-color .2s, box-shadow .2s, opacity .2s;
  }
  :global(html[data-theme="light"]) .composer {
    --cmp-ring: rgba(11,11,11,.10); --cmp-ring-strong: rgba(11,11,11,.20);
    --cmp-ring-in: 0px; --cmp-ring-out: 1px;
  }
  /* 官方 hover 变体只在能悬停的设备上生效（Tailwind v4 的 @media (hover:hover)），触屏不会粘住悬停态 */
  @media (hover: hover) {
    .composer:hover:not(:has(button:hover, a:hover, [role=button]:hover, label:hover)) { box-shadow: var(--cmp-shadow-hover); }
  }
  .composer:focus-within { box-shadow: var(--cmp-shadow-focus); }
  /* 整卡 cursor:text 会被子孙继承：卡内弹层（模型 / Effort / + 菜单 / 「/」菜单 / 额度面板）与附件卡回普通光标（按钮全局已是 pointer） */
  .composer :global(:is([role=menu], [role=listbox], [role=dialog], .qr-wrap)), .att { cursor: default; }
  /* 拖拽文件悬停：卡片描边高亮 + 覆盖一层「拖到此处」提示（pointer-events:none 让拖放事件穿透到卡片） */
  .composer.drag-over { box-shadow: var(--cmp-shadow-focus), inset 0 0 0 2px var(--serif); }
  .drop-veil { position: absolute; inset: 0; z-index: 3; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px;
    border-radius: 20px; border: 2px dashed var(--serif); background: var(--card); color: var(--serif); font-size: 14px; pointer-events: none; }
  .drop-veil svg { width: 26px; height: 26px; }
  .drop-veil span { text-align: center; padding: 0 16px; }   /* 英文较长会折行：折行时居中 */
  .attachments { display: flex; flex-wrap: wrap; gap: 7px; padding: 2px 6px 10px; }
  .att { position: relative; display: flex; align-items: center; height: 52px; border-radius: 12px; overflow: hidden; background: var(--hover); }
  .att.img { width: 52px; }
  .att img, .att video { width: 52px; height: 52px; object-fit: cover; display: block; }
  .att video { pointer-events: none; background: #000; }
  /* 视频瓦片：封面中间垫一枚半透明圆底播放标（和 agy 附件同一个三角） */
  .att-vid { position: relative; }
  .att-play { position: absolute; left: 50%; top: 50%; width: 22px; height: 22px; margin: -11px 0 0 -11px; border-radius: 50%;
    background: rgba(0,0,0,.5); display: flex; align-items: center; justify-content: center; pointer-events: none; }
  .att-play svg { width: 13px; height: 13px; fill: #fff; }
  .att-view { display: block; padding: 0; border: 0; background: none; cursor: zoom-in; }
  .att-name { padding: 0 12px; font-size: 13px; color: var(--text); max-width: 170px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .att-open { align-self: stretch; border: 0; background: none; font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
  .att-x { position: absolute; top: 0; right: 0; width: 17px; height: 17px; border-radius: 50%; background: rgba(0,0,0,.6); color: #fff; font-size: 13px; line-height: 1; display: flex; align-items: center; justify-content: center;
    transition: background-color .12s ease; }
  /* 叠在缩略图上的深色小圆点：--hover 那档浅色叠上去看不出，悬停改为加深 */
  @media (hover: hover) { .att-x:hover { background: rgba(0,0,0,.82); } }
  /* 扩大触控命中区到 ~32px（视觉不变）——17px 的删除点手机上极难点中 */
  .att-x::before { content: ''; position: absolute; inset: -8px; }
  .att.pending { opacity: .55; }
  /* 挂载的文件夹：图标 + 两行（名字 / 文件数·上传进度）——与图片、单文件卡区分开 */
  .att.dir { gap: 9px; padding: 0 14px 0 11px; max-width: 100%; }   /* 副行（英文更长）过长时收进卡片、省略号 */
  .att.dir.pending { opacity: 1; }              /* 进度写在副行里，不靠整块变淡表达 */
  .att-ic { flex: none; width: 22px; height: 22px; color: var(--serif); }
  .att-ic svg { width: 100%; height: 100%; display: block; }
  .att-col { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  .att.dir .att-name { padding: 0; }
  /* 上传百分比逐帧在变：等宽数字免得副行左右抖 */
  .att-sub { font-size: 11.5px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
  .att-link { font: inherit; color: var(--text); padding: 0; background: none; border: 0; cursor: pointer; text-decoration: underline; text-underline-offset: 2px; text-decoration-color: color-mix(in srgb, currentColor 35%, transparent); }
  @media (hover: hover) { .att-link:hover { text-decoration-color: currentColor; } }
  .att-spin { position: absolute; left: 50%; top: 50%; width: 16px; height: 16px; margin: -8px 0 0 -8px; border-radius: 50%; border: 2px solid rgba(255,255,255,.35); border-top-color: #fff; animation: attspin .8s linear infinite; }
  @keyframes attspin { to { transform: rotate(360deg); } }
  .field { min-height: 30px; max-height: 40vh; overflow-y: auto; font-size: 16px; line-height: 1.4; color: var(--text); outline: none; padding: 2px 6px 12px; }
  .field:empty::before { content: attr(data-ph); color: var(--muted); }
  /* 输入建议：占位文字换成建议，右上角一枚小键帽（Tab / 手机上「填入」）；长建议折行时给键帽让位 */
  .field-wrap { position: relative; }
  .field.sugg { padding-right: 58px; }
  .sg-key { position: absolute; top: 0; right: 4px; height: 22px; padding: 0 7px; border-radius: 6px; border: 1px solid var(--divider);
    background: transparent; color: var(--muted); font: inherit; font-size: 11.5px; line-height: 20px; letter-spacing: .02em; }
  .sg-key:active { background: var(--hover); color: var(--text); }
  @media (hover: hover) { .sg-key:hover { background: var(--hover); color: var(--text); } }
  /* 窄屏防「顶飞」：芯片是 white-space:nowrap 的文字，min-content 就是整串文字宽——
     不给 min-width:0 的话这一行的最小宽度会大于卡片，flex 溢出把发送键推到卡片外
     （折叠屏分屏 / 小窗实测：Extra high + 额度环时必现）。
     12-06 起工具条永远一行（不再 flex-wrap 换成两层）：挤不下时只让模型名收窄——右缘渐隐 + 自己循环滚动播放
     （lib/chipMarquee.js，和侧栏会话标题同一种观感）；Effort、+、额度环、发送键一律 flex:none，Effort 永远显示全名。 */
  .toolbar { display: flex; flex-wrap: nowrap; align-items: center; justify-content: space-between; gap: 6px 8px; min-width: 0; }
  .left, .right { display: flex; align-items: center; gap: 4px; min-width: 0; }
  .left { flex: none; }
  .right { flex: 1 1 auto; justify-content: flex-end; }
  .left :global(.qr-wrap) { flex: none; }
  .plus-wrap { position: relative; display: flex; flex: none; }
  .tbtn { width: 38px; height: 38px; border-radius: 10px; display: flex; align-items: center; justify-content: center; color: var(--serif);
    transition: background-color .12s ease, color .12s ease; }
  .tbtn:active { background: var(--hover); }
  @media (hover: hover) { .tbtn:not(:disabled):hover { background: var(--hover); color: var(--text); } }
  .tbtn.plus svg { width: 21px; height: 21px; }
  /* 激活态功能 chip 走黑白灰（claude 页配色铁律：彩色只留星芒）——深灰底 + 正文色图标 */
  .chip { width: 38px; height: 38px; border-radius: 10px; display: flex; align-items: center; justify-content: center; color: var(--text); background: var(--hover-strong, var(--hover)); }
  .chip svg { width: 20px; height: 20px; }
  .chip:active { filter: brightness(1.08); }
  /* 芯片本就垫着 --hover-strong，再叠 --hover 看不出差别：悬停沿用按下的提亮 */
  @media (hover: hover) { .chip:hover { filter: brightness(1.08); } }
  .model-wrap { position: relative; min-width: 3.5em; flex: 0 1 auto; }
  .model-wrap.eff { flex: none; min-width: 0; }
  /* 官方两枚素文本芯片（Opus 5 / Extra）：无 chevron，hover/按下浮出底色 */
  .model { display: flex; align-items: center; padding: 7px 8px; border-radius: 8px; font-size: 14px; color: var(--text); white-space: nowrap; max-width: 100%; }
  .model { min-width: 0; }
  .mtxt { overflow: hidden; white-space: nowrap; min-width: 0; }
  /* 速度档的图形后缀（14px、灰色，和模型名区分）；退场那份由 sufOut 设成绝对定位，按钮给它当参照 */
  .model { position: relative; }
  .model-suf { flex: none; display: inline-grid; width: 14px; height: 14px; margin-left: 6px; color: var(--muted); }
  .model-suf :global(svg) { width: 14px; height: 14px; }
  /* 实际生效 ≠ 所选（effort：Stop hook 回报的档；模型：安全栅门回退后的会话模型）：点线下划提示（title 有说明）。
     模型名包在跑马灯里层 inline-block 中，下划线不会从外层传进去，所以写在里层 */
  .model.mismatch .mtxt, .model.mismatch .mtxt > span { text-decoration: underline dotted; text-underline-offset: 3px; text-decoration-color: var(--muted); }
  .model.pending .mtxt { color: var(--muted); }   /* 自定义模型清单还没到：占位名先灰着 */
  /* Ultracode 开着：档名变紫（EffortPanel 同一组 --extended-purple 实测值，暗 #b796ff / 亮 #8e6bd9），不另写「Ultracode」 */
  .model.lvl.ultra { color: rgb(183, 150, 255); }
  :global(html[data-theme="light"]) .model.lvl.ultra { color: rgb(142, 107, 217); }
  .model.ultra.mismatch .mtxt { text-decoration-color: currentColor; }
  /* 折叠屏分屏 / 手机小窗（实测可用宽 ~285px）：把官方间距压一点点，让工具条继续排一行，
     不必提前换行。宽屏一律维持官方 p7/8 与 gap8。 */
  @media (max-width: 360px) {
    .toolbar { gap: 6px; }
    .right { gap: 3px; }
    .model { padding: 7px 6px; }
  }
  .model:active { background: var(--hover); }
  @media (hover: hover) { .model:hover { background: var(--hover); } }
  .model.lvl { color: var(--muted); }
</style>
