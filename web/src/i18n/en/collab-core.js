// 英文界面文案 · collab-core（全 agent 协作的数据层 lib/collab/hub.svelte.js：视图模型里直接给出成品文字的那几句）（键 = 中文原文，见 lib/i18n.js）
// 术语照《全agent协作-前端落地方案》第 6 节的表与第 10 节第 6 条；同键在别的字典里出现时英文必须一致。
export default {
  // —— 行的第二行：这一轮还没用过工具、或工具活动静了 8 秒之后的中性状态词（不带图形）——
  '思考中': 'Thinking…',
  '生成回复': 'Generating reply',
  // —— 行的第二行：本体已停、后台任务仍在运行 / 规划者等待回报 ——
  '执行中': 'Running',
  '进展': 'Progress',
  '已回答，后台运行中': 'Replied · In background',
  '后台长时间无进展': 'Background stalled',
  '后台运行中 · 待回报 {n} 项': 'In background · {n} pending',
  '后台停滞 · 待回报 {n} 项': 'Background stalled · {n} pending',
  '{n} 项后台任务': { one: '{n} background task', other: '{n} background tasks' },
  '等待 {n} 项回报': { one: 'Awaiting {n} report', other: 'Awaiting {n} reports' },
  // 在等的后台任务不止一项（接在第一项的说明后面）；全组暂停；断网停下、等恢复后自动继续
  'collab::等 {n} 项': '({n} total)',
  '已暂停': 'Paused',
  '等待网络恢复': 'Waiting for network',
  // —— 行的标题：别家被转来的消息开的会话，标题取不到正文时的占位 ——
  '来自其他会话的消息': 'Message from another session',
  // —— 打开某家的会话：那一家的数据层没取下来（lib/collab/open.js）——
  '打开失败': 'Couldn’t open',
  // —— 服务端下发与运行时拼接的文案 ——
  '此身份无法使用协作': 'Collaboration isn’t available for this account',
};
