// 系统提示词页里 Codex 这一家
import { t } from '../../../lib/i18n.js';
import { codexApi } from '../../../lib/codex/api.js';
import { codexPresets } from '../../../lib/codex/promptPresets.svelte.js';
import { createProduct } from '../../panels/prompt/product.js';

export const codexProduct = createProduct({
  id: 'codex', name: 'Codex', store: codexPresets,
  notes: () => ({
    cxPermissions: t('权限与沙箱'), cxEnvironment: t('环境信息'), cxModes: t('协作模式'), cxApps: t('连接器'), cxSkills: t('技能清单'),
    // 以下几段没有开关，只在全文里出现
    cxTools: t('工具清单'), cxAgents: t('多代理说明'), cxProject: 'AGENTS.md', cxOther: t('其他说明'), legacy: t('Bridge 工具说明'),
    identity: t('运行环境与操作确认'), custom: t('自定义指令'), extensions: t('扩展说明'), visualize: t('对话内图表'), search: t('联网搜索'), project: t('项目记忆'),
  }),
  losses: () => ({
    cxPermissions: t('关闭后，可能不了解当前的权限范围'),
    cxEnvironment: t('关闭后，可能不了解当前目录与日期'),
    cxSkills: t('关闭后，不会主动使用技能'),
    identity: t('关闭后，执行操作前可能不再确认'),
  }),
  async models() {
    // 目录取不到时照样能编辑，只是预览没有型号可选
    const got = await codexApi.models().catch(() => null);
    const all = (got?.merged ?? []).filter((x) => x?.id && !x.hidden);
    return { list: all.map((x) => ({ value: x.id, label: x.displayName || x.id })), first: (all.find((x) => x.isDefault) ?? all[0])?.id ?? '' };
  },
  projects: async () => ((await codexApi.projects())?.projects ?? []).filter((p) => p?.path),
});
