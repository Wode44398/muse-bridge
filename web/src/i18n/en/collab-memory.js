// 英文界面文案 · collab-memory（工作区记忆卡上的共用记忆：components/dock/MemoryPanel、MemoryEditMark，lib/memoryTree.js 的「谁改的」）（键 = 中文原文，见 lib/i18n.js）
// 术语照《全agent协作-前端落地方案》第 6 节的表；同键在别的字典里出现时英文必须一致。
export default {
  // —— 来源切换里的一项、卡头的「最近改动」——
  '共用记忆': 'Shared memory',
  '最近改动': 'Recently changed',
  // —— 每篇「谁改的」的读屏 / 悬停文字：不确定的署名、认不出是谁的 ——
  '可能是 {name}': 'Possibly {name}',
  '来源不明': 'Unknown source',
  // —— 共用记忆此刻用不了时卡上的说明（接口 on:false 的 reason）——
  '共用记忆目录尚未确定': 'Shared memory folder not determined yet',
  '共用记忆目录存在冲突': 'Shared memory folder conflict',
  '在「设置 › 协作」中指定记忆目录': 'Set the memory folder in Settings → Collaboration',
  '共用记忆目录超出当前账号的访问范围': 'Shared memory folder is outside this account’s access',
  '当前目录不在协作空间内': 'This folder is not in a collaboration space',
  '共用记忆目录为空': 'Shared memory folder is empty',
  // —— 服务端下发与运行时拼接的文案 ——
  '此身份无法查看共用记忆': 'Shared memory isn’t available for this account',
};
