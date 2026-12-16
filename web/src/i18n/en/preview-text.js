// 英文界面文案 · 文本类预览（DocViewer 的代码/文本/表格分支、CodeView、TableView、HtmlView 源码态、分享页的不可预览提示）
// 键 = 中文原文，见 lib/i18n.js。措辞对齐 VS Code（Find / Go to Line / Word Wrap / Reopen with Encoding）。
export default {
  // —— 工具与菜单 ——
  '完成编辑': 'Done editing',
  '查看原文': 'View raw',
  '格式化显示': 'Formatted view',
  '表格视图': 'Table view',
  '筛选行': 'Filter rows',
  '筛选行…': 'Filter rows…',
  '查找': 'Find',
  '查找…': 'Find…',
  '转到行…': 'Go to line…',
  '自动换行': 'Word wrap',
  '字号::放大': 'Zoom in',
  '字号::缩小': 'Zoom out',
  '默认大小': 'Reset size',
  '编码': 'Encoding',
  '通过编码重新打开': 'Reopen with encoding',
  '复制全文': 'Copy all',
  '查看页面': 'View page',
  '以文本方式打开': 'Open as text',
  '无法预览': 'Can’t preview',
  '下载完整文件': 'Download full file',

  // —— 查找条 / 跳行条（CodeView、TableView） ——
  '区分大小写': 'Match case',
  '全字匹配': 'Match whole word',
  '正则表达式': 'Use regular expression',
  '正则有误': 'Invalid regex',
  '无结果': 'No results',
  '请输入行号': 'Enter a line number',
  '转到行（1–{n}）': 'Go to line (1–{n})',
  '跳转': 'Go',
  '字号 {n}%': 'Font size {n}%',

  // —— 表格（TableView） ——
  '{n} 行': { one: '{n} line', other: '{n} lines' },
  '{r} 行 × {c} 列': '{r} rows × {c} columns',
  '无匹配的行': 'No matching rows',
  '无数据行': 'No data rows',
  '仅显示前 {n} 行': 'Showing the first {n} rows',

  // —— 大文件截断 ——
  '文件较大，仅显示前 {shown}（共 {total}），不可编辑': 'Large file: showing the first {shown} of {total}. Editing is off.',
  '仅显示前 {shown}，不可编辑': 'Showing the first {shown}. Editing is off.',
  '仅显示前 {n}（共 {total}）': 'Showing the first {n} of {total}',
  '仅显示前 {n}': 'Showing the first {n}',

  // —— 编码与保存 ——
  '存在未保存的修改，请保存后再更改编码': 'Save your changes before reopening with another encoding',
  '请先确认转换为 UTF-8': 'Confirm the conversion to UTF-8 first',
  '此文件使用 {enc} 编码，保存后将转换为 UTF-8。仅支持 {enc} 的程序可能显示乱码。': 'This file uses {enc} and will be converted to UTF-8 when saved. Apps that only support {enc} may show garbled text.',
  '转换为 UTF-8 并保存': 'Convert to UTF-8 and save',

  // —— Markdown 阅读态 ——
  '此项无法在「阅读」模式下勾选，请切换到「编辑」模式': 'This item can’t be checked in Read mode. Switch to Edit to change it.',
  '无法打开此链接': 'Can’t open this link',

  // —— 分享页 ——
  '此类文件不支持在线预览，已开始下载': 'Can’t preview this file type online. Download started.',
  // —— 服务端下发与运行时拼接的文案 ——
  'files::{n} 行': { one: '{n} row', other: '{n} rows' },
  'md::标题': 'Headings',
};
