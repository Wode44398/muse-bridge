// Claude 页接入工作组（全 agent 协作第二批 C 包）的接缝（读源码断言，同 lib/collab/seams.test.js 的做法）：
//   ① 所有新挂载点都在「这是协作空间」的判断之后——没开协作的项目、输入框与原来逐字相同；
//   ② 「Claude 发起新会话」的提议态（offer 卡、提议卡、进行中、结束）文字与结构没动，只把「已开始」的行交给了派出卡；
//   ③ 往来卡的适配层与「已回报」的挂载点只有一处、「转自原会话」照原来的画。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...p) => readFileSync(join(src, ...p), 'utf8').replace(/\r\n/g, '\n');
const count = (text, needle) => text.split(needle).length - 1;
// 这些片段在文本里按给的先后出现
function inOrder(text, parts, msg) {
  let at = 0;
  for (const p of parts) {
    const i = text.indexOf(p, at);
    assert.ok(i >= 0, `${msg}：找不到（或次序不对）${p}`);
    at = i + p.length;
  }
}

test('侧栏：块只来自协作空间的摆法；项目行的标识、外观让位都在 sp（协作空间）之后', () => {
  const blocks = read('lib', 'claudePage', 'sessionTree', 'groupBlocks.js');
  assert.match(blocks, /export function blockRows\(plan, rows, \{ keep = \(\) => true, gidOf = null, grouped = null \} = \{\}\) \{\n  const list = rows \|\| \[\];\n  if \(!plan \|\| !plan\.space\) return list\.filter\(keep\);/,
    '不是协作空间：只按 keep 摘行，原样返回');
  const tree = read('lib', 'claudePage', 'sessionTree.svelte.js');
  assert.match(tree, /const plans = \$derived\(planPage\('claude', foldersOf\(pc\.realProjects, projectAll\), \{ current: pc\.curId \|\| '' \}\)\);/, '这一页全部项目一次问');
  assert.match(tree, /\[p\.id, \(plans\[i\] && plans\[i\]\.space\) \|\| null\]/, '项目的协作空间取 planPage 给的 space');
  assert.match(tree, /const groupedAll = \$derived\(groupedRows\(pc\.realProjects, projectAll, plans, \{ keep: [^\n]*, gidOf, grouped: inGrp \}\)\);/);
  assert.match(blocks, /map\.set\(p\.id, nestFamilies\(blockRows\(plans && plans\[i\], all\.get\(p\.id\), \{ keep, gidOf, grouped \}\)\)\)/);
  // 协作空间里不出现父子会话树（维护者 12-15）：在组里的会话不缩进、不挂别家子会话；会话列表自带的组信息登记给数据层（组件脚本里直接登记）
  assert.match(tree, /const inGrp = \(id\) => anySpace && inGroup\('claude', id\);/);
  assert.match(tree, /const offSeed = seedSource\('claude', \(\) => pc\.sessions\);/);
  assert.match(tree, /const peerKidsAfter = \(rows\) => placePeerKids\(rows\.every\(peerHost\) \? rows : rows\.filter\(peerHost\), peerKids, famFolded\);/);
  assert.equal(count(tree, 'usePages()'), 1);

  const side = read('components', 'claude', 'page', 'ClaudeSidebar.svelte');
  assert.equal(count(side, '<SideGroups '), 1);
  assert.equal(count(side, '<SpaceBadge '), 1);
  assert.match(side, /\{#if s\.block\}\n\s*<!--[\s\S]*?-->\n\s*<div class="d-grp"><SideGroups agent="claude" gids=\{\[s\.block\]\}/, '块只画在占位行上（占位行只在协作空间里出现）');
  assert.match(side, /\{@const sp = pc\.spaceOfProject\.get\(p\.id\) \|\| null\}\n\s*\{@const dc = sp \? null : decorFor\('claude', p\.path\)\}/, '协作空间上插件外观整槽让位，别处照旧');
  assert.match(side, /\{#if sp\}<span class="d-space"><SpaceBadge agent="claude" space=\{sp\} counts=\{!!pc\.collapsed\[p\.id\]\}/);
  // 块里本页会话的菜单只给侧栏列表里有的那条，开的还是侧栏现有的会话菜单
  assert.match(side, /function menuFromBlock\(target, at\) \{\n\s*if \(!target \|\| !target\.mine[\s\S]{0,200}openMenu\(\{ type: 'contextmenu'[\s\S]{0,160}'session', target\.sessionId\);/);
});

test('别家子会话的行：鼠标右键与触屏长按都开得出「移出会话树」，点按仍是打开会话', () => {
  const side = read('components', 'claude', 'page', 'ClaudeSidebar.svelte');
  const row = side.slice(side.indexOf('{#snippet peerRow('), side.indexOf('{#snippet peerRows('));
  // 右键走 rowCtx（只认鼠标）；手指长按走四页共用的 foreignRowDnd（420ms、挪开就算拖），不另写计时器
  assert.match(row, /oncontextmenu=\{\(e\) => rowCtx\(e, 'peer', k\.id\)\}/);
  assert.match(row, /foreignRowDnd\(\{ agent: k\.agent, sessionId: k\.id, title \}, \{ mouse: pc\.mouseDnd, onMenu: \(f\) => openMenu\(\{ clientX: f\.x, clientY: f\.y \}, 'peer', k\.id\) \}\)/);
  assert.doesNotMatch(side, /setTimeout\(/);
  assert.match(row, /onclick=\{\(\) => \{ closeDrawer\(\); openAgentSession\(\{ agent: k\.agent, sessionId: k\.id \}\); \}\}/);
  // 菜单里只有这一项，不落进项目那一支
  inOrder(side, ["{:else if pc.menuFor.kind === 'archived'}", "{:else if pc.menuFor.kind === 'peer'}", 'onclick={() => doRemovePeer(pc.menuFor.id)}', "t('移出会话树')", '{:else}', 'doRenameProject(menuProject())'], '行菜单');
  const acts = read('lib', 'claudePage', 'sessionActions.svelte.js');
  assert.match(acts, /else if \(kind === 'peer'\) rows = 1;/, '菜单高度按一行估');
  assert.match(read('lib', 'collab', 'api.js'), /export const removeFromTree = \(id\) => api\.post\('\/api\/collab\/family\/remove', \{ id \}\);/);
});

test('工作组块里别家的行：挂在 Claude 会话名下的，右键与手指原地松手都开得出「移出会话树」；规划者与挂在别家名下的不出', () => {
  const side = read('components', 'claude', 'page', 'ClaudeSidebar.svelte');
  const f = side.slice(side.indexOf('function dndFromBlock(target)'), side.indexOf('// 会话菜单里工作组的几项'));
  assert.match(f, /const linked = peerFamily\.links\.some\(\(l\) => l\.child === target\.sessionId && l\.agent === target\.agent\);/);
  assert.match(f, /onMenu: linked \? \(f\) => openMenu\(\{ clientX: f\.x, clientY: f\.y \}, 'peer', target\.sessionId\) : null \}\);/);
  assert.match(f, /return d && linked \? \{ \.\.\.d, oncontextmenu: \(e\) => rowCtx\(e, 'peer', target\.sessionId\) \} : d;/);
  // 块把页面交来的属性原样挂在行外面那层；行自己没有菜单时不拦右键，事件才冒得到那一层
  assert.match(read('components', 'collab', 'inpage', 'GroupBlock.svelte'), /const \{ acts, lifted, over, \.\.\.rest \} = A \|\| \{\};/);
  assert.match(read('lib', 'longPress.js'), /function onContextMenu\(ev\) \{\s*if \(opts\.disabled\) return;/);
});

test('输入框：协作芯片与它的卡都在 space（协作空间）之后；卡开着时芯片槽抬层', () => {
  const chips = read('components', 'WorkspaceChips.svelte');
  assert.match(chips, /const space = \$derived\(show \? spaceOf\('claude', \{ id: session\.projectId \|\| undefined, path: ws \}\) : null\);/);
  assert.equal(count(chips, '<CollabChip '), 1);
  assert.equal(count(chips, '<CollabPop '), 1);
  assert.match(chips, /\{#if space\}<CollabChip agent="claude"/);
  assert.match(chips, /\{#if popOpen && space\}\n\s*<CollabPop anchor=\{chipEl\}/);
  assert.match(chips, /<div class="wchips" class:co=\{!!space\}/);
  // 换了会话、不在协作空间里了：卡收起（切走再切回来不会自己弹出来）
  assert.match(chips, /const popKey = \$derived\(space \? space\.key \+ '\|' \+ \(session\.id \|\| ''\) : ''\);\n\s*\$effect\(\(\) => \{ void popKey; popOpen = false; \}\);/);
  inOrder(chips, ['<SharedFolderTag {ws} />', '</button>', '<CollabChip ', '{#if branch}'], '协作芯片插在目录芯片之后');
  const stage = read('components', 'claude', 'page', 'ClaudeStage.svelte');
  assert.match(stage, /\.chips-slot:has\(:global\(\.backdrop\)\) \{ z-index: 2; \}/);
  assert.match(stage, /\.chips-slot:has\(:global\(\.wchips > \.co-pop\)\) \{ z-index: 2; \}/);
  // 临时对话没有这一排
  assert.match(stage, /\{#if pc\.showChips\}\n[\s\S]{0,400}<WorkspaceChips name=\{pc\.dockName\} \/>[\s\S]{0,40}\{:else if pc\.curQuick\}/);
  // 令牌只挂在 Claude 页的根上，不挂 :root
  const css = read('app.css');
  assert.match(css, /\.cc-tone\{\n  --co-fg:var\(--text\); --co-fg2:var\(--serif\); --co-fg3:var\(--muted\);/);
  assert.doesNotMatch(css.replace(/\.cc-tone\{[^}]*\}/g, ''), /--co-fg:/);
});

test('提议态：offer 卡、提议卡、进行中、结束四个画法的文字与结构照旧；「已开始」的行交给派出卡，组头不再数「已开始」', () => {
  const ssc = read('components', 'claude', 'SessionStartCards.svelte');
  // 取数：卡组不含已开始的；派出 = 已开始的卡 + 没卡但对得上链接的
  // （分法本身的各种情形在 lib/sessionFamily/startCards.test.js）
  assert.match(ssc, /const split = \$derived\(splitStart\(entries\)\);\n\s*const cards = \$derived\(split\.cards\);\n\s*const rowsBefore = \$derived\(split\.before\);\n\s*const rowsAfter = \$derived\(split\.after\);/);
  assert.match(ssc, /const outRows = \$derived\(outRowsOf\(split\.outs, \{/);
  const sc = read('lib', 'sessionFamily', 'startCards.js');
  assert.match(sc, /cards: list\.filter\(\(e\) => cardOf\(e\.p\) && e\.p\.status !== 'started'\)\.map\(\(e\) => e\.p\),/);
  assert.match(sc, /const isOut = \(e\) => \(cardOf\(e\.p\) && e\.p\.status === 'started'\) \|\| \(rowOnly\(e\) && !!\(e\.link && e\.link\.child\)\);/);
  assert.match(ssc, /const head = \$derived\(hk === 'count' \?/);
  assert.equal(count(ssc, '已开始 {n} 个'), 0);
  assert.equal(count(ssc, "p.status === 'started'}"), 0, '提议卡里不再有「已开始」的分支');
  // 组头
  inOrder(ssc, [
    "t('{n} 条讨论串', { n: cards.length }) : t('{n} 个建议任务', { n: cards.length })",
    "(inProject ? t('在新讨论串中处理？') : t('新建会话处理此任务？'))",
    ": inProject ? t('讨论串') : t('新会话'));",
  ], '组头的三种说法');
  // 先后：工具行（前）→ 派出卡 → 提议卡 → 工具行（后）
  inOrder(ssc, ['{#each rowsBefore as e', '{#if outCard}', '<RelayCard item={outCard}', '{#if cards.length}', '{#each rowsAfter as e'], '先后');
  // 提议卡的结构：组头（全部开始）→ 每行三个分支 → 再显示 n 个
  inOrder(ssc, [
    '<div class="ssc" role="group" aria-label={head} bind:this={root}>',
    '<div class="ssc-head">', '<span class="ssc-h">{head}</span>', "t('全部开始')",
    '{#each shown as p (p.id)}', '<div class="ssc-row" data-state={p.status}>',
    "{#if p.status === 'pending' || (p.status === 'start_failed' && p.kind === 'own')}",
    "t('未命名任务')", "t('启动失败')", "t('忽略建议「{title}」', { title: p.title })",
    "{#if p.kind === 'offer'}", "t('不再询问')", "t('始终新建会话')", "t('始终在此处理')", "t('设置')",
    "t('在此处理')}<kbd>esc</kbd>", "t('新会话')}<kbd>{isMac ? '⌘' : 'ctrl'}↵</kbd>",
    "t('选项')", "t('使用独立 worktree')", "p.status === 'start_failed' ? t('重试') : t('开始')",
    "{:else if p.status === 'accepted' || p.status === 'starting'}",
    "p.status === 'accepted' ? t('正在撰写任务说明…') : t('正在启动…')",
    '{:else}', '<div class="ssc-line ended">', "t('启动失败')", "t('已过期')", "t('已忽略')",
    '{#if cards.length > 6}', "t('显示更多（{n}）', { n: cards.length - 5 })",
  ], '提议卡');
  // offer 的快捷键与「全部开始」照旧
  assert.match(ssc, /answerOffer\(p, esc \? 'here' : 'new_session'\);/);
  assert.match(ssc, /async function startAll\(\) \{\n\s*if \(groupBusy \|\| startableIds\.length < 2\) return;/);
  // 「停止」：不在行上，在行的菜单里；只给正在干活的 Claude 会话，调用还是 api.stop
  assert.match(ssc, /if \(!target \|\| !target\.mine \|\| !target\.sessionId \|\| !busyOf\('claude', target\.sessionId\)\) return;/);
  assert.match(ssc, /try \{ await api\.stop\(id\); \}/);
  assert.equal(count(ssc, "t('停止')"), 1);
  // 关菜单时只拨开关：位置与哪一条留着，退场过渡的参数与模板在出场那一刻重新读时还在（读到 null 会抛错、菜单卡在屏上）
  assert.match(ssc, /const closeMenu = \(\) => \{ menuOn = false; \};/);
  assert.match(ssc, /\{#if menuOn\}[\s\S]{0,400}transition:menuPop=\{\{ at: \(\) => menuAt \}\}/);
  assert.doesNotMatch(ssc, /menuAt = null|menuId = ''|menu\.at|menu\.id/);
});

test('往来卡：SessionMsgCard 是适配层，「转自原会话」照原来的画；「已回报」只挂一处、在回答定局之后', () => {
  const card = read('components', 'claude', 'SessionMsgCard.svelte');
  assert.match(card, /const source = \$derived\(!!part && part\.kind === 'message' && part\.relation === 'source'\);/);
  inOrder(card, ['{#if source}', "t('转自原会话')", '{:else if item}', '<RelayCard {item} agent="claude"', 'md={renderMarkdown}', '{:else if sent.length}'], '三种画法');
  const thread = read('components', 'Thread.svelte');
  assert.equal(count(thread, '<SessionMsgCard turns='), 1);
  assert.match(thread, /\{#if m\.status !== 'streaming'\}<SessionMsgCard turns=\{chat\.messages\} at=\{i\} \/>\{\/if\}/);
  assert.equal(count(thread, '<SessionMsgCard {part} />'), 2, '用户气泡与插话两处照旧');
  // 主页「＋新目标」开的规划者会话：首条用户消息末尾写给模型的那句，气泡显示与插件动作拿到的文字都过 stripBootNote；原文（发送、重试、回滚）不动
  assert.equal(count(thread, 'stripBootNote('), 3);
  assert.match(thread, /\{#if sp\.rest\}<div class="bubble sel-text">\{stripBootNote\(sp\.rest\)\}<\/div>\{\/if\}\n\s*\{:else if m\.text\}<div class="bubble sel-text">\{stripBootNote\(m\.text\)\}<\/div>\{\/if\}/);
  assert.match(thread, /openMsgMenu\(e, 'user', stripBootNote\(m\.text \|\| ''\)\)/);
  assert.doesNotMatch(thread, /m\.text = stripBootNote|send\(stripBootNote/);
});

test('没有协作空间的页面不白读页内视图：取「这条会话在哪个组」之前先看本页有没有文件夹落在协作空间里', () => {
  const tree = read('lib', 'claudePage', 'sessionTree.svelte.js');
  assert.match(tree, /const anySpace = \$derived\(plans\.some\(\(p\) => p && p\.space\)\);/);
  assert.match(tree, /const gidOf = \(id\) => \(anySpace \? groupOf\('claude', id\)\?\.id \|\| '' : ''\);/);
  assert.equal(tree.split("groupOf('claude'").length - 1, 1, '侧栏里只有这一处问组');
  // 共用层：这个身份一个协作空间都没有时 groupOf 直接回 null，不读视图；摆侧栏的 planPage 同理
  const pages = read('lib', 'collab', 'pages.svelte.js');
  assert.match(pages, /export function groupOf\(agent, sessionId\) \{[\s\S]{0,300}if \(!canDraw\(seed\) \|\| !wsNow\(seed\)\.some\(\(w\) => w && w\.collab\)\) return null;\n\s*const hit = groupOfSession\(cur\(\)\.view, agent, sessionId\);/);
  assert.match(pages, /if \(!list\.some\(\(f\) => spaceOfFolder\(ws, agent, f\)\)\) return list\.map\(emptyPlan\);\n\s*const c = cur\(\);\n\s*return pagePlan\(c\.view, ws, \{ agent, folders: list, shelved: c\.shelved, current \}\);/);
});

test('不是本页发起的那一轮开出的 Claude 子会话也并得进派出卡：总线 family 事件里 Claude ⇄ Claude 的链接也记下来', () => {
  const fam = read('lib', 'sessionFamily.svelte.js');
  // 派出卡按 toolUseId 认开出来的会话：本端链接（family_link 帧 + 总线 family 事件）在前，/api/collab/family 那份垫后
  assert.match(fam, /const l = spawnLinkForTool\(store\.links, toolUseId\) \|\| spawnLinkForTool\(peerFamily\.links, toolUseId\);/);
  // 总线那一路：别家的记，Claude ⇄ Claude（不带 agent）的也记；「被别家派活开出来的 Claude 会话」自己登记的那一帧不算父子
  assert.match(fam, /function noteBusFamily\(ev\) \{\n\s*if \(!ev\.child \|\| !ev\.sessionId \|\| ev\.child === ev\.sessionId\) return;\n\s*if \(ev\.agent && !foreignAgent\(ev\.agent\)\) return;\n\s*if \(ev\.gone\) return;\n\s*upsertLink\(linkRec\(\{ \.\.\.ev, name: '' \}, ev\.sessionId\)\);/);
  assert.match(fam, /else if \(ev\.type === 'family'\) \{ noteBusFamily\(ev\);/);
  assert.doesNotMatch(fam, /noteForeignFamily/);
});
