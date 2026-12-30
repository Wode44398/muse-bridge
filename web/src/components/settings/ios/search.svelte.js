// 设置的搜索（iOS 外壳，手机与宽屏都有）：按标题和关键词搜，点结果跳到那一页、那一行亮两下。
// 页面是 Svelte 片段、不是声明式数据，索引在这里另列一份：每条 { l 标题, path 所在页的标题链, stack 页面栈（根页之后）, k 那一行的 data-k, kw 关键词, titles 子页标题 }。
// 只列这个身份此刻看得见的（条件与各页一致），所以搜出来的都点得进去。
import { me, pluginOn } from '../../../lib/state.svelte.js';
import { t } from '../../../lib/i18n.js';
import { ags } from '../../../lib/agentSettings.svelte.js';
import { cs } from '../../../lib/claudeSettings.svelte.js';
import { pluginPanels, panelTitle } from '../../../lib/pluginPanels.svelte.js';
import { label as csLabel, visible } from '../../../lib/claudeSettingsView.js';
import { collabTouchIndex } from '../collab/store.svelte.js';
import { perf, perfSupported } from '../../../lib/perf/watch.svelte.js';

// 每条附带的同义词（中英混搜：「压缩」「compact」都能搜到）
const KW = {
  permissionMode: '权限 permission bypass 计划 plan', replyLanguage: '语言 language', compactFrac: '上下文 压缩 compact auto',   // i18n-ignore 搜索用的同义词，不显示
  enableWorkflows: '工作流 workflow 并行', cacheExpiry: '提示缓存 prompt cache', debugMode: '调试 debug', allowBypass: '绕过 bypass 危险',   // i18n-ignore 搜索用的同义词，不显示
  autoContinueOnLimit: '限额 额度 继续 limit', autoResumeOnRestart: '重启 续跑 restart', autoResumeOnNetwork: '断网 网络 续跑 network', keepAwake: '唤醒 睡眠 sleep awake',   // i18n-ignore 搜索用的同义词，不显示
  phoneOperatorMaxTurns: '手机操控 子 agent 轮次 phone operator max turns',   // i18n-ignore 搜索用的同义词，不显示
  attribution: '署名 co-authored', autoFixPullRequests: 'PR CI 拉取请求',   // i18n-ignore 搜索用的同义词，不显示
};

export function buildIndex(S) {
  const out = [];
  const add = (l, stack, o = {}) => { if (l) out.push({ l, stack, path: o.path || [], k: o.k || '', kw: o.kw || '', titles: o.titles || null }); };
  const cl = (key, stack, path) => { if (visible(key)) add(csLabel(key), stack, { path, k: key, kw: KW[key] || '' }); };

  add(me.kind === 'none' ? t('登录') : t('账户'), ['account'], { kw: t('登录 退出登录 修改密码 切换账号 头像 名称 用量') });

  if (S.dev.devRow) add(t('我的设备'), ['devices'], { kw: t('电脑 端口转发') });

  // —— 分页 ——
  for (const tile of S.ov.tiles) {
    const P = [tile.name];
    add(tile.name, [tile.pid], { kw: tile.id });
    if (tile.id === 'claude') {
      const root = ['ag-claude'];
      if (agentPresent('claude')) add(t('启用 {name}', { name: 'Claude Code' }), root, { path: P, k: 'enable' });
      if (ags.poolOk) {
        add(t('订阅账号池'), [...root, 'cl-pool'], { path: P, kw: t('账号 令牌 token 换号 号池 切换账号 账号池') });
        add(t('额度用尽时自动切换账号'), [...root, 'cl-pool'], { path: [...P, t('订阅账号池')], k: 'router', kw: t('换号 路由 分派') });
      }
      for (const k of ['permissionMode', 'replyLanguage', 'outputStyle', 'promptSuggestions', 'inlineVisualizations']) cl(k, root, P);
      add(t('思考动画'), root, { path: P, k: 'thinkmark' });
      add(t('输出速度'), root, { path: P, k: 'tokrate', kw: t('tok/s token 速度 吞吐 每秒 生成速度 speed throughput') });
      add(t('桌面宠物 Clawd'), root, { path: P, k: 'clawd', kw: t('宠物 螃蟹 吉祥物 小人 动画 mascot pet') });
      const chat = [...root, 'cl-chat'], cp = [...P, t('对话与工作流')];
      add(t('对话与工作流'), chat, { path: P });
      for (const k of ['enableWorkflows', 'phoneOperatorMaxTurns', 'switchModelsOnFlag', 'planClearContext', 'questionTimeout', 'cacheExpiry', 'compactFrac']) cl(k, chat, cp);
      if (cs.shell || cs.admin) add(t('子 agent 调用策略'), chat, { path: cp, k: 'dispatch', kw: t('调度 派活 子 agent') });
      const sess = [...root, 'cl-sessions'], sp = [...P, t('会话与项目')];
      add(t('会话与项目'), sess, { path: P });
      for (const k of ['newSessionPolicy', 'crossSessionInbound', 'projectAskFirst', 'projectMaxLive', 'projectDailyThreads', 'autoArchiveDays', 'quickRetention', 'followDesktopArchive']) cl(k, sess, sp);
      if (cs.shell) {
        const git = [...root, 'cl-git'], gp = [...P, t('Git 与拉取请求')];
        add(t('Git 与拉取请求'), git, { path: P, kw: 'git PR' });
        for (const k of ['branchPrefix', 'worktreeBaseRef', 'autoFixPullRequests', 'autoArchiveOnPrClose', 'attribution']) cl(k, git, gp);
      }
      const nt = [...root, 'cl-notify'], np = [...P, t('通知')];
      add(t('通知'), nt, { path: P });
      for (const k of ['notifyPermission', 'notifyQuestion', 'notifyTaskComplete', 'notifyError']) cl(k, nt, np);
      const adv = [...root, 'cl-adv'], ap = [...P, t('高级')];
      add(t('高级'), adv, { path: P });
      for (const k of ['allowBypass', 'allowAutoMode', 'allowMemberAutoMode', 'autoContinueOnLimit', 'autoResumeOnRestart', 'autoResumeOnNetwork', 'keepAwake', 'keepAwakeOnBattery', 'debugMode']) cl(k, adv, ap);
      if (cs.shell) add(t('使用 worktree'), adv, { path: ap, k: 'worktree', kw: 'worktree' });
      if (me.kind === 'admin') add(t('运行组件'), root, { path: P, k: 'harness', kw: t('版本 更新 升级 检查更新 version update runtime') });
    } else if (tile.id === 'codex' && tile.st.why !== 'install') {
      const root = ['ag-codex'];
      add(t('独立显示 Ultra 开关'), root, { path: P, k: 'splitUltra', kw: t('推理强度') + ' ' + t('自动并行处理') });
      const sub = (pid, title, items, kw = '') => {
        add(title, [...root, pid], { path: P, titles: { [pid]: title }, kw });
        for (const [l, k, keywords = ''] of items) add(l, [...root, pid], { path: [...P, title], k, kw: keywords, titles: { [pid]: title } });
      };
      for (const [l, k] of [[t('批准策略'), 'approval'], [t('沙盒设置'), 'sandbox'], [t('网页搜索'), 'websearch'], [t('推理摘要'), 'summary'], [t('完成提示音'), 'sound']]) add(l, root, { path: P, k });
      if (me.kind === 'admin') sub('cx:pool', t('ChatGPT 账号'), [[t('额度用尽时自动切换账号'), 'router']], t('账号 登录 换号 切换账号'));
      if (me.kind === 'admin') {
        sub('cx:g:defaults', t('新对话默认设置'), [[t('输出详细程度'), 'verbosity'], [t('允许网络访问'), 'network']]);
        sub('cx:g:personal', t('个性化'), [[t('基础风格和语气'), 'baseStyle'], [t('亲和力'), 'warmth'], [t('热情程度'), 'enthusiasm'], [t('标题和列表'), 'formatting'], [t('表情符号'), 'emoji', 'emoji'], [t('自定义指令'), 'instructions']]);
        sub('cx:g:memory', t('Codex 记忆'), [[t('从工具对话中生成记忆'), 'memoryTools'], [t('查看记忆'), 'memoryView']], 'memory');
        sub('cx:g:desktop', t('桌面端导入与同步'), [[t('自动同步'), 'desktopAuto'], [t('从 Codex 桌面端导入'), 'desktopImport']]);
      }
      sub('cx:g:look', t('外观'), [[t('吉祥物'), 'pet'], [t('输出时触感反馈'), 'haptics'], [t('简略信息流'), 'brief', t('工具调用 分组 折叠 工作记录')],
        [t('输入建议'), 'promptSuggestions', t('提示词 预测 下一句 Tab 补全 填入')],
        [t('本轮 Token 消耗'), 'tokenUsage', t('用量')], [t('Token 平均输出速度'), 'tokenSpeed', 'tok/s']]);
      if (me.kind === 'admin') sub('cx:g:adv', t('高级'), [[t('请求用户输入'), 'askuser'], [t('提问后等待回答'), 'askwait'], [t('目标'), 'goals'], [t('进程空闲超时'), 'idle'], [t('已归档的对话'), 'archived']], t('实验 进程'));
      if (me.kind === 'admin') add(t('运行组件'), root, { path: P, k: 'harness', kw: t('版本 更新 升级 检查更新 version update runtime') });
    } else if (tile.id === 'agy' && tile.st.why !== 'install') {
      const root = ['ag-agy'];
      for (const [l, k] of [[t('默认运行模式'), 'mode'], [t('默认项目工作空间'), 'project'], [t('界面主题'), 'theme'], [t('对话字号'), 'font']]) add(l, root, { path: P, k });
      const sub = (pid, title, items, kw = '') => {
        add(title, [...root, pid], { path: P, titles: { [pid]: title }, kw });
        for (const [l, k] of items) add(l, [...root, pid], { path: [...P, title], k, titles: { [pid]: title } });
      };
      if (me.kind === 'admin') sub('agy:pool', t('Google 账号'), [[t('额度用尽时自动切换账号'), 'router']], t('账号 号池 换号 账号池 切换账号'));
      sub('agy:g:tools', t('扩展与工具'), [[t('Bridge 工具协同'), 'bridge-tools'], [t('MCP 服务器'), 'mcp'], [t('CLI 插件'), 'plugins'], [t('附加工作目录'), 'dirs'], [t('追加系统提示词'), 'prompt']], 'MCP');
      sub('agy:g:sessions', t('会话管理'), [[t('已隐藏的会话'), 'hidden']]);
      if (me.kind === 'admin') sub('agy:g:adv', t('高级'), [[t('常驻进程'), 'daemon'], [t('调试模式'), 'debug']], t('重启 日志'));
      if (me.kind === 'admin') add(t('运行组件'), root, { path: P, k: 'harness', kw: t('版本 更新 升级 检查更新 version update runtime') });
    } else if (tile.id === 'dimensio' && tile.st.why !== 'install') {
      const root = ['ag-dimensio'];
      for (const [l, k] of [[t('默认运行档位'), 'mode'], [t('访问范围'), 'access'], [t('显示全部工作过程'), 'feed']]) add(l, root, { path: P, k });
      add(t('权限规则'), [...root, 'dm:rules'], { path: P, kw: t('总是允许 总是询问 从不允许') });
      add(t('子 agent 调用策略'), root, { path: P, k: 'dispatch' });
      add(t('工作空间'), root, { path: P, k: 'workspace' });
      if (me.kind === 'admin') add(t('运行组件'), root, { path: P, k: 'harness', kw: t('版本 更新 升级 检查更新 version update runtime') });
    }
  }

  // —— 插件、模型与接入 ——
  for (const pp of pluginPanels.list) add(panelTitle(pp), ['plg-' + pp.id], { path: [t('插件')] });
  if (S.hub.on) add(t('模型中心'), ['model-hub'], { kw: t('模型 服务 API Key 供应商 provider') });
  if (S.dev.apiRow) add(t('Agent 接入'), ['agentapi'], { kw: t('密钥 key 接入') });
  if (S.dev.hasDevices && pluginOn('connector')) {
    const P = [t('Agent 接入')];
    add(t('连接器地址'), ['agentapi'], { path: P, k: 'mc-url', kw: t('bridge 连接器 MCP claude.ai 自定义连接器 connector') });
    if (me.kind === 'admin') add(t('连接器确认方式'), ['agentapi'], { path: P, k: 'mc-confirm', kw: t('批准 免批 免确认 完全访问 默认设备 approval') });
    add(t('已授权的客户端'), ['agentapi'], { path: P, k: 'mc-grants', kw: t('授权 吊销 OAuth grants revoke') });
    add(t('手动登记的客户端'), ['agentapi'], { path: P, k: 'mc-clients', kw: t('登记 客户端编号 client_id Muse 密钥 client secret') });
    add(t('连接器调用记录'), ['agentapi'], { path: P, k: 'mc-audit', kw: t('调用 记录 日志 审计 audit log') });
  }
  // —— 协作（各协作空间里的行；条件与页面一致，见 settings/collab/store.svelte.js）——
  collabTouchIndex(add);

  // —— 这台设备 ——
  const dv = [t('此设备')];
  add(t('通用'), ['general'], { path: dv });
  add(t('语言'), ['general', 'language'], { path: [...dv, t('通用')], kw: 'language english 中文' });   // i18n-ignore 搜索用的同义词
  add(t('通知'), ['general', 'notify'], { path: [...dv, t('通用')], kw: t('提示音 振动 横幅') });
  add(t('加载原图'), ['general'], { path: [...dv, t('通用')], k: 'fullres' });
  if (perfSupported() && (pluginOn('perf-watch') || perf.on)) add(t('性能监控'), ['general'], { path: [...dv, t('通用')], kw: t('耗电 卡顿 发热') });
  add(t('外观'), ['appearance'], { path: dv, kw: t('深色 明亮 浅色 主题 dark') });
  if (!S.single) add(t('主页'), ['home'], { path: dv, kw: t('入口 排序') });
  if (!S.single && pluginOn('wallpapers')) add(t('壁纸'), ['appearance'], { path: [...dv, t('外观')], kw: t('背景 空间 景深 上传 相册 流体 参数 月尘 颗粒 光束') });
  if (me.kind !== 'none') add(t('页面权限'), ['page-grants'], { path: dv });
  if (S.dev.phoneRow) add(t('手机操控'), ['phone'], { path: dv });

  // —— 服务器 ——
  if (S.srv.shown) {
    const sv = [t('服务器')];
    if (S.srvAdmin.ok) add(t('服务器管理'), null, { path: sv, kw: t('服务状态 运行与网络 服务端 控制台 进程 日志 重启'), k: 'console:' });
    if (S.srv.membersShown) add(t('成员与额度'), ['srv-members'], { path: sv, kw: t('用户 成员 邀请码 注册 额度') });
    if (ags.policyOk && ags.multiUser) {
      const mp = [...sv, t('成员与额度')];
      add(t('邀请码注册'), ['srv-members'], { path: mp, k: 'register', kw: t('邀请码 注册') });
      for (const f of S.pol.POLICY_FIELDS) add(f.label(), ['srv-members'], { path: mp, k: 'quota:' + f.k, kw: t('额度 限额 quota') });
    }
    if (S.srv.vault) add(t('默认文件夹'), ['srv-folder'], { path: sv, kw: t('工作空间 vault 目录 文件夹 路径') });
    if (S.ext.ok) add(t('扩展'), ['extensions'], { path: sv, kw: t('技能 插件 连接器 MCP 功能扩展') });
    if (S.srvAdmin.ok) add(t('公网访问'), null, { path: sv, kw: t('隧道 tunnel 域名 公网地址 对外地址 运行与网络 服务控制'), k: 'console:control:public' });
    if (S.srvAdmin.ok) add(t('线路管理'), null, { path: sv, kw: t('线路 备用线路 公网 域名 反向代理 证书 测速 分享链接'), k: 'console:control:lines' });
  }
  if (pluginOn('feedback')) add(t('提交反馈'), null, { k: 'feedback' });
  add(t('关于'), ['about'], { kw: t('版本 更新 服务器地址 线路 公网地址 添加设备 扫码切换服务器 扫码登录 扫码连接 二维码 运行时长 后端 下载') });
  add(t('更新日志'), ['about', 'changelog'], { path: [t('关于')], kw: t('版本 更新内容 改了什么 新功能 版本历史') });
  return out;
}
const agentPresent = (id) => !!ags.agents?.agents?.some((a) => a.id === id);

export function createSearch(S) {
  let q = $state('');
  let active = $state(false);   // 手机：根页进了搜索态（大标题收起、正文换成结果）
  const hits = $derived.by(() => {
    const s = q.trim().toLowerCase();
    if (!s) return [];
    return buildIndex(S).filter((it) => (it.l + ' ' + it.path.join(' ') + ' ' + it.kw).toLowerCase().includes(s)).slice(0, 40);
  });
  function start() { active = true; }
  function end() { q = ''; active = false; }
  function go(it) {
    end();
    S.nav.jump(it);
  }
  return {
    get q() { return q; }, set q(v) { q = v; }, get active() { return active; }, get hits() { return hits; }, start, end, go,
  };
}
