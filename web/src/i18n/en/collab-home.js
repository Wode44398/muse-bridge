// 英文界面文案 · 全 agent 协作在主页上的部分（键 = 中文原文，见 lib/i18n.js）：
// 通览（components/collab 的 Overview / Row）、新建目标、工作组详情、长按 / 右键菜单。
// 术语照《全agent协作-前端落地方案》第 6 节的表；和别的字典同键的照抄那边的英文。
// 行的第二行里「思考中」「等待 {n} 项回报」这几句是数据层给的成品，词条在 collab-core.js。
export default {
  // —— 主页通览：行的标签与读屏用的状态词 ——
  '运行中': 'Running',
  '待批准': 'Awaiting approval',
  '待回复': 'Awaiting reply',
  '待接任': 'Needs a planner',
  '已完成': 'Completed',
  '失败': 'Failed',
  '已回报': 'Reported',
  '后台运行中': 'Running in background',
  '等待回报': 'Awaiting reports',
  '空闲': 'Idle',
  // —— 行的第二行：活动的名称。平时图形后面只写对象；没有对象可写时（规划者写看板、Codex「更新计划」）写这一类活动的名称 ——
  // 用 collab 语境键：「编辑」「读取」「等待」在别的字典里是按钮上的动词（Edit / Reads / Wait），这里要的是正在进行的说法
  'collab::运行命令': 'Running command',
  'collab::编辑': 'Editing',
  'collab::读取': 'Reading',
  'collab::检索': 'Searching',
  'collab::查看媒体': 'Viewing media',
  'collab::规划': 'Planning',
  'collab::等待': 'Waiting',
  // —— 行的右侧一栏：进入当前状态至今 ——
  'collab::刚刚': 'now',
  '{n} 分钟': '{n} min',
  '{n} 小时': '{n} hr',
  // —— 卡头：状态计数的读屏文案、展开 / 收起、「＋」——
  '{n} 项待处理': '{n} awaiting you',
  '{n} 项失败': '{n} failed',
  '{n} 项已完成': '{n} completed',
  '{n} 项运行中': '{n} running',
  '{name}，收起': '{name}, collapse',
  '{name}，展开': '{name}, expand',
  '在「{name}」中新建目标': 'New goal in “{name}”',
  // —— 行与工作组的读屏文案 ——
  '{agent}，{title}，{state}。打开该会话': '{agent}, {title}, {state}. Open session',
  '{title}，待接任。打开工作组详情': '{title}, needs a planner. Open work group details',
  '收起该工作组': 'Collapse work group',
  '展开该工作组': 'Expand work group',
  '已回报 {n} 项': '{n} reported',
  // —— 一个项目组一块（2026-12）：块的读屏文案、块底、展开后的头 ——
  '{name} · {n} 个目标': '{name} · {n} goals',
  '{name}：{n} 个目标。首个：{title}，{state}。展开': '{name}: {n} goals. First: {title}, {state}. Expand',
  '{title}，{state}。查看详情': '{title}, {state}. View details',
  '收起「{name}」': 'Collapse “{name}”',
  // —— 详情卡（点一块变大）——
  '{title}，详情': '{title}, details',
  '关闭详情': 'Close details',
  '{agent} · 规划者': '{agent} · Planner',
  '{agent} 规划': 'Planned by {agent}',
  '已回报 {n}': 'Reported {n}',
  '计划。查看全文': 'Plan. View full text',
  '另有 {n} 行': { one: '{n} more line', other: '{n} more lines' },
  '最近决定': 'Latest decision',
  // —— 设置 › 协作里某个协作空间的「新建目标」——
  '新建': 'New',

  // —— 以上是主页通览（B 包）。新建目标、工作组详情、长按 / 右键菜单（C 包）的词条从这一行往下追加 ——
};
