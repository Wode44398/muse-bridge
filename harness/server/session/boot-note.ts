// 主页「＋新目标」开的规划者会话：首条 = 用户写的目标 + 空行 +「（bridge：上面是用户在主页开的一个工作目标，工作组 grp_…。……）」
//（bridge 的 src/collab/groups/lifecycle.mjs 的 bootText，补给模型的话，不是用户写的）。dimensio 当规划者时，占位标题取的是首句
// 前 60 字（session/user-input.ts，开跑时定）：目标短的时候那句话会跟着露出来、多半还被截成半句，侧栏、顶栏、归档区、搜索命中、
// 通知都带着它。标题只留目标：从那一句的开头截掉。
//
// 口径与另外两份相同（改一处要三处同步）：
//   bridge 服务端 src/runtime/session-family/envelopes.mjs 的 dropBootNote、bridge 前端 web/src/lib/collab/envelope.js 的 dropBootNote。
//   · 整句、被截短的半句、换行被压成空格的都认——至少要有「（bridge：上面是」这几个字，而且从它开始的那一截（去掉末尾的省略号与空白）
//     要么以整个开头「（bridge：上面是用户在主页开的一个工作目标」打头，要么就是这个开头的一截；
//   · 它前面得有目标：开头就是它的（没有目标）不动；
//   · 只动标题，发给模型的原文不动。
// （用户气泡里摘整句的是前端 harness/web/src/lib/collab-inpage.ts 的 stripBootNote，只认在末尾的整句。）
const BOOT_NOTE_FULL = "（bridge：上面是用户在主页开的一个工作目标"; // i18n-ignore：协议里的原文
const BOOT_NOTE_MIN = "（bridge：上面是"; // i18n-ignore

export function dropBootNote(text: string | null | undefined): string {
  const s = text == null ? "" : String(text);
  const i = s.indexOf(BOOT_NOTE_MIN);
  if (i <= 0) return s;
  const tail = s.slice(i).replace(/[…\s]+$/, "");
  if (!(tail.startsWith(BOOT_NOTE_FULL) || BOOT_NOTE_FULL.startsWith(tail))) return s;
  return s.slice(0, i).replace(/\s+$/, "");
}
