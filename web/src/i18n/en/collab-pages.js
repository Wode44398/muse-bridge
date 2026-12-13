// 英文界面文案 · collab-pages（全 agent 协作在四个分页里的共用组件 components/collab/inpage：侧栏的工作组块、文件夹行的标识、
// 对话里的往来卡、输入框的协作芯片与它的卡）（键 = 中文原文，见 lib/i18n.js）
// 术语照《全agent协作-前端第二批落地方案》第 5.1 节的表；同键在别的字典里出现时英文必须一致。
// Claude、Antigravity、Codex、dimensio 四个分页用的是同一份组件，这些词条四页共用；dimensio 也从这里取（组件在主前端里）。
// 这里只放新增的。共用组件还用到这些已有的词条（在别的字典里，不重复登记）：
//   {n} 项、打开、详情、展开、收起、规划者、背景、已完成、失败、已停止、已回报、已回报 {n} 项、待处理、运行中、
//   {n} 项待处理、{n} 项运行中、Claude Desktop 会话、终端会话、另一个 Claude 会话、「、」「，」（列举时的分隔）。
export default {
  // —— 往来卡（RelayCard）：三种卡的卡头 ——
  '派出': 'Dispatched',
  '转来': 'Incoming',
  '回报': 'Report',
  // 派出卡卡头右侧「已回报 / 派出」的读屏文案
  '已回报 {done} 项，共 {total} 项': '{done} of {total} reported',
  // 转来卡：卡头右端的按钮、「详情」里的各行
  '打开来源': 'Open source',
  '工作组': 'Work group',
  '附带的文件': 'Attached files',
  '这一轮结束时，结果自动交回规划者': 'When this turn ends, the result goes back to the planner automatically',
  '这一轮结束时，结果自动交回来源会话': 'When this turn ends, the result goes back to the source session automatically',
  // 回报卡：用户直接在那条会话里聊的那一轮
  '用户发起': 'Started by user',

  // —— 协作芯片（CollabChip）与它的卡（CollabPop）——
  // 芯片上的字：不带语境的「协作」在设置里译作 Collaboration，放在芯片上太长
  '芯片::协作': 'Collab',
  '工作组：{goal}，已回报 {done} 项，共 {total} 项': 'Work group: {goal}, {done} of {total} reported',
  '协作空间 {name}': 'Collab space {name}',
  '协作空间 {name} 的工作组': 'Work groups in {name}',
  '这个协作空间里还没有工作组。任意一条会话第一次派活时，它成为规划者，工作组随之成立。': 'No work groups in this space yet. The first session to dispatch work becomes the planner, and a work group forms.',

  // —— 文件夹行的标识（SpaceBadge）——
  '与 {names} 共用': 'Shared with {names}',

  // —— 行（components/collab/Row.svelte）在页内多出来的读屏文案：只显示、不可点的行（规划者空缺的头行、聊天快照访客看到的行）——
  '{agent}，{title}，{state}': '{agent}, {title}, {state}',
  '{title}，{state}': '{title}, {state}',

  // —— 住在组的协作空间外面的成员（AwayTag / AwayPop，维护者 12-10）——
  '属于 {space} 的工作组：{goal}，已回报 {done} 项，共 {total} 项': 'In the {space} work group: {goal}, {done} of {total} reported',
  '{space} 的工作组': 'Work group in {space}',

  // —— 四个分页侧栏文件夹菜单里的协作空间开关（lib/collab/spaceSwitch.svelte.js；各页的菜单项自己画）——
  '设为协作空间': 'Make collaboration space',
  '取消协作空间': 'Remove collaboration space',
  '加入协作空间': 'Join collaboration space',
  '取消协作空间「{name}」': 'Remove collaboration space “{name}”',
  '加入协作空间「{name}」': 'Join collaboration space “{name}”',
  '「{folder}」位于协作空间「{name}」内。': '“{folder}” is inside the collaboration space “{name}”. ',
  '未能设为协作空间': 'Couldn’t make this a collaboration space',
  '未能设为协作空间（{code}）': 'Couldn’t make this a collaboration space ({code})',
  '未能取消协作空间': 'Couldn’t remove the collaboration space',
  '未能取消协作空间（{code}）': 'Couldn’t remove the collaboration space ({code})',
};
