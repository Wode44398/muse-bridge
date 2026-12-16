// 英文界面文案 · studio-bench（Media Studio 图像工作台：工具栏、版本卡、工具面板、右上胶囊）（键 = 中文原文，见 lib/i18n.js）
export default {
  // 工具与版本说明
  '选取': 'Select',
  '抠图': 'Cut out',
  '矢量': 'Vector',
  '画幅': 'Reframe',
  '改写': 'Edit',
  '局部改写': 'Masked edit',
  '{tool}（当前模型不支持）': '{tool} (not supported by this model)',
  '不支持{tool}': 'Doesn’t support {tool}',
  '支持的模型': 'Supported models',
  // 版本卡
  '第 {n} 版 · 生成中': 'Version {n} · Generating',
  '第 {n} 版 · 失败': 'Version {n} · Failed',
  '按住对照上一版': 'Hold to compare with the previous version',
  '原因': 'Reason',
  '服务商任务 ID': 'Provider task ID',
  // 右上胶囊
  '缩小': 'Zoom out',
  '在适应和 100% 之间切换': 'Toggle between fit and 100%',
  '在查看器中打开': 'Open in viewer',
  'SVG 分层': 'Layered SVG',
  // 选取
  '选取方式': 'Method',
  '涂抹': 'Brush',
  '套索': 'Lasso',
  '笔刷': 'Brush size',
  '撤销上一步': 'Undo last step',
  '蒙版': 'Mask',
  '{n} 笔': { one: '{n} stroke', other: '{n} strokes' },
  '蒙版：{n} 笔': { one: 'Mask: {n} stroke', other: 'Mask: {n} strokes' },
  '清除蒙版': 'Clear mask',
  '描述如何修改选区': 'Describe how to change the selection',
  '继续修改整张图像': 'Keep editing the whole image',
  // 抠图 / 矢量
  '把主体完整抠出来，背景透明，边缘干净': 'Cut out the whole subject with a transparent background and clean edges',
  '转成分层 SVG，保留构图、配色和文字': 'Convert to a layered SVG, keeping the composition, colors, and text',
  '预览背景': 'Preview background',
  '棋盘格': 'Checkerboard',
  '浅色': 'Light',
  '深色': 'Dark',
  '抠出主体': 'Cut out subject',
  '转为 SVG': 'Convert to SVG',
  '附带': 'Includes',
  'PNG 预览': 'PNG preview',
  '基于 PNG 预览': 'Uses the PNG preview',
  '不支持': 'Not supported',
  '下载 SVG': 'Download SVG',
  // 画幅
  '把画面扩展到新的画幅，主体和风格保持不变，补出的部分自然衔接': 'Extend the image to the new aspect ratio, keeping the subject and style, with the new areas blending in naturally',
  '新画幅': 'New ratio',
  '整张重新生成，主体位置可能改变': 'Regenerated in full; the subject may move',
  '扩展为 {r}': 'Reframe to {r}',
  '选择画幅': 'Pick a ratio',
  // 放大
  '放大到': 'Upscale to',
  '放大后': 'Upscaled size',
  '放大到 {tier}': 'Upscale to {tier}',
  '已是最大尺寸': 'Already at the largest size',
  '此编辑链中有一轮正在生成': 'A turn in this chain is still running',
  // —— 服务端下发与运行时拼接的文案 ——
  'studio::放大': 'Upscale',
};
