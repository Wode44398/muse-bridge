// 系统提示词页里 Antigravity 这一家
import { t } from '../../../lib/i18n.js';
import { agyApi } from '../../../lib/agy/api.js';
import { agyPresets } from '../../../lib/agy/promptPresets.svelte.js';
import { SRCS, fileName, srcName } from '../../panels/prompt/labels.js';
import { createProduct } from '../../panels/prompt/product.js';

export const agyProduct = createProduct({
  id: 'agy', name: 'Antigravity', store: agyPresets,
  notes: () => ({
    custom: t('追加系统提示词'), nativeImage: t('自带生图'), extensions: t('扩展说明'), media: t('本地工具'), search: t('联网搜索'), remote: t('远程连接器'), project: t('项目记忆'),
    // 以下几段没有开关，只在全文里出现
    cwd: t('工作目录'), dirs: t('附加目录'), toolDocs: t('工具说明'), debug: t('调试说明'),
  }),
  losses: () => ({}),
  // 官方正文与型号无关：给了型号可选，选哪个全文都一样
  models: async () => ({ list: [], first: '' }),
  projects: async () => ((await agyApi.listProjects())?.projects ?? []).filter((p) => p?.path),
  more: {
    srcs: SRCS, srcName: (k) => (k === 'local' ? t('规则文件') : srcName(k)),
    // 换掉正文后技能清单与环境信息由 Bridge 补，排在 Bridge 说明之后；规则文件又在它后面，追加内容最末
    order: ['body', 'given', 'notes', 'fix', 'local', 'mine'],
    fixSrc: 'bridge', fixTip: () => t('正文已更改，技能清单与环境信息由 Bridge 附带，不可更改。'),
    mdName: (x) => (x.scope === 'user' ? t('{name}（全局）', { name: fileName(x.path) }) : fileName(x.path)),
    localTip: (s, varies) => (s?.body === 'official' ? t('由 Antigravity 自动附带。') : t('随系统提示词发送。')) + (varies.length ? t('各项目另有自己的规则文件，选择预览项目后显示。') : ''),
  },
});
