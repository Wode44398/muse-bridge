// 给 Claude 的提示词段：主动用进程内的媒体生成工具（mcp__media__*）做配图 / 配乐 / 朗读。
// 只讲有哪几件、什么时候主动用、出图后要回看；各工具怎么传素材和参数、选尺寸选模型的做法、回看时查哪几项
// 都在工具说明里（mcp/media-tools.mjs，延迟加载，要生成时才进上下文），这里不再抄一遍（12-04 系统提示精简）。
// 设置 › Media Studio 全是默认（主动生成、四种都开、视频不封顶）时就是 MEDIA_NUDGE；改过才现拼一版
//（只提开着的工具，不主动时改成「只在用户要求时」）。
const KINDS = ['image', 'video', 'speech', 'music'];
const TOOL_LABEL = {
  image: 'mcp__media__generate_image（图像）',
  video: 'mcp__media__generate_video（视频，慢 1-3 分钟且较贵）',
  speech: 'mcp__media__generate_speech（把文字读成语音）',
  music: 'mcp__media__generate_music（音乐）',
};
const KIND_NAME = { image: '图像', video: '视频', speech: '语音', music: '音乐' };

/** kinds：开着的种类（image / video / speech / music）；videoCap：视频分辨率上限（'4k' = 不封顶）。 */
export function mediaNudgeFor({ proactive = true, kinds = KINDS, videoCap = '4k' } = {}) {
  const on = KINDS.filter((k) => kinds.includes(k));
  if (!on.length) return '';
  const img = on.includes('image'), vid = on.includes('video');
  let s = '\n\n【媒体生成】你有一组「媒体生成」MCP 工具：' + on.map((k) => TOOL_LABEL[k]).join('、') + '。';
  s += proactive
    ? '当任务需要这类素材时——比如做网页/文档需要配图、需要背景音乐、需要把文字朗读出来——你应当【主动】调用它们，不必等用户点名要求。'
    : '只在用户明确要求生成图片、视频、语音或音乐时才调用它们；做网页、文档时别为了配图、配乐主动去生成（管理员在设置里关掉了「主动生成」）。';
  if (vid) s += '视频又慢又贵，仅在用户明确需要时才用。';
  s += '产物会内嵌展示给用户，返回的【绝对文件路径】可以直接 Read 查看或复制进你正在做的项目当素材。';
  const off = KINDS.filter((k) => !on.includes(k));
  if (off.length) s += '管理员没开放给你的种类（' + off.map((k) => KIND_NAME[k]).join('、') + '）没有对应工具，用户要时告诉他去 设置 › Media Studio 打开。';
  if (vid && videoCap !== '4k') s += `视频最高只到 ${videoCap}（管理员的上限，要更高会自动降档）。`;
  if (img) s += '正式图像素材生成后务必用 Read 回看自检，不过关就调 prompt 重生成（查哪几项、怎么选尺寸和模型见 generate_image 的说明）。';
  return s;
}

export const MEDIA_NUDGE = mediaNudgeFor();
