// 英文界面文案 · 文档类预览（PDF 阅读器、Word/PPT/Excel 预览、服务端转换进度）（键 = 中文原文，见 lib/i18n.js）
export default {
  // —— PDF 阅读器 ——
  '页面': 'Pages',
  '缩略图': 'Thumbnails',
  '书签': 'Bookmarks',
  '暂无标题': 'No headings',
  '页面缩略图': 'Page thumbnails',
  '第 {n} 页': 'Page {n}',
  '页码': 'Page number',
  '上一页': 'Previous page',
  '下一页': 'Next page',
  '正在加载 {p}%': 'Loading {p}%',
  '缩放': 'Zoom',
  '自动缩放': 'Automatic zoom',
  '适应宽度': 'Fit width',
  '适应页面': 'Fit page',
  '实际大小': 'Actual size',
  '向左旋转': 'Rotate left',
  '向右旋转': 'Rotate right',
  '双页视图': 'Two-page view',
  '打印': 'Print',
  '正在准备打印…': 'Preparing to print…',
  '打印失败': 'Couldn’t print',
  '页面大小': 'Page size',
  '生成工具': 'Producer',
  'PDF 版本': 'PDF version',
  '表单': 'Forms',
  '包含表单（只读）': 'Contains forms (read-only)',
  '横向': 'Landscape',
  '无可搜索文字，可能为扫描件': 'No searchable text. The file may be a scan.',
  '文件已损坏或不是有效的 PDF': 'The file is damaged or isn’t a valid PDF',
  '文件不存在或已被移动': 'The file doesn’t exist or has been moved',
  '网络中断，PDF 下载未完成': 'The connection dropped before the PDF finished downloading',

  // —— 密码 ——
  '此文档受密码保护': 'This document is password protected',
  '输入密码以打开「{name}」': 'Enter the password to open “{name}”',
  '输入密码以打开': 'Enter the password to open it',
  '输入密码': 'Enter password',
  '密码不正确，请重试': 'Incorrect password. Try again.',

  // —— 查找 ——
  '查找': 'Find',
  '无结果': 'No results',
  '在文档中查找': 'Find in document',
  '区分大小写': 'Match case',
  '关闭查找': 'Close find',

  // —— Word ——
  '字数': 'Words',
  '快速预览：由浏览器排版，字体与分页可能与原文件不同。':
    'Quick preview: laid out by the browser, so fonts and page breaks may differ from the original file.',
  // 手机窄屏 docx：阅读视图（重排）↔ 打印版式（服务端 PDF）
  '阅读视图': 'Reading view',
  '打印版式': 'Print layout',

  // —— 演示文稿 ——
  '幻灯片': 'Slides',
  '放映': 'Present',
  '从当前页放映': 'Present from current slide',
  '演讲者备注': 'Speaker notes',
  '此页无备注': 'This slide has no notes',
  '无法在浏览器中显示此图片格式': 'This image format can’t be shown in a browser',
  '放映结束，单击退出': 'End of slideshow. Click to exit.',
  '退出放映': 'Exit slideshow',
  '系列': 'Series',
  '此演示文稿不含幻灯片': 'This presentation has no slides',

  // —— 表格 ——
  '工作表': 'Sheets',
  '当前工作表': 'Current sheet',
  '{name}（隐藏）': '{name} (hidden)',
  '冻结窗格': 'Freeze panes',
  '网格线': 'Gridlines',
  '复制所选单元格': 'Copy selected cells',
  '数据范围': 'Data range',
  '{r} 行 × {c} 列': '{r} rows × {c} columns',
  '完整大小': 'Full size',
  '{n} 个工作表': { one: '{n} sheet', other: '{n} sheets' },
  '公式栏': 'Formula bar',
  '名称框': 'Name box',
  '无效的单元格地址': 'Invalid cell reference',
  '求和': 'Sum',
  '平均值': 'Average',
  '计数': 'Count',
  '选区过大，无法复制': 'The selection is too large to copy',
  '所选单元格为空': 'The selected cells are empty',
  '已复制 {n} 个单元格': { one: 'Copied {n} cell', other: 'Copied {n} cells' },
  '正在读取表格…': 'Reading spreadsheet…',
  '表格受密码保护': 'This spreadsheet is password protected',
  '无法在浏览器中打开加密的表格，请下载后使用 Excel 或 WPS 打开。':
    'Encrypted spreadsheets can’t be opened in a browser. Download the file and open it in Excel or WPS.',
  '表格过大，仅显示前 {r} 行 × {c} 列': 'The spreadsheet is too large. Showing only the first {r} rows × {c} columns.',

  // —— 服务端转换 ——
  '预览方式': 'Preview mode',
  '快速预览': 'Quick preview',
  '查看快速预览': 'Show quick preview',
  '原版式 PDF 已转换完成': 'The original-layout PDF is ready',
  '服务端转换失败，已切换为快速预览': 'Server conversion failed. Showing quick preview.',
  '无法打开转换后的 PDF，已切换为快速预览': 'Couldn’t open the converted PDF. Showing quick preview.',
  '正在转换': 'Converting',
  '排队中': 'Queued',
  '正在转换 · 已用 {n} 秒': { one: 'Converting · {n} second', other: 'Converting · {n} seconds' },
  '排队中 · 前方 {n} 个文件': { one: 'Queued · {n} file ahead', other: 'Queued · {n} files ahead' },
  '文件读取失败': 'Couldn’t read the file',
  '无法在此预览 {ext} 文件': 'Can’t preview {ext} files here',
  '{ext} 文件需经服务端转换后才能预览。请使用其他应用打开，或将其添加到工作空间后查看。':
    '{ext} files must be converted on the server before they can be previewed. Open the file in another app, or add it to the workspace to view it.',
  '服务端未安装 LibreOffice': 'LibreOffice isn’t installed on the server',
  '{ext} 文件需经 LibreOffice 转换后才能预览。请在服务端安装 LibreOffice 后重新打开。':
    '{ext} files must be converted by LibreOffice before they can be previewed. Install LibreOffice on the server, then open the file again.',
  '转换失败': 'Conversion failed',
  'LibreOffice 无法转换此文件，文件可能已损坏或受密码保护。':
    'LibreOffice couldn’t convert this file. It may be damaged or password protected.',
  '重新转换': 'Convert again',
  '转换超时': 'Conversion timed out',
  '文件较大或服务端繁忙，请稍后重试。': 'The file is large or the server is busy. Try again later.',
  '无法连接服务端': 'Can’t reach the server',
}
