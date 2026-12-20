// Google 系模型卡（vertex / gemini 两个方言共用）：参数矩阵从 src/config/capabilities.mjs 转写，
// 服务端规范化照抄旧 /api/vertex/{image,image-chat,video,tts,music} 路由的夹紧逻辑——旧参数行为逐项一致：
//   图像：比例按模型放行（超宽比例只 2.1 与 3.1 Flash）、尺寸按模型夹紧（lite 只 1K，512 只 3.1 Flash，不认的落到最大档）、
//         思考档按型号（2.1 三档、3.1 Flash / Lite 两档）、联网 / 图片搜索按模型门控、人物生成只 Vertex（2.5 不给；
//         dev API 通道不认，大尺寸下丢掉）、temperature / topP 夹紧；
//         2026-11-15 新增：种子（2.1 不给）、输出格式 + JPEG 质量、名人（后两项只 Vertex 通道）；参考图张数按型号（14 / 2.5 是 3）。
//   视频：比例只 auto / 16:9 / 9:16、分辨率按模型夹紧（不认的落到 720p 或最高档）、时长取最近的合法档、
//         Veo 专属三件（负面提示词 / 提示词增强 / 画质）Omni 一律不传、任务类型按给的素材定；
//         2026-11-15 新增：种子（两家）、Veo 的人物生成 / 首帧适配 / 条数；Omni 首尾帧（两款）与参考图（1.2），首尾帧时长 ≤10 秒。
//   配音：音色白名单（30 个）、风格前缀 ≤120 字、多人对白最多 2 人；2026-11-15 新增：说话人模式（单人 / 双人对白，
//         没给 mode 时行为同以前）、语言；3.8 两款的风格走 speechMetadata（适配器里）。
//   音乐：负面提示词只 lyria-002 吃；2026-11-15 新增：lyria-002 的种子 / 条数、lyria-3.5 的输出格式与参考图。
//         2026-12-15 Lyria 4：不收图，收一段音频——「改这首」（song，作品带签名就原样接着改，能改带人声的；不带签名的当纯器乐直接改）
//         或「参考音频」（audio，取风格），两者合计一段；有「改这首」时出编辑方式（局部重写 / 续写 / 前置 / 翻唱 / 改歌词 / 分轨）。
// 前端拿到的 ParamSpec 默认值同旧面板（图像比例 auto、尺寸不传、温度 1、top_p 0.95；视频 720p / 8 秒 / 无音频）；
// 新参数的默认值一律「不传」（或与上游默认一致），不改变现有默认行为与计费。

import {
  CAPABILITIES, imgCardSizes, imgCardSizeClamp, imgCardAspectFor, imgCardAspectOk, imgThinkLevelsFor, imgRefMax, imgPersonGenOk, imgSeedOk, imgSamplingOk, imgTasksFor,
  IMG_OUTPUT_MIMES, IMG_PROMINENT, IMG_SEARCH_SUPPORT, IMG_IMGSEARCH_SUPPORT, IMG_PERSON_GEN,
  VEO_ASPECTS, VEO_RESOLUTIONS, veoResSupport, veoDurClamp, veoDurSupport, veoOnlyParams, VEO_QUALITIES, VEO_PERSON_GEN, VEO_RESIZE_MODES, veoInterpMaxDur,
  TTS_VOICES, TTS_VOICE_DEFAULT, TTS_MAX_SPEAKERS, ttsMetaStyle, TTS_LANGUAGES,
  musicNegSupport, musicMaxCount, musicWavOk, musicImageMax, musicAudioMax, musicEditable,
} from '@bridge/core/config/capabilities.mjs';
import { P } from './spec.mjs';

const C = CAPABILITIES;
const nameOf = (list, id) => (list.find((m) => m.id === id) || {}).name || id;
const DEV_BIG = new Set(C.image.devBig || []);
const AUDIO_FIXED = new Set(C.veo.audioFixed || []);
const clampNum = (v, lo, hi) => (typeof v === 'number' && isFinite(v)) ? Math.min(hi, Math.max(lo, v)) : undefined;
// 整数参数（种子 / 条数 / 质量）：数字或数字串都收，取整后夹紧；空 / 坏值 = 不传
const clampInt = (v, lo, hi) => {
  if (v === undefined || v === null || v === '' || typeof v === 'boolean') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : undefined;
};
// 种子上限：Gemini 的 generationConfig.seed / Interactions 的 generation_config.seed 是 int32；Veo 的 parameters.seed 文档写 uint32
const INT32 = 2147483647, UINT32 = 4294967295;

// Omni 1.2 不在 capabilities 的 veo.models 里（那张清单是 Claude 媒体工具 / 旧接口的白名单），名字在这里补
const VIDEO_NAMES = { 'gemini-omni-1.2-flash': 'Omni 1.2' };

// 各方言能跑的 Google 模型（gemini 方言 = Gemini Developer API Key：2.1 的真 2K/4K、Omni、lyria-3 系列）
// 2026-12-10：Vertex 目录出现 Omni 1.2（GA）与 Lyria 3 Pro / Clip，global 区 countTokens 200、Interactions 受理 Omni 1.2——
// 这三款 Vertex 也能跑（都走主区 global，不是媒体区）；Omni 1.1 在 Vertex 只有配额 0 的 preview、Lyria 3.5 Vertex 仍 404，留在 gemini 方言。
export const GOOGLE_MODELS = Object.freeze({
  vertex: {
    image: ['gemini-nano-banana-3', 'gemini-3-pro-image', 'gemini-nano-banana-2.1', 'gemini-3.1-flash-image', 'gemini-3.1-flash-lite-image', 'gemini-2.5-flash-image'],
    video: ['veo-3.1-fast-generate-001', 'veo-3.1-generate-001', 'veo-3.1-lite-generate-001', 'gemini-omni-1.2-flash'],
    speech: C.tts.models.map((m) => m.id),
    music: ['lyria-002', 'lyria-3-pro-preview', 'lyria-3-clip-preview'],
  },
  gemini: {
    image: ['gemini-nano-banana-2.1'],
    video: ['gemini-omni-1.1-flash', 'gemini-omni-1.2-flash'],
    speech: [],
    music: ['lyria-4', 'lyria-3.5', 'lyria-3-clip-preview', 'lyria-3-pro-preview'],
  },
});
// 裸模型 id 默认归哪个方言（Claude 工具 / 旧接口传裸 id 时据此找服务）
export function googleDialectOf(id) {
  if (/^gemini-omni/.test(id) || /^lyria-[3-9]/.test(id)) return 'gemini';
  return 'vertex';
}

const VIDEO_LABEL = (id) => (/^veo/.test(id) ? 'Veo ' : 'Gemini ') + (VIDEO_NAMES[id] || nameOf(C.veo.models, id));
const TTS_NAMES = {
  'gemini-2.5-flash-tts': 'Gemini 2.5 Flash TTS', 'gemini-3.1-flash-tts-preview': 'Gemini 3.1 Flash TTS', 'gemini-2.5-pro-tts': 'Gemini 2.5 Pro TTS',
  'gemini-3.8-flash-tts': 'Gemini 3.8 Flash TTS', 'gemini-3.8-flash-lite-tts': 'Gemini 3.8 Flash-Lite TTS',
  'gemini-2.5-flash-preview-tts': 'Gemini 2.5 Flash TTS', 'gemini-2.5-pro-preview-tts': 'Gemini 2.5 Pro TTS',
};
const TTS_LABEL = (id) => TTS_NAMES[id] || nameOf(C.tts.models, id);
const opt = (list) => list.map((x) => ({ value: x.id, label: x.name }));

// —— 图像 ——
// Nano Banana 3 的任务（卡上的 task）：'' = 出图 / 改图；upscale = 只放大（只收图）；svg = SVG 分层
const TASK_LABEL = { '': '出图', upscale: '放大', svg: 'SVG 分层' };
function imageCard(model, dialect) {
  const sizes = imgCardSizes(model).filter((s) => s !== 'custom');
  const aspects = C.image.aspects.filter((a) => imgCardAspectOk(model, a.id));
  const thinkLevels = imgThinkLevelsFor(model);
  const tasks = imgTasksFor(model);   // 只有 NB3 有：透明背景 / 放大 / SVG 分层 / 蒙版
  const sampling = imgSamplingOk(model);
  // dev API 不认 personGeneration / prominentPeople / 输出格式：gemini 方言整个不给；vertex 方言上 2.1 的 2K / 4K 走 dev API，那时也不给
  const vertex = dialect !== 'gemini';
  const personOk = vertex && imgPersonGenOk(model);
  const devBigWhen = DEV_BIG.has(model) ? { imageSize: ['', '1K'] } : null;
  // 有任务档的卡：放大只收图（不带比例、搜索、透明背景），SVG 分层不能带工具；这些项按任务显示
  const genOnly = tasks ? { when: { task: '' } } : {};
  const notUpscale = tasks ? { when: { task: ['', 'svg'] } } : {};
  const upTo = tasks?.upscale || [];
  const params = [];
  if (tasks) {
    const taskOpts = [{ value: '', label: TASK_LABEL[''] }];
    if (tasks.upscale) taskOpts.push({ value: 'upscale', label: TASK_LABEL.upscale, only: { $edit: true } });
    if (tasks.svg) taskOpts.push({ value: 'svg', label: TASK_LABEL.svg });
    params.push(P.enum('task', '任务', taskOpts, { default: '', desc: '放大：只放大「改这张图」，不改内容；SVG 分层：出可编辑的 SVG（字是文字、分图层）和一张 PNG 预览' }));
  }
  params.push(
    P.enum('aspectRatio', '比例', aspects.map((a) => ({ value: a.id, label: a.name })), { default: 'auto', ...notUpscale }),
    P.enum('imageSize', '尺寸', [{ value: '', label: '默认' }, ...sizes.map((s) => ({
      value: s, label: s,
      ...(DEV_BIG.has(model) && vertex && s !== '1K' ? { note: '使用 Gemini API 预付费额度，输出 JPEG' } : {}),
      // 放大的目标只有 2K / 4K / 8K；SVG 分层不出 4K / 8K（内嵌位图，文件太大）
      ...(tasks ? (upTo.includes(s) ? (s === '4K' || s === '8K' ? { only: { task: ['', 'upscale'] } } : {}) : { only: { task: ['', 'svg'] } }) : {}),
    }))], { default: '' }),
  );
  if (tasks?.background) {
    params.push(P.enum('background', '背景', [
      { value: '', label: '自动' },
      { value: 'transparent', label: '透明', only: { outputMimeType: ['', 'image/png'] } },
      { value: 'opaque', label: '不透明' },
    ], { default: '', desc: '透明 = 出带透明通道的 PNG（贴纸、图标、抠图）', ...genOnly }));
  }
  if (thinkLevels.length) params.push(P.enum('thinkingLevel', '思考', [{ value: '', label: '默认' }, ...thinkLevels.map((x) => ({ value: x, label: C.image.thinkLevelNames[x] || x }))], { group: 'advanced', default: '', ...notUpscale }));
  if (IMG_SEARCH_SUPPORT.has(model)) params.push(P.bool('useSearch', '联网搜索', { default: false, desc: '真实世界的人物、地标、品牌、新事物更准', ...genOnly }));
  if (IMG_IMGSEARCH_SUPPORT.has(model)) params.push(P.bool('useImageSearch', '图片搜索', { default: false, desc: '包含联网搜索', ...genOnly }));
  if (personOk) {
    params.push(P.enum('personGeneration', '人物生成', opt(C.image.personGen), { group: 'advanced', default: '', ...(devBigWhen ? { when: devBigWhen } : {}) }));
    params.push(P.enum('prominentPeople', '名人', opt(C.image.prominentPeople), { group: 'advanced', default: '', ...(devBigWhen ? { when: devBigWhen } : {}) }));
  }
  params.push(P.enum('outputFormat', '输出', [{ value: 'both', label: '图文' }, { value: 'image', label: '仅图' }], { group: 'advanced', default: 'both' }));
  if (vertex) {
    params.push(
      P.enum('outputMimeType', '格式', opt(C.image.outputMimes).map((o) => (tasks && o.value === 'image/jpeg' ? { ...o, only: { background: ['', 'opaque'] } } : o)), { group: 'advanced', default: '', ...(devBigWhen ? { when: devBigWhen } : notUpscale) }),
      P.num('compressionQuality', 'JPEG 质量', 0, 100, { step: 1, integer: true, when: { outputMimeType: 'image/jpeg', ...(devBigWhen || {}) } }),
    );
  }
  if (sampling) {
    params.push(
      P.num('temperature', '温度', 0, 2, { step: 0.05, default: 1 }),
      P.num('topP', 'Top P', 0, 1, { step: 0.01, default: 0.95 }),
    );
  }
  if (imgSeedOk(model)) params.push(P.seed({ max: INT32, desc: '不填 = 随机' }));
  return {
    id: `google:${model}`, kind: 'image', async: false,
    label: nameOf(C.image.models, model),
    desc: tasks ? '能出透明背景、放大到 8K、出可编辑的 SVG 分层' : DEV_BIG.has(model) ? '画质与文字渲染更好，独有超宽比例 4:1 / 1:4 / 8:1 / 1:8' : undefined,
    // 蒙版（mask）不放进 images.roles：前端素材菜单按 roles 列，画蒙版的界面还没有；agent / 接口传 mask 角色照收（jobs.checkInputs 看 inputs.mask）
    inputs: { text: true, images: { max: imgRefMax(model), roles: ['edit', 'ref'] }, multiTurn: true, ...(tasks?.mask ? { mask: true } : {}) },
    params,
    normalize(raw = {}, ctx = {}) {
      const isNano = !/^imagen/.test(model);
      // 任务：放大要有「改这张图」（没有就按出图走）
      const task = tasks && ((raw.task === 'upscale' && tasks.upscale && ctx.$edit) || (raw.task === 'svg' && tasks.svg)) ? raw.task : undefined;
      let imageSize = imgCardSizeClamp(model, raw.imageSize);
      if (task === 'upscale') imageSize = upTo.includes(imageSize) ? imageSize : upTo[0];
      if (task === 'svg' && (imageSize === '4K' || imageSize === '8K')) imageSize = '2K';
      const gen = !task;
      const useImageSearch = gen && IMG_IMGSEARCH_SUPPORT.has(model) && raw.useImageSearch === true;
      // 2.1 的 2K / 4K 走 dev API：Vertex 专属的几项丢掉（适配器那头也会再丢一遍）
      const vertexOnly = vertex && !(DEV_BIG.has(model) && (imageSize === '2K' || imageSize === '4K'));
      const background = gen && tasks?.background && (raw.background === 'transparent' || raw.background === 'opaque') ? raw.background : undefined;
      let outputMimeType = vertexOnly && task !== 'upscale' && IMG_OUTPUT_MIMES.has(raw.outputMimeType) ? raw.outputMimeType : undefined;
      if (background === 'transparent' && outputMimeType === 'image/jpeg') outputMimeType = undefined;   // 透明只配 PNG（配 JPEG 上游 400）
      const out = {
        task,
        aspectRatio: task === 'upscale' ? undefined : imgCardAspectFor(model, raw.aspectRatio),
        imageSize,
        background,
        thinkingLevel: task !== 'upscale' && thinkLevels.includes(raw.thinkingLevel) ? raw.thinkingLevel : undefined,
        useImageSearch,
        useSearch: useImageSearch || (gen && IMG_SEARCH_SUPPORT.has(model) && raw.useSearch === true),
        personGeneration: personOk && isNano && IMG_PERSON_GEN.has(raw.personGeneration) ? raw.personGeneration : undefined,
        temperature: isNano && sampling ? clampNum(raw.temperature, 0, 2) : undefined,
        topP: isNano && sampling ? clampNum(raw.topP, 0, 1) : undefined,
        outputFormat: raw.outputFormat === 'image' ? 'image' : 'both',
        prominentPeople: personOk && vertexOnly && IMG_PROMINENT.has(raw.prominentPeople) ? raw.prominentPeople : undefined,
        outputMimeType,
        compressionQuality: outputMimeType === 'image/jpeg' ? clampInt(raw.compressionQuality, 0, 100) : undefined,
        seed: imgSeedOk(model) ? clampInt(raw.seed, 0, INT32) : undefined,
      };
      return strip(out);
    },
  };
}

// —— 视频 ——
function videoCard(model) {
  const veoOnly = veoOnlyParams(model);
  const caps = C.veo.imgCaps[model] || { last: false, ref: 0 };
  const res = veoResSupport(model);
  const interpMax = veoInterpMaxDur(model);
  // 参考图生成视频只支持 8 秒（Veo 3.1 模型页）：有参考图时其余档不成立。Omni 首尾帧插值只能 ≤10 秒：给了尾帧时更长的档不成立
  const durOnly = (d) => {
    if (veoOnly && caps.ref && d !== 8) return { only: { $ref: false } };
    if (interpMax && d > interpMax) return { only: { $last: false } };
    return {};
  };
  const creating = /^gemini-omni/.test(model) ? { when: { $edit: false } } : {};
  const params = [
    P.enum('aspectRatio', '比例', C.veo.aspects.map((a) => ({ value: a.id, label: a.name })), { default: 'auto', ...creating }),
    P.enum('resolution', '分辨率', res.map((r) => ({ value: r, label: r === '4k' ? '4K' : r })), { default: res.includes('720p') ? '720p' : res[res.length - 1] }),
    P.enum('durationSeconds', '时长', veoDurSupport(model).map((d) => ({ value: d, label: d + ' 秒', ...durOnly(d) })), { default: veoDurClamp(model, C.veo.defaults.duration), ...creating }),
  ];
  if (!AUDIO_FIXED.has(model)) params.push(P.bool('generateAudio', '生成音频', { group: 'basic', default: false }));
  if (veoOnly) {
    params.push(
      P.num('count', '条数', 1, 4, { step: 1, integer: true, default: 1, group: 'basic', format: 'count' }),
      P.bool('enhancePrompt', '提示词增强', { default: true }),
      P.enum('compressionQuality', '压缩方式', C.veo.qualities.map((q) => ({ value: q.id, label: q.name })), { group: 'advanced', default: '' }),
      P.enum('personGeneration', '人物生成', opt(C.veo.personGen), { group: 'advanced', default: '' }),
      P.enum('resizeMode', '首帧适配', opt(C.veo.resizeModes), { group: 'advanced', default: '', when: { $first: true } }),
    );
  }
  params.push(P.seed({ max: veoOnly ? UINT32 : INT32, desc: '不填 = 随机' }));
  const roles = ['first', ...(caps.last ? ['last'] : []), ...(caps.ref ? ['ref'] : [])];
  return {
    id: `google:${model}`, kind: 'video', async: true, label: VIDEO_LABEL(model),
    desc: AUDIO_FIXED.has(model) ? `原生音轨与对白，360p 低价预览档，时长 3–${veoDurSupport(model).slice(-1)[0]} 秒` : undefined,
    inputs: { text: true, images: { max: Math.max(1, caps.ref || 0), roles }, negative: veoOnly,
      ...(/^gemini-omni/.test(model) ? { video: { max: 1, edit: true } } : {}) },
    params,
    // 任务类型不是我们让用户选的，按给的素材定（适配器里）；这里只夹参数
    normalize(raw = {}, ctx = {}) {
      let resolution = VEO_RESOLUTIONS.has(raw.resolution) ? raw.resolution : '720p';
      let dur = veoOnly && caps.ref && ctx.$ref ? 8 : veoDurClamp(model, raw.durationSeconds);
      if (interpMax && ctx.$last && dur > interpMax) dur = interpMax;
      const allowed = veoResSupport(model);
      if (!allowed.includes(resolution)) resolution = allowed.includes('720p') ? '720p' : allowed[allowed.length - 1];
      return strip({
        aspectRatio: VEO_ASPECTS.has(raw.aspectRatio) ? raw.aspectRatio : 'auto',
        resolution,
        durationSeconds: dur,
        generateAudio: raw.generateAudio === true,
        enhancePrompt: veoOnly && raw.enhancePrompt === false ? false : undefined,
        compressionQuality: (veoOnly && VEO_QUALITIES.has(raw.compressionQuality) && raw.compressionQuality) || undefined,
        count: veoOnly ? clampInt(raw.count, 1, 4) : undefined,
        personGeneration: veoOnly && VEO_PERSON_GEN.has(raw.personGeneration) ? raw.personGeneration : undefined,
        resizeMode: veoOnly && ctx.$first && VEO_RESIZE_MODES.has(raw.resizeMode) ? raw.resizeMode : undefined,
        seed: clampInt(raw.seed, 0, veoOnly ? UINT32 : INT32),
      });
    },
    // 负面提示词：Veo 专属，≤500 字（Omni 传过去会 400）
    negative: (s) => (veoOnly && typeof s === 'string' ? s.trim().slice(0, 500) : ''),
  };
}

// —— 配音 ——
const VOICES = C.tts.voices.map((v) => ({ value: v.id, label: v.name }));
export const GOOGLE_VOICES = VOICES;
function speechCard(model) {
  const meta = ttsMetaStyle(model);
  return {
    id: `google:${model}`, kind: 'speech', async: false, label: TTS_LABEL(model),
    inputs: { text: true },
    params: [
      P.enum('mode', '说话人', [{ value: 'single', label: '单人' }, { value: 'multi', label: '双人对白' }], { default: 'single' }),
      P.voice('voice', '音色', { default: TTS_VOICE_DEFAULT, options: VOICES, when: { mode: 'single' } }),
      P.text('speakerA', '说话人 A', { group: 'basic', max: 24, when: { mode: 'multi' }, desc: '正文里写「名字：台词」，名字和这里对上' }),
      P.voice('voiceA', 'A 的音色', { options: VOICES, when: { mode: 'multi' } }),
      P.text('speakerB', '说话人 B', { group: 'basic', max: 24, when: { mode: 'multi' } }),
      P.voice('voiceB', 'B 的音色', { options: VOICES, when: { mode: 'multi' } }),
      P.text('style', '风格', { group: 'basic', max: 120, default: '', options: C.tts.styles.map((s) => ({ value: s.id, label: s.name })), desc: meta ? '自然语言的语气说明，单独传给模型、不念出来' : '自然语言的语气说明，拼在正文前面' }),
      P.enum('languageCode', '语言', opt(C.tts.languages), { group: 'advanced', default: '' }),
    ],
    normalize(raw = {}) {
      // 说话人模式：没给 mode = 旧写法，行为同以前（speakers:[{speaker,voice}] 或 speakerA/voiceA/speakerB/voiceB 凑够 2 人就是多人）；
      // mode:'single' 忽略说话人字段；mode:'multi' 才组 speakers（凑不够 2 人退回单人）
      const mode = raw.mode === 'single' || raw.mode === 'multi' ? raw.mode : undefined;
      let speakers;
      if (mode !== 'single') {
        const list = Array.isArray(raw.speakers) ? raw.speakers : [{ speaker: raw.speakerA, voice: raw.voiceA }, { speaker: raw.speakerB, voice: raw.voiceB }];
        speakers = list
          .map((sp) => ({ speaker: String(sp?.speaker ?? '').trim().slice(0, 24), voice: TTS_VOICES.has(sp?.voice) ? sp.voice : '' }))
          .filter((sp) => sp.speaker && sp.voice)
          .slice(0, TTS_MAX_SPEAKERS);
      }
      return strip({
        voice: TTS_VOICES.has(raw.voice) ? raw.voice : TTS_VOICE_DEFAULT,
        style: String(raw.style ?? '').trim().slice(0, 120),
        speakers: speakers && speakers.length >= 2 ? speakers : undefined,
        ...(mode ? { mode } : {}),
        languageCode: TTS_LANGUAGES.has(raw.languageCode) ? raw.languageCode : undefined,
      });
    },
  };
}

// —— 音乐 ——
// Lyria 4 的编辑方式（有「改这首」时才出）：适配器按它把一句编辑指令拼在描述前面（music.mjs lyria4Prompt）
export const MUSIC_EDITS = Object.freeze([
  { value: '', label: '按描述改' },
  { value: 'inpaint', label: '局部重写' },
  { value: 'extend', label: '续写结尾' },
  { value: 'prepend', label: '加前奏' },
  { value: 'cover', label: '翻唱换风格' },
  { value: 'lyrics', label: '改歌词' },
  { value: 'stem', label: '分轨' },
]);
export const MUSIC_STEM_OPS = Object.freeze([
  { value: 'remove', label: '去掉' }, { value: 'isolate', label: '只留' }, { value: 'add', label: '加上' }, { value: 'swap', label: '替换' },
]);
export const MUSIC_STEMS = Object.freeze([
  { value: 'vocals', label: '人声' }, { value: 'drums', label: '鼓' }, { value: 'bass', label: '贝斯' }, { value: 'guitar', label: '吉他' },
  { value: 'piano', label: '钢琴' }, { value: 'synth', label: '合成器' }, { value: 'strings', label: '弦乐' }, { value: 'brass', label: '铜管' },
]);
// 一首最长约 5 分钟（307 秒）：局部重写 / 改歌词的起止秒数夹在这里
const SONG_MAX_S = 307;
const RANGED = ['inpaint', 'lyrics'];

function musicCard(model) {
  const neg = musicNegSupport(model);
  const maxCount = musicMaxCount(model);
  const wav = musicWavOk(model);
  const imgMax = musicImageMax(model);
  const audioMax = musicAudioMax(model);
  const editable = musicEditable(model);
  const m = C.music.models.find((x) => x.id === model) || {};
  const params = [];
  if (maxCount > 1) {
    params.push(
      P.num('count', '条数', 1, maxCount, { step: 1, integer: true, default: 1, group: 'basic', format: 'count' }),
      P.seed({ max: INT32, desc: '给了种子只出一条（和条数互斥，种子优先）' }),
    );
  }
  if (editable) {
    // $edit = 素材里有「改这首」（jobs.inputFlagsOf / 前端 editingNow）
    params.push(
      P.enum('edit', '编辑方式', MUSIC_EDITS, { default: '', when: { $edit: true }, desc: '描述里写要怎么改；选了方式会替你补上对应的指令。每改一轮都按一次生成计费' }),
      P.num('from', '从', 0, SONG_MAX_S, { step: 1, integer: true, group: 'basic', unit: 's', when: { $edit: true, edit: RANGED }, desc: '从第几秒（不填 = 按描述里写的段落）' }),
      P.num('to', '到', 0, SONG_MAX_S, { step: 1, integer: true, group: 'basic', unit: 's', when: { $edit: true, edit: RANGED }, desc: '到第几秒' }),
      P.enum('stemOp', '怎么动', MUSIC_STEM_OPS, { default: 'remove', when: { $edit: true, edit: 'stem' }, desc: '每次只修改一条音轨；选择「替换」时，请在描述中写明替换内容' }),
      P.enum('stem', '哪一轨', MUSIC_STEMS, { default: 'vocals', when: { $edit: true, edit: 'stem' } }),
    );
  }
  if (wav) params.push(P.enum('outputFormat', '格式', [{ value: '', label: 'MP3' }, { value: 'wav', label: 'WAV' }], { group: 'advanced', default: '' }));
  return {
    id: `google:${model}`, kind: 'music', async: true, label: m.name || model, desc: m.desc,
    inputs: {
      text: true, negative: neg,
      ...(imgMax ? { images: { max: imgMax, roles: ['ref'] } } : {}),
      // song = 改这首、audio = 参考音频；clipMax = 两者合计几段（上游一次只收一段）
      ...(editable ? { song: { max: 1 } } : {}),
      ...(audioMax ? { audio: { max: audioMax }, clipMax: audioMax } : {}),
      ...(C.music.promptLang?.[model] ? { promptLang: C.music.promptLang[model] } : {}),
    },
    params,
    normalize(raw = {}, ctx = {}) {
      const seed = maxCount > 1 ? clampInt(raw.seed, 0, INT32) : undefined;
      const editing = editable && !!(ctx && ctx.$edit);
      const edit = editing && raw.edit && MUSIC_EDITS.some((o) => o.value === raw.edit) ? raw.edit : undefined;
      let from = RANGED.includes(edit) ? clampInt(raw.from, 0, SONG_MAX_S) : undefined;
      let to = RANGED.includes(edit) ? clampInt(raw.to, 0, SONG_MAX_S) : undefined;
      if (from !== undefined && to !== undefined && to < from) [from, to] = [to, from];
      if (from !== undefined && to === from) to = undefined;
      return strip({
        seed,
        // 种子和条数上游互斥：给了种子就不发条数
        count: maxCount > 1 && seed === undefined ? clampInt(raw.count, 1, maxCount) : undefined,
        edit, from, to,
        stemOp: edit === 'stem' ? (MUSIC_STEM_OPS.some((o) => o.value === raw.stemOp) ? raw.stemOp : 'remove') : undefined,
        stem: edit === 'stem' ? (MUSIC_STEMS.some((o) => o.value === raw.stem) ? raw.stem : 'vocals') : undefined,
        outputFormat: wav && raw.outputFormat === 'wav' ? 'wav' : undefined,
      });
    },
    negative: (s) => (neg && s ? String(s).trim() : ''),
  };
}

// gemini 方言（dev API Key）也认 Vertex 清单里的 Nano Banana 与 TTS（同一个模型、同一套参数矩阵；dev API 不认人物生成等 Vertex 专属项，
// imageCard 按方言已经去掉了）。2026-11-06 自动识别：Gemini API 的 models.list 列着它们，卡按这里出（参数来源算「内置卡」）。
// TTS 在 dev API 上的 id 和 Vertex 不全一样（2.5 两款带 -preview，见 capabilities tts.devIds）：按 dev API 的真实 id 认，矩阵用对应的 Vertex id。
const GEMINI_ALSO = { image: GOOGLE_MODELS.vertex.image, speech: GOOGLE_MODELS.vertex.speech.map((id) => C.tts.devIds[id] || id) };
const devSpeechMatrix = (id) => Object.keys(C.tts.devIds).find((k) => C.tts.devIds[k] === id) || id;

/** 按种类、以 matrix 这个已知模型的参数矩阵出一张卡（matrix 必须是 capabilities 里认得的 Google 模型）。 */
export function googleBuild(dialect, kind, matrix) {
  if (kind === 'image') return imageCard(matrix, dialect);
  if (kind === 'video') return videoCard(matrix);
  if (kind === 'speech') return speechCard(matrix);
  if (kind === 'music') return musicCard(matrix);
  return null;
}
/** 同族继承的候选：两个 Google 方言里这种的全部内置模型 [{ id, dialect }]。 */
export function googleCandidates(kind) {
  const out = [];
  for (const d of ['gemini', 'vertex']) for (const id of GOOGLE_MODELS[d][kind] || []) if (!out.some((x) => x.id === id)) out.push({ id, dialect: d });
  return out;
}

const cache = new Map();
/** Google 模型卡：dialect = vertex | gemini；不是这个方言能跑的 Google 模型回 null。 */
export function googleCard(dialect, model) {
  const k = dialect + ':' + model;
  if (cache.has(k)) return cache.get(k);
  const lists = GOOGLE_MODELS[dialect];
  let card = null;
  if (lists) {
    if (lists.image.includes(model)) card = imageCard(model, dialect);
    else if (lists.video.includes(model)) card = videoCard(model);
    else if (lists.speech.includes(model)) card = speechCard(model);
    else if (lists.music.includes(model)) card = musicCard(model);
    else if (dialect === 'gemini' && GEMINI_ALSO.image.includes(model)) card = imageCard(model, dialect);
    else if (dialect === 'gemini' && GEMINI_ALSO.speech.includes(model)) card = { ...speechCard(devSpeechMatrix(model)), id: `google:${model}`, label: TTS_LABEL(model) };
  }
  cache.set(k, card);
  return card;
}

// 去掉 undefined 值（驱动用「没给」判断要不要传这个键）
function strip(o) { for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k]; return o; }
