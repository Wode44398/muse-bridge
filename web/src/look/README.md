# 多孔桥控件

设置页与平台前端（管理台、成员门户）共用的一套令牌、图形与控件。四个分页各自的品牌外观不归这里管。

- 样子以 `D:\Notes\bridge build\bridge前端设计\未实装\bridge-look-arches-demo\规格.md` 为准，下面括号里的节号都指它。
- 所有控件、所有状态：开发服打开 `/?look`（只在开发构建里有）。参数写在 `dev/Gallery.svelte` 开头，回归截图用它。
- 改了指针、键盘、排版有关的，跑 `node web/scripts/look-qa/run.mjs`：自己起一份 vite 和无头浏览器，把下拉、Esc、焦点、触屏滚动、三种宽度走一遍，约两分钟。`--only 名字` 只跑一组，`--shots 目录` 留图。
- 只能引 `boundary.test.js` 白名单里的共用文件。平台前端没有主应用，这里间接引到一次接口或状态，那边就起不来。

## 接进来

```svelte
<script>
  import { Look, Page, Section, ToggleRow } from '../look/index.js';
</script>
<Look bind:width={W} layer={(close) => pushBackLayer(close)}>
  <Page title="通知" subs={['仅此设备']}>
    <div class="lk-flow"><Section title="提示音"><ToggleRow label="启用" {on} {state} onchange={save} /></Section></div>
  </Page>
</Look>
```

- 样式由 `Look` 带进来，只在它里面生效。明暗跟着 `<html data-theme>`；`dark={true|false}` 钉死。
- 宽窄与触屏由 `Look` 量（窄于 700 是手机版式；触屏只影响选择是推入一页还是行内下拉），控件自己从上下文取，不用传。自己写的组件用 `useLook()` 取 `phone`、`touch`，用 `usePage()` 取这一页的 `W` `pad` `Y` `slim`。
- 版式有三档：手机（`Look` 窄于 700，`phone`）、右栏窄（不是手机但 `Page` 窄于 700，`slim`，平板竖屏和小窗口）、宽版。折叠屏展开时左栏占掉 264，右栏只剩手机那么宽：`tight`（手机，或 `Page` 窄于 520）时表照手机的样子排，自己写的表也看它，不要只看 `phone`。
- `layer(close)`：下拉、弹层、行下的确认打开时登记系统返回，回一个注销函数；`pushBackLayer` 不用带名字。
- **Esc 不归 `layer` 管**：最上面那一层自己关，关完不再往 `window` 冒，外壳的 Esc 处理收不到这一次。自己画的浮层用 `openLayer(useLook(), close)` 登记，规则相同；自己接 Esc 的外框先看 `layered()`，有开着的就让。
- 平台前端要用的话：英文字典加 `i18n/en/look.js`（这一份是齐的），`web/scripts/fleet-bundle.mjs` 放行 `lib/settingsIcons.js` 与 `public/assets/icons/`。

**从样稿搬代码**：类名加 `lk-`（`.it` → `.lk-it`），变量加 `lk-`（`--sky` → `--lk-sky`），状态类（`on` `busy` `warn` `two`……）不变。

**放旧面板进来**：外面包一层 `<div class="lk-raw">`，这里的标签底样式就不进去。

## 令牌（1）

都写在 `.look` 上，名字见 `tokens.css`：底 `--lk-sky` `--lk-water` `--lk-raise`；墨 `--lk-ink` `--lk-ink2` `--lk-ink3` `--lk-mass` `--lk-on`；线与底 `--lk-line` `--lk-fill` `--lk-press`；状态 `--lk-ok` `--lk-warn` `--lk-red`；字 `--lk-serif` `--lk-num` `--lk-sans` `--lk-mono`；尺寸 `--lk-pad` `--lk-row` `--lk-row2` `--lk-float` 等；安全边距 `--lk-top` `--lk-bottom`。

## 页

| 组件 | 属性 |
|---|---|
| `Page` | `title` `subs` `mark` `trail` 页头；`y` 水面线多高，没有图的页不给；`fit` 有图的页内容最宽多少（见下）；`pad` 自己定页边；`hd`；`docked` 底部有浮起控件；`bind:width` `bind:scrolled` `bind:scroller`；`shore={false}` 岸由外面的 `Shore` 画（切页时水面连着升降） |
| `Head` | `title` `subs`（字符串或 `{ text, tone, key, onclick }`）`onback` `back`；页名可以接焦点（换页后外壳放过来，读屏报得出新页） |
| `Shore` | `y` `tall` `top`；岸在外面、换页时水面连着升降的：给 `line` 由它画水面线（图给 `line={false}`），`of` 是水面归哪一页，`bind:calm` 水面到位了没有，图等它为真再播 `enter()`；`drive` 由外面逐帧给高度 |
| `Section` | `title` `note`（右边的个数、状态）`desc`（标题下一段话，只写安全、费用、没配好时怎么配）`tone` `id`，片段 `act`；`fold` + `bind:open` 折起的「高级」 |
| `Notice` | 横条：`text` `act` `busy` `busyText` `onact` `ask` `onask` `askBody` |
| `Float` | `at`：`tl` `tr` `dock` `save` |
| `Back` | 手机返回：`title` `show`（滚过 34 时给真）`onclick`；`focus()` 把焦点放过来 |
| `Toc` `Search` `NavRow` `Brand` `Empty` | 本页目录、搜索（`side` 是左栏那种）、入口行（`side` / `sub`；`tone` 待处理，`tag` 很轻的小字）、标识、空 |

**内容多宽**：设置里没有图的页不给 `fit`，正文 640、左对齐；设置里有图的页 `fit={800}`；独立成站（管理台、门户）`fit={1060}`。`y` 宽版 318、手机 292。页边 `pad` 由 `fit` 算出来：手机 20，其余 `max(40, (右栏宽 - fit) / 2)`。

图（`Bridge` `Fan` `Quota` `Lines`）放在 `Page` 里时 `W` `pad` `Y` 都从页里取，不用再传；要自己摆东西，`{#snippet children(p)}` 里有 `p.W` `p.pad` `p.Y` `p.slim`。`W` 是右栏的宽，不是 `Look` 的宽。正文在量到宽度之后才放进来（同一帧），恢复滚动位置要等一次 `tick()`。

版式类：`lk-flow`（正文，`wide` `after` `nosub`）、`lk-duo`（两栏）、`lk-resw`（右上三条读数的位置）、`lk-side` `lk-sh` `lk-shome`（左栏）、`lk-lay` `lk-dimm`（手机一层层推入，手势用 `edgeBack()` 挂在 `lk-lay` 自己身上）、`lk-fr` `lk-mrow`（弹层里的一行）、`lk-qy`（表格里的次要字）、`lk-wide`（表里只在宽版出现的格子）、`lk-ford`（放 `Pill`）。

## 行（4.1）

`Row` 是外框，别的行都收它的全部属性：

- 字：`id` `label` `sub`（放不下折行，最多三行；再长的放 `lk-hint`）`path`+`onpath` `tag` `find`；行首 `icon`、`mark`（品牌标，单色全墨）、`lead` 自己摆；右边 `who`（谁在用，手机上不出）`value` `tone`（`ok` `warn` `err`）`chev`。
- 依附：`dep` 主项开着才有的那几行，标签和分隔线往里缩一格，右边不动。
- 状态：`stale`（只有旧数据）`loading`（还没读到；没有 `label` 时标签那里也是点线，整页还没读到就摆几行这样的）`disabled`（整行可点但此刻点不动，值照样念得出）`off`（离线）`lock`（由谁管理）`danger` `flash`。
- 右边只写 `value` + `tone` 时后面跟绿勾或龙门石；另摆了 `trail`（动作、开关）的只上字色。
- 动作：`onclick` 整行可点；`hov`+`onhover(真假)` 和图上的东西一起亮；`ask`+`onask` 行下的确认，内容要自己画（先读一遍再给选项）时给片段 `askBody`；`below`。`live` 写成 `data-live`，给「拖滑块时别的都退开」用。

「只有旧数据」全套都叫 `stale`，「还没读到」都叫 `loading`，点一下都叫 `onclick`。开发时写了 `Row` 不认识的属性，控制台会提示。

| 要做的 | 用 |
|---|---|
| 开关 | `ToggleRow` `on` `onchange(新值)` |
| 选择 | `ChoiceRow` `options` `value` `onchange` `onpick`（触屏推入一页，页里放 `PickList`）；短选项自动摆成分段；`as`：`segment` `menu` `list` `cards` |
| 不在行里的选择（表单、弹层、工具条） | `Pick` `options` `value` `label` `onchange` `text` `state` `disabled`；`start` 靠左排、菜单朝右长。鼠标原地长开，手机从底部升起一列；外面有自己的滚动容器时给它写 `data-lk-scroll`，菜单才知道可见区到哪 |
| 数值 | `NumberRow` `value` `min` `max` `step` 或 `next(值, 方向)`、`show` `unit` `empty`；`slider`（`value` 是 `null` 又给了 `empty`：没有游标，写「默认」，拖一下才算设；手指要先横着拖开才算，点轨道、竖着滑都不改值） |
| 输入 | `TextRow` `value` `check(值)` 回一句原因就不提交、`lines` `secret` `unit`；整表保存用 `form` + `was`；断线时给 `hold`：正在写的接着写，离开时字留着、写「尚未保存」，交得出去以后由人点保存 |
| 换次序 | `Row` 的 `trail` 里放 `Order` `first` `last` `onmove(-1 或 1)` |
| 从一批里挑几样 | `Row` 的 `lead` 里放 `Check` `on` `mixed`（其中选了几样）`onchange`；整行就是勾选的给 `Row` `role="checkbox"` `checked`，`Check` 给 `plain` |
| 给不给用哪些分页 | `Agents` `ids` `value` `onchange(新的一组)`；`least` 至少留几个（缺省 1），`off` 此刻给不了的，`pend` 正在保存的 |
| 带图的一排 | `Cards` `options: [{ value, label, art 或 css }]` `width` `tall`；`names={false}` 名字由外面写；`after` 最后再放一格，`over(选项)` 叠在图上的小按钮 |
| 动作 | `ActionRow` `acts: [{ text, busy, busyText, done, onclick }]` |
| 跳转 / 状态 / 列表项 | `Row` 加 `onclick` + `chev="go"` / `value` + `tone` / `icon` + `sub` |
| 表 | `TableRow` `cols` `slim` `narrow` `head` `two` `open` `onclick` `hov` `onhover`，片段 `detail` |
| 账号明细 | `UsageRow` `name` `plan` `status` `tone` `uses: [{ id, label, p, note, hot }]` `on`，其余同 `TableRow`；`head` 是表头（整张表都点不开时加 `flat`）。三档排法都在里面 |

**表**：`cols` 宽版的列宽，`slim` 右栏窄时，`narrow` 手机；没给 `slim` 用 `narrow`，都没给用 `cols`。只在宽版出现的格子加 `class="lk-wide"`，另外两档自己收起，列数才对得上。格子里放：

- `Name` `name` `sub` `tone` `stack`：名字，放不下时右缘渐隐；`stack` 是 `sub` 排在下面一行。自己写的长字用 `use:fadeOverflow`（从 `index.js` 导出）。
- `Amount` `used` `all` `unit` `hot` `w`：「用了 / 一共」，一列里的斜杠对齐；不给 `all` 是单独一个数，右对齐。
- `MeterCell` `p` `label` `note` `hot` `on` `rest`：尺寸线加百分数，下面一行小字；`rest` 是 `p` 给的是还剩几成；`p` 是 `null` 写「—」。

**写操作的结果**给 `state`（和 `error`、`onretry`、`onrecheck`），名字与 `runUserChange()` 相同，行高不变（只有手机上出错的原因一行写不下时折行、行跟着长高）：

| `state` | 画法 |
|---|---|
| `saving` | 控件先到新位置但空心，超过 0.4 秒出「正在保存…」 |
| `waiting` | 空心，「仍在处理…」 |
| `rejected` / `failed` | 控件还原，红字「保存失败，已还原」加原因、重试 |
| `reverted` | 「未生效，已还原」、重试 |
| `unverified` | 琥珀虚线，「尚未核实」、重新读取 |
| `restart` | 「重启后生效」 |
| `broken` | 动作没做成，红字写原因 |
| `unsaved` | 断线时留着的字，「尚未保存」，给了 `onsave` 就带「保存」 |
| `unread` / `outdated` | 单独一行（搜索结果）读取失败、只有旧数据。页里的不用它，由 `Alert` 统一说 |
| 要确认、有冲突 | `ask={…}` 就地确认；冲突用 `conflictAsk({ label, mine, theirs, onpick })` 生成 |

不是一行一行的条目（两列的卡片）把说明那一行包进 `Said`：`state` `error` `onretry` `onrecheck`，没事时照画里面的内容。`outcome(state, error)` 给自己画控件的地方用。

## 弹层与确认（4.5、4.6）

- `Pop`：`what`（空就收起，`children` 拿到的就是它）`onclose` `width` `top` `clear` `label`。焦点进出、Tab、手机从底部升起都在里面。
- `Ask`：`ask={{ q, t, yes, red, opts: [{ t, d, yes, red }], fn(第几种) }}` `onclose`；内容自己画就给 `children`，`ask` 只留 `q`。答应时先叫 `onclose` 再叫 `fn`。宽版在行下展开，手机升起，Esc 或系统返回收起。**第一种做法要是能恢复的那一种**，`red` 只给撤不回来的。
- 表单：`Field` `Foot` `LineForm`（要选的放 `children`，手机上单独一行排在输入上面）；一次性链接 `LinkCard`；`SaveBar` 放进 `<Float at="save">`（`state`：`saving`、`waiting`、`failed`）；读取失败 `Alert`，没有 `onretry` 就不出重试。
- 按钮：`Act`（行内）`Btn`（`main` `danger` `quiet` `plain`）`Fab` `FabPair` `Pill`（水里那一颗）。正在处理给 `busy` 与 `busyText`，不变淡。

## 图形（3）

全部由属性推出来，属性变了自己从当前位置接着走；减少动态时直接到终值。`enter()` 播进场。

- `Bridge`：整座桥，全部属性按数据、版面、镜头、事件写在文件开头。
  - **`u` 是 0 和 `null` 不一样**：0 画月亮外圈、写「0%」；读不到或没在运行给 `null`，两样都不画。
  - 成员桥给 `total` `each` `stone` `dims`，整份写法见 `dev/Members.svelte`。`seq` 用 `camber(items, 上一次的 seq, 权重)` 算，**一定要带上一次的**，不然改个配额几孔会互相穿过去。
  - 打开一孔：外面拿一根 `new Spring(0, SOFT)` 当镜头，把 `cam={cam.v}` 与 `sel` 传进来；返回手势直接 `drag` 它。收回后再清 `sel`。
  - 焦点：推近之后孔上的按钮撤掉，**调用方要把焦点放到返回或标题上**（`Back` 有 `focus()`）；收回来由 `Bridge` 还给原来那一孔。
  - `hot` 是指着的那一孔，`hotRider` 是指着的那轮对话，分开的：指着对话不会淡掉拱。
  - 草稿变成新成员：新的一项带 `from: 草稿的 id`，弹簧接着用。

概况（三孔一样大，名字写在水下，桥面上是进行中的对话）：

```svelte
<Page title="概况" subs={['运行中']} y={phone ? 292 : 318} fit={800}>
  <Bridge names="under" cap={null} label="服务器资源" {loading} {stale} bind:hotRider={hot}
    items={RES.map((r) => ({ id: r.id, name: r.name, st: 'running', w: 1, n: r.cap / r.stone, u: r.used === null ? null : r.used / r.cap, foot: `${r.used} / ${r.cap} ${r.unit}` }))}
    riders={runs.map((r) => ({ id: r.id, agent: r.agent, title: r.title, at: along(r.seconds) }))} />
  <div class="lk-flow after wide"><Section title="进行中">
    {#each runs as r (r.id)}<Row mark={r.agent} label={r.title} who={r.who} value={r.time} hov={hot === r.id} onhover={(on) => (hot = on ? r.id : null)} />{/each}
  </Section></div>
</Page>
```

账号（每项合起来还剩几成，要人处理的列在下面）：

```svelte
<Page title="Claude Code" mark="claude" y={phone ? 292 : 318} fit={800}>
  <Quota cols={gauges(list)} {stale} />
  {#if notes.length}<div style="padding:0 {pad}px 20px"><Todo items={notes} onact={fix} /></div>{/if}
  <div class="lk-flow after wide"><Section title="账号明细">
    <UsageRow head name="账号" status="状态" uses={[{ id: 'h5', label: '5 小时' }, { id: 'wk', label: '本周' }]} />
    {#each list as a (a.id)}<UsageRow rest name={a.name} plan={a.plan} status={a.status} tone={a.tone} uses={a.uses} open={open === a.id} onclick={() => toggle(a.id)}>
      {#snippet detail()}<Act onclick={() => off(a)}>停用或移除</Act>{/snippet}</UsageRow>{/each}
  </Section></div>
</Page>
```

- `Tide`：用量曲线，放进 `Bridge` 的 `behind`，把给的那个对象摊进去；`bind:at` 是回看那一刻，交给 `Bridge` 的 `lens`；右上三条读数也要按 `at.hours` 取那一刻的值。接法见 `dev/Members.svelte`。
- `Lines`：线路圈。断线就给那条 `down: true` 并换 `active`，收成红点、换圈、倒影合拢由它排。每条都要有 `ms`；`gaps` 断过的半小时是红点，`blank` 没有记录的只留一道细线；延迟差不多的几圈自动让开，缩小的月门用同一份 `circles(线路, phone)` 的 `share`。
- `Fan` 分页扇：`items: [{ id, name, long, short, note, st, tone, loading }]`。一家两片，左片 `long` 长期、右片 `short` 短期还剩几成；没有上限的给 1，不知道给 `null`（只有柄有墨），两样不能混。`note` 是没有数可念时念给读屏的那一句；`st` 不是运行中的合拢成一柄，`tone: 'warn'` 的是琥珀色；`loading` 合拢着，读到了自己打开；`stale` 墨全退。画面上不写字。扇子立在 `Y` 上，`enter()` 开扇。几何在 `fan.js`：斜切、错台不要改成圆弧。
  - 点开一家时可以接着演：`sel` `p` `hold` `away` `flown` 由外面逐帧给，`bay(id)` 交出那一家此刻的样子。设置里的接法见 `settings/shell/flight.svelte.js`。
- `Quota` 额度：`cols: [{ id, label, group, left, note, word, low, role }]`，一项一根，黑色是还剩的。`role` 写 `long`、`short` 的两根对上扇子的左右两片；从扇子变过来时给 `fly: { p, y, bay }`，平时不给。`calm` 为真时自己从水面线长出来，不用叫 `enter()`。
- `Arch` 一孔（`drawn(状态)` 给出属性），`Glyph` 名单里的小拱（`u` 不知道就给 `null`），`Key` 待处理的记号，`Mark` 品牌标，`Scales` / `Meter` 尺寸线（没有别的进度条），`Strip` 通断条，`Rings` 缩小的月门，`Roll` 滚动读数，`Todo` 手机上的待处理。
- 左缘返回 `edgeBack({ spring, width, onback, onstart, onend, guard })`：回一组指针处理，摊在 `lk-lay` 那一层上；从左边 22px 内起手、先横着拖开才接管，竖着滑和点按照常。`guard` 回假这一次不接。
- 弹簧只有 `motion.svelte.js` 里那些，积分用 `lib/motion.js` 的 `springStep`，不要再写一份。

## 标题字体（1.2）

思源宋体 wght 600 的子集：首屏一份（界面自己的字）加 16 片常用字，成员、设备的名字由用户填，出现哪片下哪片。

```
node web/scripts/look-font/chars.mjs        查漏字（check.mjs 会跑），范围是 look/、settings/、fleet/
node web/scripts/look-font/chars.mjs cut    重新收字并切
```

首屏和分片都没有的字才算漏。合并时字体文件冲突，任取一边再切一次。

## 为什么没有包 ios27 与 desktop/kit

那两套的开关、分段、下拉各有自己的材质与尺寸，没有「空心＝没落实、虚线＝不确定」这层意思，套上去要改掉的比留下的多。用到的是它们底下共用的几样：`lib/motion.js`、`lib/fadeOverflow.js`、`lib/settingsIcons.js`、`lib/i18n.js`。
