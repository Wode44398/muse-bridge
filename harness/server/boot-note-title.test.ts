// 主页「＋新目标」开的规划者会话：目标后面补给模型的那句话不进 dimensio 的首句标题（session/boot-note.ts、session/user-input.ts）。
// 口径同 bridge 的 src/runtime/session-family/envelopes.mjs 与 web/src/lib/collab/envelope.js 的 dropBootNote。
import assert from "node:assert/strict";
import test from "node:test";
import { dropBootNote } from "./session/boot-note.ts";
import { prepareUserInput } from "./session/user-input.ts";

const GOAL = "核对更新日志";
const NOTE = "（bridge：上面是用户在主页开的一个工作目标，工作组 grp_0123abcd。你是这个组的规划者：先拆成几项，派给合适的会话，结论交回你这里。）";

test("dropBootNote：整句、截短的半句、换行被压成空格的都摘掉；它前面得有目标", () => {
  assert.equal(dropBootNote(`${GOAL}\n\n${NOTE}`), GOAL);
  // 被截短的半句（占位标题、在跑表截过的），带不带省略号
  assert.equal(dropBootNote(`${GOAL} （bridge：上面是用户在主页开的一个工作目`), GOAL);
  assert.equal(dropBootNote(`${GOAL} （bridge：上面是用户在主页开的一个工作目…`), GOAL);
  assert.equal(dropBootNote(`${GOAL} （bridge：上面是`), GOAL);
  // 换行被压成空格
  assert.equal(dropBootNote(`${GOAL}  ${NOTE}`), GOAL);
  // 开头就是它（没有目标）：不动
  assert.equal(dropBootNote(NOTE), NOTE);
  // 普通标题、用户自己写的括号、不是这句话的「（bridge：上面是…」：不动
  assert.equal(dropBootNote("修登录页（顺便看一下样式）"), "修登录页（顺便看一下样式）");
  assert.equal(dropBootNote(`${GOAL}（bridge：上面是我随手写的备注）`), `${GOAL}（bridge：上面是我随手写的备注）`);
  assert.equal(dropBootNote(""), "");
  assert.equal(dropBootNote(null), "");
});

test("首句标题：规划者会话只留目标；普通的首句照旧取前 60 字", () => {
  const sess = { id: "s-test", state: { readRoots: [], grantReadRoots() {}, ctx: { agentSeesImages: false, agentSeesVideo: false, agentHearsAudio: false } } } as any;
  const boot = prepareUserInput(sess, `${GOAL}\n\n${NOTE}`, []);
  assert.equal(boot.title, GOAL);
  assert.equal(boot.displayText.includes(NOTE), true, "发给模型的原文不动");
  const plain = "把侧栏里协作空间的项目行加上和谁共用的标识，收起时再显示计数，展开时由下面的工作组块说明，不重复计数也不加彩色";
  assert.equal(prepareUserInput(sess, plain, []).title, plain.slice(0, 60));
  assert.equal(prepareUserInput(sess, "第一行\n第二行", []).title, "第一行 第二行");
});
