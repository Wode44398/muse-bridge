// 设置清单的类型。只给编辑器、tsc 和读的人用，运行时不引用。
// 清单文件是 .js：第一行写 // @ts-check，数组先存进标了 /** @type {import('./types').Page[]} */ 的常量再导出
//（直接写在 export default 上，写错时只会报到文件开头，指不出是哪一行）。编辑器会当场标红，`check.mjs` 的「设置清单」一项也用 tsc 编译一遍。

export type AgentId = 'claude' | 'codex' | 'agy' | 'dimensio' | 'studio';
export type GroupId = 'me' | 'agents' | 'plugins' | 'shared' | 'device' | 'server' | 'tail';
export type Owner = 'device' | 'account' | 'agent' | 'server';   // 本机 / 账号 / 分页 / 服务器
export type Text = string | ((cx: Cx, at?: At) => string);       // 静态文案在模块顶层就 t()；随端、随对象变化的写成函数
export type Ref = `${string}.${string}`;                         // 「适配层.键」，如 'notify.on'。只切第一个点，键里可以再有点

/* ── 位置 ── */
// 写在清单里和外壳内部用对象；出外壳一律换成字符串地址（core/loc.js），分屏格与快速提问小窗只收字符串。
// row 写行 id，或本页某一节的 id：行 id 必有点（'notify.sound'），节 id 不许有点，所以不会混
export interface Loc { page: string; arg?: string; tab?: string; row?: string }
// sheet：弹层，写 panels/sheets/ 里的文件名，扩展的写「家/文件名」（codex/Rename）；title 是弹层的标题，读屏也念它，必须写；width 宽版的弹层多宽（缺省 400）。带参数的页里打开时外壳自动带上本页的 arg
export type Go = Loc | { act: Ref } | { url: Ref } | { sheet: string; title: Text; arg?: string; width?: number };

/* ── 组、页、节 ── */
export interface Group {
  id: GroupId;
  title: Text;                // 空串：不画组标题
  when?: When;
  collapse?: boolean;         // 宽屏左栏平时收成一行（只有 server）
  head?: Row[];               // 组顶上不属于任何一页的行：「N 个分页尚未完成设置」
  foot?: Row[];               // 组末尾的：「添加分页」
}

export interface Page {
  id: string;                 // 'device/notify'：全站唯一，也是直达地址
  group: GroupId;
  parent?: string;            // 子页写上一级；返回、面包屑、直达补全都照它。上一级不能是带参数的页
  title: Text;
  icon?: string;
  mark?: AgentId;
  when?: When;                // 只管这一页。上一级看不见不影响它，条件要自己写全
  admin?: boolean;            // 标题旁标「管理员」
  owner?: Owner;              // 本页各行的缺省归属
  value?: Ref;                // 根页行尾的值。没搬的页可以先写上，对应的适配层还没有时留空
  attention?: Ref;            // 待处理的：数字画成件数，真只画一个点（有没看过的更新日志）。同上
  hero?: string;              // 头图：panels/heroes/ 里的文件名（扩展的写「家/文件名」），代替大标题，收到 { arg, page }。没搬的页可以先写上
  status?: Ref[];             // 标题下的状态
  tabs?: { id: string; title: Text; when?: When }[];
  arg?: { title: Ref; exists: Ref; list?: Ref };   // 带参数的页（某台设备、某条线路）：名字与「还在不在」问适配层。list：根页要逐个列出来的（插件面板），适配层回 Item[]
  sections: Section[];
  more?: Ref;                 // 运行期才知道的节，适配层回 Section[]（dimensio 没被认领的偏好）。节 id 和本页已有的相同时，行接到那一节末尾
  save?: 'form';              // 整表保存；不写就是逐项即时提交。个别节不一样时在节上写 save
  dock?: (ActionRow | LinkRow)[];   // 浮起的主动作；保存条由外壳按 save 自己画。写了 icon 的带图标、浅底（添加设备），不写的是墨底
  width?: 'wide' | 'full' | 'split';   // split：宽屏时右边留一栏，由这一页的面板自己画（usePage().aside 是它的宽，0 就是放不下）
  wet?: boolean | Ref;        // 有图的页：水面线停在页里，图画在 hero 里（从 usePage() 取 W、pad、Y）；不写的整页在岸上。看数据才定的写成引用：没有数就没有图，也就没有水
  go?: Go;                    // 只是根页上的一行，没有自己的页面：点了照它走（「本机服务器」）。写了它 sections 就是空的
  legacy?: true;              // 还没搬。旧外壳里的位置在 old.js，搬完删掉这一行
  owes?: Ref[];               // 没搬的页欠着的注册表键：搬的时候写成行，连同 legacy 一起删
}

export interface Section {
  id: string;
  title?: Text;
  tab?: string;
  when?: When;
  admin?: boolean;
  owner?: Owner;
  note?: Text;                // 整节一句提示，只用于安全、费用、没配好时怎么配
  fold?: boolean;             // 折起：高级、诊断信息
  save?: 'form' | 'now';      // 和本页不一样时才写：即时提交的页里有一节整表保存（成员的额度），或反过来（注册开关）
  acts?: Act[];               // 节标题旁的小动作：刷新用量
  rows: Row[];
}

/* ── 行 ── */
export interface RowBase {
  id: string;                 // 全站唯一，就是 data-row。直达写 'device/notify@notify.sound'
  label: Text;
  when?: When;
  owner?: Owner;
  sub?: Text | { ref: Ref };  // 标签下一行，只放状态、数字、缺了影响什么
  note?: Text;                // 这一行的安全、费用提示；整节共用的写在节上
  indent?: boolean;           // 依附上一行
  danger?: boolean;           // 危险操作，必须同时写 confirm（单测查）；点开弹层再确认的除外
  confirm?: Confirm;
  restart?: boolean;          // 改完重启服务器才生效
  palette?: false | 'go';     // 命令面板：不出 / 只能跳过来。缺省由适配层 standalone 决定
  icon?: string;              // 只给 dock 里的和往名单里加一项的用（'plus'，名单末尾的「添加」都带它）
  qa?: 'write' | 'skip';      // 拨测怎么验。不写：请求拦下来只核对；write：在一次性实例里真写；skip：重启、删除、花钱、要真机的
}
export type Confirm =
  | { title: Text; body?: Text; yes: Text; on?: unknown[] }   // on：只在改成这些值时问（如只在开启时）
  | 'ask';                                                     // 文案要现算（在跑几轮）：问适配层 ask()

export interface Option { value: string | number | boolean | null; label: Text; when?: When; art?: string | import('svelte').Component; desc?: Text; off?: Text }   // art：as: 'cards' 的缩略图，图片地址或一个组件（会动的样子）； desc：选择页里的一行说明；off：此刻选不了，写原因（先要在别处允许）
// 小动作。icon：画成图标按钮（上移、下移、刷新），label 是它的名字；不写就画成字
export interface Act { id: string; label: Text; act: Ref; icon?: string; busy?: Text; done?: Text; confirm?: Confirm; danger?: boolean; when?: When }

export interface ToggleRow extends RowBase { type: 'toggle'; bind: Ref; invert?: boolean; go?: Go; acts?: Act[] }   // go：行身点进去，开关单独点；acts：开关左边的小动作（试听）
export interface ChoiceRow extends RowBase { type: 'choice'; bind: Ref; options?: Option[]; as?: 'segment' | 'cards'; search?: boolean; preview?: Ref }   // 没写 options 就由 Cell.options 给；preview：选中即试听、试振
export interface NumberRow extends RowBase { type: 'number'; bind: Ref; min?: number; max?: number; step?: number; unit?: Text; empty?: Text; slider?: boolean; live?: boolean }   // empty：空值写什么（不限、跟随默认）；live：拖动时先生效、松手才存
export interface TextRow extends RowBase { type: 'text'; bind: Ref; placeholder?: Text; lines?: number; max?: number; secret?: boolean; picker?: 'folder' | 'program'; clear?: boolean }
export interface ActionRow extends RowBase { type: 'action'; act: Ref; value?: Ref; verb?: Text; busy?: Text; done?: Text }   // verb：行尾的动作（「发送」），做的时候写 busy（「正在发送…」），做完写 done（「已发送」）停 2.4 秒；不写 verb 的整行就是动作（删除、退出这类）
export interface LinkRow extends RowBase { type: 'link'; go: Go; value?: Ref }
export interface StatusRow extends RowBase { type: 'status'; bind: Ref; copy?: boolean; acts?: Act[] }
export interface ListRow extends RowBase { type: 'list'; items: Ref; empty?: Text; add?: Go; whole?: boolean }   // 次序就是适配层 items() 给的次序。whole：整份名单一起提交（某个成员可用的分页），一次只写一项，保存中别的项点不动；结果各画各的。confirm、restart、danger 管每一项的开关
// 引用注册表的一行：名字、选项、默认值、范围、可见条件都问适配层的 describe() 与 visible()。id 和 bind 固定为 `${from}.${key}`；
// part：值是对象时取其中一格（Studio 的 defaults 拆成四行），id 和 bind 再接 `.${part}`
export interface RegRow extends Partial<Omit<RowBase, 'id'>>, RegLook { type: 'reg'; from: RegId; key: string; part?: string }
// 注册表不管长什么样，由清单写：意思同各行的同名字段，写了的压过注册表给的。只能写换算出来的那种行有的字段（单测查）。
// 选项、上下限不在这里：那是校验规则，只归注册表
export interface RegLook extends Pick<ToggleRow, 'go'>, Pick<ChoiceRow, 'as' | 'search' | 'preview'>, Pick<NumberRow, 'step' | 'unit' | 'empty' | 'slider' | 'live'>, Pick<TextRow, 'placeholder' | 'lines' | 'picker' | 'clear'> {}
export type RegId = 'claude' | 'studio' | 'dimensio';
export interface PanelRow { type: 'panel'; id: string; panel: string; when?: When; owner?: Owner; find?: Find[]; uses?: Ref[]; own?: boolean; props?: Record<string, unknown> }   // 复杂正文。uses：面板读的键，进页时让这几个适配层取数，读取失败、旧数据由页顶统一说，面板不必再画；own：这一页的头图或面板自己说（五个分页的首页，页顶右上角是用量周期）。panel 写 panels/ 里的文件名；扩展的（ext/<家>/panels/）写「家/文件名」，几家都有同名的面板。单测查。find：面板里搜得到的条目
export interface Find { row: string; label: Text; when?: When }
export type Row = ToggleRow | ChoiceRow | NumberRow | TextRow | ActionRow | LinkRow | StatusRow | ListRow | RegRow | PanelRow;

/* ── 出现条件：全部成立才出现；求值有三种结果，真、假、还不知道（undefined）── */
export type Who = 'guest' | 'member' | 'trusted' | 'admin';       // trusted：能跑命令的身份，完全信任的成员和管理员都带；admin 不算 member
export type Controlled = 'network' | 'update' | 'members' | 'listen' | 'feedback';
export type Cond =
  | { who: Who | Who[] }
  | { on: Platform | Platform[] }
  | { touch: boolean }
  | { plugin: string }                                              // Bridge 自带功能开着（pluginOn）
  | { agent: AgentId }                                              // 这一家在他的分页列表里（createAgentList）：管理员关掉的 Claude Code、没装的扩展也算在
  | { multiUser: boolean }
  | { single: boolean }                                             // 只开一个分页、没有主页
  | { hosted: boolean }                                             // 平台托管的实例
  | { unless: Controlled }                                          // 平台接管了这一类就不出现
  | { serverHere: boolean }                                         // 桌面客户端连的就是此电脑上的服务器；网页里恒为假
  | { cap: string }                                                 // 客户端或 App 有没有这项能力，如 'desktop.updates'
  | { probe: ProbeId }                                              // 要问服务器才知道
  | { is: Ref; eq?: unknown; in?: unknown[] }                       // 另一项现在的值；只写 is 表示为真
  | { any: When[] }
  | { not: When };
export type When = Cond[];
export type Platform = 'desktop' | 'android' | 'web';
export type ProbeId = 'serverAdmin' | 'policy' | 'claudePool' | 'extensions' | 'hub' | 'collab' | 'vault' | 'serverUpdate' | 'lines';

// 要等登录信息或接口才知道的都可以是 undefined：条件算成「还不知道」，不会先画出来再撤掉。
// plugin：state.svelte.js 的 pluginOn() 没有名单时一律回真（旧服务器不下发名单）；造 Cx 的地方要分开，登录信息没到、本机也没有快照时回 undefined
export interface Cx {
  who: Who[] | undefined;
  on: Platform;
  touch: boolean;
  wide: boolean;
  multiUser: boolean | undefined;
  single: boolean;
  hosted: boolean | undefined;
  controlled: Controlled[];
  serverHere: boolean;
  plugin(id: string): boolean | undefined;
  agent(id: AgentId): boolean | undefined;
  cap(id: string): boolean;
  probe(id: ProbeId): boolean | undefined;
  read(ref: Ref, at?: At): unknown;                                  // 没有值回 undefined；取到数了、但旧服务器没给这一项时回 null，条件里按假算。由 core/when.js 的 readCell() 换算
  failed(what: Ref | ProbeId, at?: At): boolean;                     // 没有值是不是因为读取失败、又没有旧数据可用。只在 read() 或 probe() 回 undefined 时问；cellFailed() 换算
}

/* ── 适配层：一个域一份，唯一碰接口、localStorage 和客户端桥的地方 ── */
export interface At { arg?: string; item?: string }                  // arg：带参数的页是哪一个对象；item：列表里是哪一项
export interface Cell {
  value: unknown;                                                     // 最后一次确认过的值
  text?: string;                                                      // 显示用的字；不写就由外壳照 value 写（选项的名字、开启 / 关闭、数字）
  next?: unknown;                                                     // 正在写的新值，先画成空心
  state: 'ok' | 'saving' | 'waiting' | 'failed' | 'unverified';
  error?: string;
  load: 'idle' | 'loading' | 'ready' | 'failed' | 'stale';            // idle：懒加载的适配层还没进来，或还没取过数。ready 且列表为空才叫「确实为空」
  tone?: 'ok' | 'warn' | 'bad' | 'off';
  options?: Option[];
  progress?: number;                                                  // 0–1，状态行下面画一条进度（下载、校验）
  lock?: { by: Text; go?: Go };                                       // 由别处接管：画成只读一行，写明归谁管；go：给一个「前往」
  changed?: boolean;                                                  // 和默认值不同：出「已修改」与「恢复默认」
}
// 列表里的一项。mark：分页的品牌标；icon：线稿图标；face：谁的头像（没有照片就画名字的头一个字）；tags：标题后面的状态小签（使用中、待同意条款）；meters：额度条，一格一条（5 小时、本周、Fable），画的是还剩多少。
// 开关的值问 toggle 那个键，带着 item。放不下这几样的写成面板
export interface Item { id: string; title: string; sub?: string; value?: string; tone?: Cell['tone']; mark?: AgentId; icon?: string; face?: { name: string; src?: string | null }; tags?: string[]; meters?: Meter[]; toggle?: Ref; go?: Go; acts?: Act[] }
export interface Meter { label: string; value: number; text?: string; tone?: Cell['tone'] }   // value：还剩几成，0–1；text：右边的字，不写就是百分数
export interface ConfirmSpec { title: string; body?: string; yes: string; danger?: boolean }
// 注册表里一行的完整描述。type 由注册表的类型换算：bool→toggle；enum、带 options 的 int→choice；frac、int、number→number（frac 按百分比显示）；text、string→text。
// confirm：注册表标了要确认，清单里必须给出文案。owner：主机级的是 server，本机的是 device，其余 account
export interface RegSpec { type: 'toggle' | 'choice' | 'number' | 'text'; label: string; owner?: Owner; options?: Option[]; min?: number; max?: number; step?: number; unit?: string; empty?: string; lines?: number; def: unknown; confirm?: boolean }
export interface Adapter {
  id: string;
  local?: boolean | ((key: string) => boolean);                       // 只存本机：写了就算数，没有中间态。多数是本机、个别要问客户端的（登录 Windows 时打开 Bridge）写成函数
  direct?: boolean | ((key: string) => boolean);                      // 有中间态、但问的是桌面客户端或安卓 App，不经过 Bridge 服务器：服务器断线时照样能改。local 的不用写
  standalone?: boolean;                                               // 不挂设置外壳也能读写：命令面板、快速提问小窗用
  lazy?: boolean;                                                     // 只有进它自己的页才取数，别处用快照（dimensio：一取就会把它拉起来）
  ext?: AgentId;                                                      // 源码在扩展里，进它的页或搜索命中时才加载（Codex、Antigravity、dimensio、Media Studio）；没加载前由登记表代答 load: 'idle'，取不到答 'failed'。
                                                                      // 一家带好几份适配层时，id 以家名开头再接大写字母（codex、codexPool），登记表靠它知道去哪家取
  adopt?(raw: any, at: number): void;                                     // 首页的扇子已经读到的同一份回包，at 是请求发出的时刻。比手上最后一次读写都晚才收：进页第一帧就是新的额度，又不会盖掉刚改过的（账号池）
  load(force?: boolean): Promise<boolean>;                            // 取数，重复调用合并；回真表示屏幕上已是新数据
  open?(cx: Cx, at?: At): void | (() => void);                        // 页面在场时的轮询与订阅，回收尾函数。在组件初始化里调，可以用 $effect
  cell(key: string, at?: At): Cell | null | undefined;                // 响应式。null：旧服务器、旧客户端没给这一项，行不出；undefined：清单写错了键
  describe?(key: string): RegSpec | { load: 'idle' | 'failed' } | null | undefined;   // 注册表行的描述。key 和 cell() 收的一样，带 part 的是 'defaults.image'。load：注册表本身还没读到、读取失败（dimensio）；null 与 undefined 的意思同上
  visible?(key: string): boolean | undefined;                         // 注册表自己的可见条件，key 同上
  items?(key: string, at?: At): Item[];
  sections?(key: string, at?: At): Section[];
  leaves?: string[];                                                  // 改了整页就重载的键（语言）：写之前先问未保存的改动
  send?(key: string, next: unknown, at?: At): Promise<object>;        // 只发请求，不改本地值；失败要抛。本机的在这里直接写掉
  sendAll?(patch: Record<string, unknown>, at?: At): Promise<object>; // 整表保存：一次交一批，键同 send()。没有就逐项 send()
  live?(key: string, next: unknown, at?: At): void;                   // 拖动时先生效，不存（清单里写了 live 的行）
  explain?(e: unknown): string;                                       // 失败原因换成给人看的一句；不写就用服务器回的 error
  apply?(key: string, next: unknown, reply: object, at?: At): void;                    // 服务器确认后把新值写进本地。存在服务器上的都该写：不写就要等重读回来，行上的值会先跳回旧的
  reread?(key: string, at?: At): Promise<boolean>;                    // 缺省 load(true)
  same?(key: string, now: unknown, next: unknown): boolean;           // 缺省按值相等
  reset?(key: string, at?: At): Promise<object>;
  ask?(key: string, next: unknown, at?: At): ConfirmSpec | null;
  pick?(key: string, value: string): Promise<string | null>;          // 写了 picker: 'folder' 的行点「选择」：自己开选择器，回选中的；null 是没选。不写就只有桌面客户端连着本机时能选
  act?(key: string, at?: At): Promise<{ toast?: string; go?: Loc } | void>;
}

/* ── 旁边几份清单 ── */
// 旧外壳里的位置：分区名；'ext:module[/{arg}]'；'admin:<页>[/<节>]'；两端不同写 { desktop, other }；没有写 null。{arg} 换成地址里的参数
export type Old = string | null | { desktop: string | null; other: string | null };
// 旧名字 → 新位置，都写成地址。to 按次序试；都看不见时去 miss（'' 是根页）
export interface Alias { to: string | string[]; miss?: string | ((cx: Cx) => string) }
export interface ExtNav { id?: string | null; type?: string | null; section?: string | null }
