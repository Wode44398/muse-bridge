// 插件工作区外观的 Claude 页画法：侧栏共用项目块、连接器方块的说明、对方会话那一组、确认框、撤销条、目录芯片后的「与 X 共用」、
// 右侧的 Antigravity 对话预览栏
// 出现在 components/claude/workspace/、claude/page/ClaudeSidebar（会话行「谁开的」、行尾星芒）、lib/claudePage/agyPeek
export default {
  '与 {agent} 共用此文件夹': 'Shared with {agent}',
  '{agent} 在此有 {n} 个对话，{m} 个运行中': { one: '{agent} has {n} chat here, {m} running', other: '{agent} has {n} chats here, {m} running' },
  '{agent} 在此有 {n} 个对话': { one: '{agent} has {n} chat here', other: '{agent} has {n} chats here' },
  '共用文件夹': 'Shared folder',
  '在跑': 'Running',
  '运行中': 'Running',
  '由 {agent} 发起的会话': 'Started by {agent}',
  '正在处理': 'Working',
  '与 {agent} 共用': 'Shared with {agent}',
  // 右侧的 Antigravity 对话预览栏（AgyPeek）
  'Antigravity 对话': 'Antigravity chat',
  'Antigravity 对话 · {folder}': 'Antigravity chat · {folder}',
  '在 Antigravity 中打开': 'Open in Antigravity',
  '此对话暂无内容。': 'This chat is empty.',
  '你 · 发自 Claude 分页': 'You · sent from Claude',
  '一步操作': 'A step',
  '另 {n} 步': '+{n} more',
  'Antigravity 运行中：{step}': 'Antigravity running: {step}',
  'Antigravity 运行中：正在撰写回复': 'Antigravity running: writing a reply',
  'Antigravity 运行中：正在思考': 'Antigravity running: thinking',
  '发送到此 Antigravity 对话…': 'Message this Antigravity chat…',
  '以你的名义发出': 'Sent as you',
  '本轮即将完成，消息已排队，将在完成后发出': 'This turn is finishing up. Your message is queued and will be sent next.',
  '在 {name} 中打开此文件夹': 'Open this folder in {name}',
};
