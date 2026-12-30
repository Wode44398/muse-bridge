// 系统提示词页的名称表：来源、说明分段、选项。都在用的时候才取字，界面语言换了跟着走
import { t } from '../../../lib/i18n.js';

/** 四种来源。长度图、全文、各节标题用同一套花纹：官方实心、Bridge 斜纹、自定义空心、CLAUDE.md 与记忆点纹 */
export const SRCS = ['official', 'bridge', 'custom', 'local'];
/** 指着一整个来源时用的键：说明里有一段的 id 就叫 bridge，直接用来源名会撞上；说明的组同理，用 g: 开头 */
export const srcKey = (src) => 'src:' + src;
export const srcName = (k) => ({ official: t('官方'), bridge: 'Bridge', custom: t('自定义'), local: t('CLAUDE.md 与记忆') })[k];

export const GROUPS = ['base', 'tools', 'collab'];
export const groupName = (k) => ({ base: t('基础'), tools: t('工具'), collab: t('协作与插件') })[k];

export const noteName = (id) => ({
  identity: t('模型身份'), host: t('运行环境'), hostTools: t('本机文件工具'), proc: t('进程与端口'), autoMode: t('自动模式确认'), deliver: t('附件交付'),
  media: t('媒体生成'), browser: t('浏览器'), terminal: t('共享终端'), workspace: t('工作区协同'), bridge: t('Bridge 手册与操作'), device: t('操作我的电脑'), phoneFs: t('手机文件收发'), phoneControl: t('操控我的手机'),
  sessions: t('会话协作'), collab: t('跨 agent 协作'), memory: t('共用记忆'), pr: t('拉取请求'), plugins: t('插件说明'), dispatch: t('子 agent 调用策略'),
})[id] ?? id;

/** 关掉以后会差在哪里。只写看得出后果的几段，其余的看原文就明白 */
export const noteLoss = (id) => ({
  identity: t('关闭后，询问型号时可能回答有误'),
  proc: t('关闭后，按端口或进程名停止进程仍会被拦截'),
  autoMode: t('关闭后，需要确认的操作可能被安全检查拦截'),
  deliver: t('关闭后，生成的文件可能不显示为附件卡片'),
  memory: t('关闭后，记忆可能不按统一格式写入'),
  pr: t('关闭后，新建的拉取请求可能不与会话绑定'),
})[id] ?? '';

/** 这一段此刻用不上的原因 @param {{ id: string, need: string, skills?: boolean }} n @param {any} s */
export const noteWhy = (n, s) => (s.tools === 'all' ? (n.skills && !s.skills ? t('需要子 agent') : t('需要记忆')) : n.need === 'write' ? t('需要读写文件工具') : t('需要全部工具'));

/** 正文一节里提到程序名的几句 @param {string} name */
export const wordsOf = (name) => ({
  official: () => t('随 {name} 更新', { name }), tweak: () => t('未改动的部分随 {name} 更新', { name }), rewrite: () => t('内容不随 {name} 更新', { name }),
  versus: (v) => t('与 {name} {v} 对比', { name, v }), conflict: (n) => t('{name} 更新了你改过的 {n} 处', { name, n }), hint: () => t('仅影响 {name} 读到的说明，权限不变。', { name }),
});

export const BODIES = () => [{ value: 'official', label: t('官方') }, { value: 'tweak', label: t('微调') }, { value: 'rewrite', label: t('全部重写') }];
export const TOOLS = () => [{ value: 'all', label: t('全部') }, { value: 'write', label: t('读写文件') }, { value: 'read', label: t('只读文件') }, { value: 'none', label: t('无') }];
export const MDS = () => [{ value: 'all', label: t('全局与项目') }, { value: 'project', label: t('仅项目') }, { value: 'none', label: t('不带') }];
export const MEMS = () => [{ value: 'index', label: t('索引') }, { value: 'all', label: t('全文') }, { value: 'none', label: t('不带') }];

export const fileName = (p) => String(p).split(/[\\/]/).filter(Boolean).pop() || String(p);

/** 附加内容里有一段没能带上、没带全的原因：接口给的短语换成界面用语 */
export const partWhy = (x) => {
  const why = { '空': t('内容为空'), '截断': t('已截断'), '找不到': t('文件不存在'), '是文件夹': t('不支持文件夹'), '是图片': t('不支持图片'), '不是文本文件': t('非文本文件'), '文件过大': t('文件过大'), '无法读取': t('无法读取'), '相对路径': t('随项目而定') }; // i18n-ignore 键是接口给的短语
  return why[x] ?? (x ? t('超出上限，未附带') : '');
};
