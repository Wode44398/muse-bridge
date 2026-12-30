// @ts-check
// 分页 › Media Studio。它没有对话，「新对话默认」叫「创作默认」。源码在扩展里，适配层和面板经 settings/ext/studio 懒加载；这里只是清单。
// 创作默认、存储两页：管理员写的是全服务器的默认，成员写的是自己的
import { t } from '../../lib/i18n.js';
import { admin, agentCommon, agentSetup, studio as reg, usable } from './make.js';

/** 都存在服务器自己的设置文件里，拨测在一次性实例里真改 @type {typeof reg} */
const studio = (key, more) => reg(key, { qa: 'write', ...more });
/** 一个种类的默认模型。模型要真有那个服务才存得进去，拨测只核对请求 @param {string} part */
const kind = (part) => reg('defaults', { part });
/** @type {import('./types').Cond} */
const on = { agent: 'studio' };
const use = usable('studio');
/** @param {string} id @param {string} title @param {Partial<import('./types').Page>} more @returns {import('./types').Page} */
const sub = (id, title, more) => ({ id: `agents/studio/${id}`, group: 'agents', parent: 'agents/studio', title, owner: 'account', when: [on, use], sections: [], ...more });
/** 自己管媒体服务的：成员，和没有模型中心媒体服务的旧服务器 @type {import('./types').Cond} */
const own = { not: [{ is: 'studio.viaHub' }] };

/** @type {import('./types').Page[]} */
const pages = [
  { id: 'agents/studio', group: 'agents', title: 'Media Studio', mark: 'studio', hero: 'agent', owner: 'account', value: 'agents.studio', when: [on],
    sections: [
      { id: 'setup', owner: 'server', when: [admin], rows: agentSetup('studio', { page: 'shared/models' }, [{ probe: 'hub' }], t('配置媒体服务')) },
      { id: 'common', title: t('常用'), when: [use], rows: [agentCommon('studio', ['studio.defaults.image', 'studio.defaults.video', 'studio.defaults.speech', 'studio.defaults.music', 'studio.autoSave', 'studio.saveDir'])] },
      { id: 'all', when: [use], rows: [{ type: 'panel', id: 'studio.pages', panel: 'AgentPages', props: { page: 'agents/studio' } }] },
    ] },

  sub('services', t('媒体服务'), {
    sections: [
      { id: 'hub', when: [admin, { is: 'studio.viaHub' }], rows: [
        { type: 'link', id: 'studio.hub', label: t('在模型中心管理'), value: 'studio.summary', go: { page: 'shared/models' } },
      ] },
      { id: 'vertex', title: t('从 Vertex 导入'), owner: 'server', when: [admin, own, { is: 'studio.vertex' }], rows: [
        { type: 'panel', id: 'studio.vertex', panel: 'studio/Import', find: [{ row: 'studio.fromVertex', label: t('从 Vertex 导入') }] },
      ] },
      { id: 'list', title: t('我的媒体服务'), when: [own], rows: [
        { type: 'panel', id: 'studio.services', panel: 'studio/Services', uses: ['studio.services'], find: [{ row: 'studio.addService', label: t('添加服务') }] },
      ] },
      { id: 'shared', title: t('管理员共享的服务'), when: [{ is: 'studio.shared' }], rows: [
        { type: 'panel', id: 'studio.shared', panel: 'studio/Services', uses: ['studio.shared'], props: { shared: true } },
      ] },
    ] }),

  sub('new', t('创作默认'), {
    sections: [{ id: 'main', rows: [kind('image'), kind('video'), kind('speech'), kind('music')] }] }),

  sub('storage', t('存储'), {
    sections: [{ id: 'main', rows: [studio('autoSave'), studio('saveDir', { indent: true, when: [{ is: 'studio.autoSave' }], picker: 'folder', placeholder: t('工作空间根目录') })] }] }),

  sub('tools', t('工具'), { owner: 'server', admin: true, when: [on, use, admin],
    sections: [
      { id: 'agents', title: t('允许的 agent'), rows: [
        studio('claudeMedia'), studio('claudeProactive', { indent: true, when: [{ is: 'studio.claudeMedia' }] }),
        studio('dimensioMedia'), studio('codexMedia'), studio('agyMedia'), studio('apiMedia'),
      ] },
      { id: 'kinds', title: t('允许的种类'), rows: [
        studio('agentImage'),
        studio('agentVideo', { note: t('单条 1–3 分钟，按秒计费，费用最高') }), studio('agentVideoMaxRes', { indent: true, when: [{ is: 'studio.agentVideo' }] }),
        studio('agentSpeech'),
        studio('agentMusic', { note: t('单首约 1–2 分钟，按次计费') }),
      ] },
    ] }),

  sub('concurrency', t('并发与排队'), { owner: 'server', admin: true, when: [on, use, admin],
    sections: [{ id: 'main', note: t('按每个账号分别计算。达到并发上限后，新任务默认直接拒绝；调大等待队列上限后，超出的任务进入等待队列，有空位时按提交顺序开始。各种类合计不超过并发上限；要让视频不被图像占满，请单独限制图像。种类上限为 0 表示不单独限制，等待队列上限为 0 表示不排队。'), rows: [
      studio('maxActive'), studio('memberMaxActive'), studio('maxImage'), studio('maxVideo'), studio('maxSpeech'), studio('maxMusic'), studio('maxQueued'),
    ] }] }),

  sub('safety', t('安全'), { owner: 'server', admin: true, when: [on, use, admin, { is: 'studio.google' }],
    sections: [{ id: 'main', title: t('内容安全过滤'), rows: [studio('safetyHarassment'), studio('safetyHate'), studio('safetySexual'), studio('safetyDangerous')] }] }),
];
export default pages;
