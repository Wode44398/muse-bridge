import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  modelDisplayName,
  groupModels,
  extractThoughtOptions,
  extractModeOptions,
  filterSlashCommands,
  speedAliasOf,
  baseModelOf,
  modelSpeedsOf,
  agySpeedOf,
  wireModelOf,
  computeDiffLines,
  classifyToolKind,
  clippedOutput,
  stripWorkspaceCdPrefix,
  createEmptyAssistantTurn,
  applyAgyStreamEvent,
  normalizeHistoryMessages,
  isDaemonPseudoPath,
  groupSessionsByProjectAndTime,
  resolveAgyLocalLink,
} from './logic.js';
import {
  computeWorkspaceFileTarget,
  buildActivityTimeline,
  extractSessionModifiedFiles,
  formatActivityDuration,
} from './workspace-logic.js';
import {
  convertSessionUpdate,
  normalizePermissionRequest,
  normalizeElicitationRequest,
  reconstructHistoryMessages,
} from '../../../../modules/agy/server/events.mjs';

test('groupModels / extractThoughtOptions / extractModeOptions：按系列分组并随模型反映档位', () => {
  const configOptions = [
    {
      id: 'model',
      category: 'model',
      currentValue: 'gemini-4-hydrogen',
      options: [
        { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
        { value: 'gemini-helium', name: 'Gemini Helium' },
        { value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
        { value: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
        { value: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' },
        { value: 'gpt-oss-120b', name: 'GPT-OSS 120B' },
      ],
    },
    {
      id: 'thought_level',
      category: 'thought_level',
      currentValue: 'xhigh',
      options: [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
        { value: 'xhigh', name: 'XHigh' },
      ],
    },
    {
      id: 'mode',
      category: 'mode',
      currentValue: 'plan',
      options: [
        { value: 'default', name: 'Default' },
        { value: 'accept-edits', name: 'Accept edits' },
        { value: 'auto', name: 'Auto' },
        { value: 'plan', name: 'Plan' },
      ],
    },
  ];

  const grouped = groupModels(configOptions);
  assert.equal(grouped.current, 'gemini-4-hydrogen');
  assert.deepEqual(grouped.groups.map((g) => g.series), ['Gemini 4', 'Gemini 3.8', 'Claude', 'GPT-OSS']);
  assert.equal(grouped.groups[0].models.length, 3);

  const thoughts = extractThoughtOptions(configOptions);
  assert.equal(thoughts.current, 'xhigh');
  assert.deepEqual(thoughts.options.map((o) => o.id), ['low', 'medium', 'high', 'xhigh']);

  // 在线会话模型不支持思考档位时，configOptions 不含 thought_level，前端不展示伪造档位
  const noThoughtLive = extractThoughtOptions([configOptions[0], configOptions[2]], [{ id: 'low', name: 'Low' }]);
  assert.deepEqual(noThoughtLive.options, []);

  // 新对话尚未握手时，按所选模型的 efforts 动态裁剪
  const fallbackEfforts = [
    { id: 'low', name: 'Low' },
    { id: 'medium', name: 'Medium' },
    { id: 'high', name: 'High' },
    { id: 'xhigh', name: 'XHigh' },
  ];
  const fallbackModels = [
    { id: 'gemini-4-carbon', efforts: ['low', 'medium', 'high'] },
    { id: 'claude-sonnet-4-6', efforts: [] },
  ];
  assert.deepEqual(
    extractThoughtOptions([], fallbackEfforts, 'gemini-4-carbon', fallbackModels).options.map((o) => o.id),
    ['low', 'medium', 'high'],
  );
  assert.deepEqual(
    extractThoughtOptions([], fallbackEfforts, 'claude-sonnet-4-6', fallbackModels).options,
    [],
  );

  const modes = extractModeOptions(configOptions);
  assert.equal(modes.current, 'plan');
  assert.equal(modes.options.length, 5, 'agy 的四种模式 + bridge 补的完全放行');
  assert.equal(modes.options.at(-1).id, 'bypass');
});

test('groupModels：外接模型按服务分组、带服务的品牌标、排在 agy 自己的后面；名字从目录或 id 里还原', () => {
  const configOptions = [{
    id: 'model', category: 'model', currentValue: 'gemini-4-neon',
    options: [
      { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
      { value: 'byok-deepseek-flash-716577', name: 'DeepSeek-V4.1-Flash' },
      { value: 'byok-deepseek-flash-716577-off', name: 'DeepSeek-V4.1-Flash (Off)' },
      { value: 'byok-claude-opus-5-5-aaaaaa', name: 'Claude Opus 5.5' },
    ],
  }];
  const fallback = [
    { id: 'gemini-4-neon', name: 'Gemini 4 Neon', family: 'gemini', efforts: ['low', 'high'] },
    { id: 'byok-deepseek-flash-716577', name: 'DeepSeek-V4.1-Flash', family: 'byok', series: 'DeepSeek', logo: 'deepseek-color', efforts: ['low', 'high', 'max'], effortDefault: 'high' },
    { id: 'byok-deepseek-flash-716577-off', name: 'DeepSeek-V4.1-Flash (Off)', family: 'byok', series: 'DeepSeek', logo: 'deepseek-color', efforts: [] },
    { id: 'byok-kimi-k3-bbbbbb', name: 'Kimi K3', family: 'byok', series: 'Kimi', logo: 'kimi-color', efforts: [] },
  ];
  const g = groupModels(configOptions, fallback);
  // agy 手里的目录旧了：模型中心撤掉的（claude-opus 那条）不列，新加的（Kimi）补上
  assert.deepEqual(g.groups.map((x) => x.series), ['Gemini 4', 'DeepSeek', 'Kimi']);
  assert.ok(!g.flat.some((m) => m.id === 'byok-claude-opus-5-5-aaaaaa'));
  const ds = g.groups.find((x) => x.series === 'DeepSeek');
  assert.equal(ds.logo, 'deepseek-color');
  assert.deepEqual(ds.models.map((m) => m.id), ['byok-deepseek-flash-716577', 'byok-deepseek-flash-716577-off']);
  assert.equal(g.flat.find((m) => m.id === 'byok-deepseek-flash-716577').logo, 'deepseek-color');
  // 没在 agy 目录里的外接模型：档位按它自己的（max 不在 agy 的档位表里也列）、默认档用服务端给的
  const th = extractThoughtOptions(configOptions, [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], 'byok-deepseek-flash-716577', fallback);
  assert.deepEqual(th.options.map((o) => o.id), ['low', 'high', 'max']);
  assert.equal(th.current, 'high');
  // 只有服务端清单、还没有 agy 目录时：没给服务名的外接模型自成一组，不按 id 里的 claude 字样混进 agy 自己的 Claude 系列
  const g2 = groupModels([], [{ id: 'byok-claude-opus-5-5-aaaaaa', name: 'Claude Opus 5.5', family: 'byok' }]);
  assert.deepEqual(g2.groups.map((x) => x.series), ['外接模型']);
  assert.equal(modelDisplayName('byok-deepseek-flash-716577-high', g.flat), 'DeepSeek-V4.1-Flash');
  assert.equal(modelDisplayName('byok-qwen3.8-flash-abcdef', []), 'qwen3.8-flash');
});

test('groupModels：本机模型（12-04）带上 local / loaded，菜单据此写「已加载 / 用时加载」；云端的不带', () => {
  const g = groupModels([], [
    { id: 'byok-qwen-a-111111', name: 'Qwen A', family: 'byok', series: '本机模型', local: true, loaded: true, efforts: [] },
    { id: 'byok-qwen-b-222222', name: 'Qwen B', family: 'byok', series: '本机模型', local: true, loaded: false, efforts: [] },
    { id: 'byok-kimi-k3-bbbbbb', name: 'Kimi K3', family: 'byok', series: 'Kimi', efforts: [] },
  ]);
  const by = (id) => g.flat.find((m) => m.id === id);
  assert.equal(by('byok-qwen-a-111111').local, true);
  assert.equal(by('byok-qwen-a-111111').loaded, true);
  assert.equal(by('byok-qwen-b-222222').loaded, false);
  assert.equal('local' in by('byok-kimi-k3-bbbbbb'), false);
});

test('速度档（12-12）：别名不进菜单、读回来换回本体；想要的档按型号的 speeds 往下就近；发送换成生效档的别名', () => {
  const fallback = [
    { id: 'gemini-4-neon', name: 'Gemini 4 Neon', family: 'gemini', efforts: ['low', 'high'] },
    { id: 'byok-gpt-6.2-sol-aaaaaa', name: 'GPT-6.2 Sol', family: 'byok', series: 'OpenAI', efforts: ['low', 'high'], effortDefault: 'high',
      speeds: ['fast', 'ultrafast'], speedIds: { fast: 'byok-gpt-6.2-sol-111111', ultrafast: 'byok-gpt-6.2-sol-222222' } },
    { id: 'byok-gpt-6.2-sol-aaaaaa-none', name: 'GPT-6.2 Sol (None)', family: 'byok', series: 'OpenAI', efforts: [],
      speeds: ['fast', 'ultrafast'], speedIds: { fast: 'byok-gpt-6.2-sol-111111-none', ultrafast: 'byok-gpt-6.2-sol-222222-none' } },
    { id: 'byok-gpt-6.3-astra-bbbbbb', name: 'GPT-6.3 Astra', family: 'byok', series: 'OpenAI', efforts: [],
      speeds: ['fast'], speedIds: { fast: 'byok-gpt-6.3-astra-333333' } },
    { id: 'byok-deep-cccccc', name: 'Deep', family: 'byok', series: 'DeepSeek', efforts: [] },
  ];
  // agy 的模型选项里有别名（排进了列表），会话正跑在 Ultrafast 的别名上
  const configOptions = [
    { id: 'model', category: 'model', currentValue: 'byok-gpt-6.2-sol-222222',
      options: [
        { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
        { value: 'byok-gpt-6.2-sol-aaaaaa', name: 'GPT-6.2 Sol' },
        { value: 'byok-gpt-6.2-sol-111111', name: 'GPT-6.2 Sol' },
        { value: 'byok-gpt-6.2-sol-222222', name: 'GPT-6.2 Sol' },
        { value: 'byok-gpt-6.2-sol-aaaaaa-none', name: 'GPT-6.2 Sol (None)' },
        { value: 'byok-gpt-6.2-sol-111111-none', name: 'GPT-6.2 Sol (None)' },
      ] },
    { id: 'thought_level', category: 'thought_level', currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
  ];
  const g = groupModels(configOptions, fallback);
  assert.ok(!g.flat.some((m) => /-(111111|222222|333333)/.test(m.id)), '别名不出现在菜单里');
  assert.equal(g.flat.filter((m) => m.name === 'GPT-6.2 Sol').length, 1);
  assert.equal(g.current, 'byok-gpt-6.2-sol-aaaaaa', '当前模型显示本体');
  // 会话在别名上、界面选的是本体：思考档照样读会话的，不当成「刚换了模型」
  const th = extractThoughtOptions(configOptions, [], 'byok-gpt-6.2-sol-aaaaaa', fallback);
  assert.equal(th.current, 'low');

  assert.deepEqual(speedAliasOf('byok-gpt-6.2-sol-111111-none', fallback), { base: 'byok-gpt-6.2-sol-aaaaaa-none', speed: 'fast' });
  assert.equal(speedAliasOf('byok-gpt-6.2-sol-aaaaaa', fallback), null);
  assert.equal(speedAliasOf('gemini-4-neon', fallback), null);
  assert.equal(baseModelOf('byok-gpt-6.3-astra-333333', fallback), 'byok-gpt-6.3-astra-bbbbbb');
  assert.equal(baseModelOf('gemini-4-neon', fallback), 'gemini-4-neon');
  assert.deepEqual(modelSpeedsOf('byok-gpt-6.2-sol-222222', fallback), ['fast', 'ultrafast'], '别名也查得到本体的档');
  assert.deepEqual(modelSpeedsOf('byok-deep-cccccc', fallback), []);

  // 想要 Ultrafast：6.2 Sol 生效 Ultrafast，6.3 Astra 只有 Fast → Fast，没有速度档的 → Standard（记住的档不清）
  assert.equal(agySpeedOf('byok-gpt-6.2-sol-aaaaaa', 'ultrafast', fallback), 'ultrafast');
  assert.equal(agySpeedOf('byok-gpt-6.3-astra-bbbbbb', 'ultrafast', fallback), 'fast');
  assert.equal(agySpeedOf('byok-deep-cccccc', 'ultrafast', fallback), 'standard');
  assert.equal(agySpeedOf('gemini-4-neon', 'fast', fallback), 'standard');

  assert.equal(wireModelOf('byok-gpt-6.2-sol-aaaaaa', 'ultrafast', fallback), 'byok-gpt-6.2-sol-222222');
  assert.equal(wireModelOf('byok-gpt-6.2-sol-aaaaaa-none', 'fast', fallback), 'byok-gpt-6.2-sol-111111-none');
  assert.equal(wireModelOf('byok-gpt-6.3-astra-bbbbbb', 'ultrafast', fallback), 'byok-gpt-6.3-astra-333333');
  assert.equal(wireModelOf('byok-gpt-6.2-sol-222222', 'standard', fallback), 'byok-gpt-6.2-sol-aaaaaa', '回到 Standard 发本体');
  assert.equal(wireModelOf('byok-deep-cccccc', 'fast', fallback), 'byok-deep-cccccc');
  assert.equal(wireModelOf('gemini-4-neon', 'ultrafast', fallback), 'gemini-4-neon');
  assert.equal(wireModelOf('byok-gpt-6.2-sol-aaaaaa', 'ultrafast', []), 'byok-gpt-6.2-sol-aaaaaa', '清单还没到：按本体发');
});

test('filterSlashCommands：仅在首行斜杠词前缀激活，支持前缀优先与描述匹配', () => {
  const cmds = [
    { name: 'plan', description: '先做详细规划' },
    { name: 'compact', description: '压缩上下文窗口' },
    { name: 'goal', description: '长任务持续达成目标' },
  ];

  assert.equal(filterSlashCommands(cmds, '普通文本').length, 0);
  assert.equal(filterSlashCommands(cmds, '/plan 后面已经有空格参数').length, 0);
  assert.equal(filterSlashCommands(cmds, '/').length, 3);
  assert.deepEqual(filterSlashCommands(cmds, '/co').map((c) => c.name), ['compact']);
  assert.deepEqual(filterSlashCommands(cmds, '/上下文').map((c) => c.name), ['compact']);
});

test('computeDiffLines：准确计算增删行号与统计', () => {
  const oldText = 'const a = 1;\nconst b = 2;\nreturn a + b;\n';
  const newText = 'const a = 1;\nconst b = 20;\nconst c = 3;\nreturn a + b + c;\n';

  const diff = computeDiffLines(oldText, newText);
  assert.equal(diff.added, 3);
  assert.equal(diff.removed, 2);
  assert.equal(diff.truncated, false);
  assert.equal(diff.lines[0].type, 'ctx');
  assert.equal(diff.lines[0].oldNo, 1);
  assert.equal(diff.lines[0].newNo, 1);
});

test('applyAgyStreamEvent 与 attach 重放：交错合并思考/工具/正文并正确还原审批与提问状态', () => {
  const turn = createEmptyAssistantTurn();
  applyAgyStreamEvent(turn, { type: 'thinking', text: '先读配置' });
  applyAgyStreamEvent(turn, { type: 'tool', toolCallId: 'c1', name: 'read_file', kind: 'read', status: 'in_progress', locations: ['C:\\repo\\a.js'] });
  applyAgyStreamEvent(turn, { type: 'permission', requestId: '1', sessionId: 's1', toolCallId: 'c1', title: 'Read a.js', options: [{ optionId: 'allow', name: 'Allow' }] });

  assert.equal(turn.permissions[0].status, 'pending');

  // 模拟断线后 /api/agy/attach 从头重放整轮缓冲：先清空半截状态，再重放包含已审批完成的事件序列
  applyAgyStreamEvent(turn, { type: 'attach', sessionId: 's1' });
  assert.equal(turn.blocks.length, 0);
  assert.equal(turn.permissions.length, 0);

  applyAgyStreamEvent(turn, { type: 'thinking', text: '先读配置' });
  applyAgyStreamEvent(turn, { type: 'tool', toolCallId: 'c1', name: 'read_file', kind: 'read', status: 'in_progress', locations: ['C:\\repo\\a.js'] });
  applyAgyStreamEvent(turn, { type: 'permission', requestId: '1', sessionId: 's1', toolCallId: 'c1', title: 'Read a.js', options: [{ optionId: 'allow', name: 'Allow' }] });
  applyAgyStreamEvent(turn, { type: 'permission-resolved', requestId: '1', outcome: 'selected', optionId: 'allow' });
  applyAgyStreamEvent(turn, { type: 'tool-update', toolCallId: 'c1', status: 'completed' });
  applyAgyStreamEvent(turn, { type: 'question', requestId: '2', sessionId: 's1', message: '选环境', fields: [{ name: 'env', kind: 'select', options: [] }] });
  applyAgyStreamEvent(turn, { type: 'question-resolved', requestId: '2', action: 'accept', content: { env: 'prod' } });
  applyAgyStreamEvent(turn, { type: 'text', text: '已完成' });
  applyAgyStreamEvent(turn, { type: 'text', text: '检查。' });
  applyAgyStreamEvent(turn, { type: 'done', result: '已完成检查。' });

  assert.equal(turn.status, 'done');
  assert.equal(turn.md, '已完成检查。');
  assert.deepEqual(turn.blocks.map((b) => b.type), ['thinking', 'tool', 'text']);
  assert.equal(turn.toolsById.c1.status, 'completed');
  assert.equal(turn.permissions[0].status, 'resolved');
  assert.equal(turn.permissions[0].selectedOptionId, 'allow');
  assert.equal(turn.questions[0].status, 'answered');
  assert.deepEqual(turn.questions[0].answer, { env: 'prod' });

  // 子代理透传的权限申请保留 subagent 来源信息，且不往主会话步骤流里插入假工具行
  const subTurn = createEmptyAssistantTurn();
  applyAgyStreamEvent(subTurn, {
    type: 'permission',
    requestId: 'sub-1',
    sessionId: 's1',
    sourceSessionId: 'sub-conv-1',
    subagent: { id: 'sub-conv-1', role: 'M1 Worker', depth: 2 },
    toolCall: { toolCallId: 'sub_cmd_1', name: 'run_command', kind: 'execute', title: 'python fetch.py', args: { CommandLine: 'python fetch.py', BypassSandbox: true } },
    options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
  });
  assert.equal(subTurn.blocks.length, 0, '子代理权限不应往主会话步骤流插假工具行');
  assert.equal(subTurn.permissions.length, 1);
  assert.equal(subTurn.permissions[0].subagent?.role, 'M1 Worker');
  assert.equal(subTurn.permissions[0].bypassSandbox, true);
});

test('normalizeHistoryMessages / groupSessionsByProjectAndTime / resolveAgyLocalLink', () => {
  const msgs = normalizeHistoryMessages([
    { role: 'user', text: '你好', images: [] },
    { role: 'assistant', thinking: '思考中', text: '你好！', tools: [{ toolCallId: 't1', name: 'run_command', kind: 'execute', status: 'completed', command: 'npm test', exitCode: 0 }] },
  ], 'sid-1');
  assert.equal(msgs.length, 2);
  assert.deepEqual(msgs[1].blocks.map((b) => b.type), ['thinking', 'tool', 'text']);

  const now = new Date('2026-11-17T15:00:00Z').getTime();
  const grouped = groupSessionsByProjectAndTime([
    { sessionId: 's1', projectId: 'p1', cwd: 'C:\\a', title: '今日改造', updatedMs: now - 3600_000 },
    { sessionId: 's2', projectId: 'p1', cwd: 'C:\\a', title: '昨日调研', updatedMs: now - 30 * 3600_000 },
    { sessionId: 's3', projectId: 'p2', cwd: 'C:\\b', title: '上周归档', updatedMs: now - 5 * 86400_000 },
  ], [
    { id: 'p1', name: 'cb-agy', path: 'C:\\a' },
    { id: 'p2', name: 'vault', path: 'C:\\b' },
  ], '', now);

  assert.equal(grouped.total, 3);
  assert.equal(grouped.byProject.length, 2);
  assert.equal(grouped.byProject[0].name, 'cb-agy');
  assert.equal(grouped.byTime.length, 3);

  assert.equal(resolveAgyLocalLink('file:///C:/Users/you/out.md#L10-L20', 'C:\\Users\\you'), 'C:/Users/you/out.md');
  assert.equal(resolveAgyLocalLink('./docs/plan.md', 'C:\\repo'), 'C:\\repo\\docs\\plan.md');
  assert.equal(resolveAgyLocalLink('https://example.com/a.md', 'C:\\repo'), null);
});

test('真实 ACP 帧经服务端 events.mjs 转给前端 logic.js：工具合并、diff、命令输出、权限详情与历史回放严丝合缝', () => {
  const sid = '4205a4ed-e368-4bb8-989c-0752fd89a56a';
  const turn = createEmptyAssistantTurn({ sessionId: sid });

  const rawFrames = [
    { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '先修改配置文件。' } },
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_edit_1',
      name: 'edit_file',
      status: 'in_progress',
      kind: 'edit',
      title: 'File C:\\repo\\sample-edit.txt',
      locations: [{ path: 'C:\\repo\\sample-edit.txt' }],
      rawInput: { Path: 'C:\\repo\\sample-edit.txt', Target: 'OLD_VALUE', Replacement: 'NEW_VALUE' },
    },
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_edit_1',
      name: 'edit_file',
      status: 'completed',
      kind: 'edit',
      title: 'File /C:/repo/sample-edit.txt',
      locations: [{ path: '/C:/repo/sample-edit.txt' }],
      content: [{
        type: 'diff',
        path: '/C:/repo/sample-edit.txt',
        oldText: 'config_key = OLD_VALUE\nkeep = 1\n',
        newText: 'config_key = NEW_VALUE\nkeep = 1\n',
      }],
    },
    {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_cmd_2',
      name: 'run_command',
      status: 'in_progress',
      kind: 'execute',
      title: 'echo acp-probe-ok',
      rawInput: { CommandLine: 'echo acp-probe-ok', WaitMsBeforeAsync: 5000, toolSummary: 'Run echo command' },
    },
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_cmd_2',
      name: 'run_command',
      status: 'pending',
      kind: 'execute',
      title: 'echo acp-probe-ok',
      rawInput: { CommandLine: 'echo acp-probe-ok', WaitMsBeforeAsync: 5000, toolSummary: 'Run echo command' },
    },
  ];

  for (const u of rawFrames) {
    for (const ev of convertSessionUpdate(sid, u, 'win32')) {
      applyAgyStreamEvent(turn, ev);
    }
  }

  const toolBlocks = turn.blocks.filter((b) => b.type === 'tool');
  assert.equal(toolBlocks.length, 2);
  const editTool = turn.toolsById.call_edit_1;
  assert.equal(editTool.status, 'completed');
  assert.equal(editTool.kind, 'edit');
  assert.equal(editTool.locations[0].path, 'C:\\repo\\sample-edit.txt');
  assert.equal(editTool.diffs.length, 1);
  assert.equal(editTool.diffs[0].path, 'C:\\repo\\sample-edit.txt');
  const editMeta = classifyToolKind(editTool);
  assert.equal(editMeta.category, 'edit');
  assert.equal(editMeta.summary, 'repo/sample-edit.txt');

  const permEvt = normalizePermissionRequest('1', {
    sessionId: sid,
    toolCall: {
      sessionUpdate: 'tool_call',
      toolCallId: 'call_cmd_2',
      name: 'run_command',
      status: 'pending',
      kind: 'execute',
      title: 'echo acp-probe-ok',
      rawInput: { CommandLine: 'echo acp-probe-ok', toolSummary: 'Run echo command', BypassSandbox: true },
    },
    options: [
      { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
      { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
    ],
  }, 'win32');
  applyAgyStreamEvent(turn, permEvt);

  assert.equal(turn.permissions.length, 1);
  assert.equal(turn.permissions[0].toolName, 'run_command');
  assert.equal(turn.permissions[0].kind, 'execute');
  assert.equal(turn.permissions[0].command, 'echo acp-probe-ok');
  assert.equal(turn.permissions[0].summary, 'Run echo command');
  assert.equal(turn.permissions[0].bypassSandbox, true);

  const qEvt = normalizeElicitationRequest('2', {
    sessionId: sid,
    mode: 'form',
    message: '请选择部署环境',
    requestedSchema: {
      type: 'object',
      required: ['env'],
      properties: {
        env: { type: 'string', title: '环境', enum: ['dev', 'prod'] },
      },
    },
  });
  applyAgyStreamEvent(turn, qEvt);
  assert.equal(turn.questions.length, 1);
  assert.equal(turn.questions[0].fields[0].key, 'env');
  assert.equal(turn.questions[0].fields[0].kind, 'single');

  applyAgyStreamEvent(turn, { type: 'permission-resolved', requestId: '1', outcome: 'selected', optionId: 'allow' });
  for (const ev of convertSessionUpdate(sid, {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call_cmd_2',
    name: 'run_command',
    status: 'completed',
    kind: 'execute',
    title: 'echo acp-probe-ok',
    rawInput: { CommandLine: 'echo acp-probe-ok' },
    rawOutput: { output: 'acp-probe-ok\r\n', exit_code: 0 },
  }, 'win32')) {
    applyAgyStreamEvent(turn, ev);
  }

  const cmdTool = turn.toolsById.call_cmd_2;
  assert.equal(cmdTool.status, 'completed');
  assert.equal(cmdTool.command, 'echo acp-probe-ok');
  assert.equal(cmdTool.exitCode, 0);
  assert.match(cmdTool.output, /acp-probe-ok/);
  assert.equal(classifyToolKind(cmdTool).summary, 'echo acp-probe-ok');

  const replay = reconstructHistoryMessages([
    { params: { update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '修改并测试' } } } },
    ...rawFrames.slice(0, 3).map((u) => ({ params: { update: u } })),
    { params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '已完成修改。' } } } },
  ], 'win32');
  const hist = normalizeHistoryMessages(replay.messages, sid);
  assert.equal(hist.length, 2);
  assert.deepEqual(hist[1].blocks.map((b) => b.type), ['thinking', 'tool', 'text']);
  assert.equal(hist[1].toolsById.call_edit_1.status, 'completed');
  assert.equal(hist[1].toolsById.call_edit_1.diffs.length, 1);
});

test('daemon-cwd 伪路径与未归属会话归入底部默认折叠的「其他」分组', () => {
  assert.equal(isDaemonPseudoPath('C:\\Users\\you\\Temp\\x\\agy\\daemon-cwd'), true);
  assert.equal(isDaemonPseudoPath('/tmp/agy/daemon-cwd/'), true);
  assert.equal(isDaemonPseudoPath('C:\\Users\\you\\AppData\\Local\\Temp\\agy-fix1-verify-Hx3\\daemon-cwd'), true);
  assert.equal(isDaemonPseudoPath('C:\\proj\\daemon-cwd-notes'), false);
  assert.equal(isDaemonPseudoPath('C:\\Users\\you\\cb-agy'), false);

  const now = new Date('2026-11-17T18:00:00Z').getTime();
  const grouped = groupSessionsByProjectAndTime([
    { sessionId: 'u1', cwd: 'C:\\Temp\\old\\agy\\daemon-cwd', projectName: 'daemon-cwd', title: '游离对话 1', updatedMs: now },
    { sessionId: 'u2', cwd: '', title: '游离对话 2', updatedMs: now - 1000 },
    { sessionId: 'p1-s1', projectId: 'p1', cwd: 'C:\\cb-agy', title: '项目对话', updatedMs: now - 60_000 },
  ], [
    { id: 'p1', name: 'cb-agy', path: 'C:\\cb-agy' },
  ], '', now);

  assert.equal(grouped.byProject.length, 2);
  assert.equal(grouped.byProject[0].name, 'cb-agy');
  assert.equal(grouped.byProject[0].defaultCollapsed, false);
  assert.equal(grouped.byProject[0].timeGroups.length, 1);

  const otherGrp = grouped.byProject[1];
  assert.equal(otherGrp.key, '__other__');
  assert.equal(otherGrp.name, '其他');
  assert.equal(otherGrp.unassigned, true);
  assert.equal(otherGrp.defaultCollapsed, true);
  assert.equal(otherGrp.count, 2);
});

test('停止轮次与侧边工作区逻辑：取消工具区分于失败、活动时间线聚合、非 git 变更汇总与文件路径定位', () => {
  const turn = createEmptyAssistantTurn({ startedAt: 1000 });
  applyAgyStreamEvent(turn, {
    type: 'tool',
    at: 1100,
    tool: {
      toolCallId: 't-edit',
      name: 'edit_file',
      kind: 'edit',
      status: 'in_progress',
      locations: [{ path: 'C:\\repo\\src\\app.js' }],
    },
  });
  applyAgyStreamEvent(turn, {
    type: 'tool-update',
    at: 1450,
    tool: {
      toolCallId: 't-edit',
      name: 'edit_file',
      kind: 'edit',
      status: 'completed',
      diffs: [{ path: 'C:\\repo\\src\\app.js', oldText: 'let v = 1;\n', newText: 'let v = 2;\n' }],
    },
  });
  applyAgyStreamEvent(turn, {
    type: 'tool',
    at: 1500,
    tool: {
      toolCallId: 't-cmd',
      name: 'run_command',
      kind: 'execute',
      status: 'in_progress',
      command: 'npm run slow-job',
    },
  });
  applyAgyStreamEvent(turn, { type: 'interrupted', at: 2100, result: '半截说明' });

  assert.equal(turn.status, 'interrupted');
  assert.equal(turn.toolsById['t-edit'].status, 'completed');
  assert.equal(turn.toolsById['t-edit'].durationMs, 350);
  assert.equal(turn.toolsById['t-cmd'].status, 'cancelled');
  assert.equal(turn.toolsById['t-cmd'].durationMs, 600);

  const turn2 = createEmptyAssistantTurn({ status: 'done' });
  applyAgyStreamEvent(turn2, {
    type: 'tool',
    at: 3000,
    tool: {
      toolCallId: 't-edit-2',
      name: 'edit_file',
      kind: 'edit',
      status: 'completed',
      diffs: [{ path: 'C:\\repo\\src\\app.js', oldText: 'let v = 2;\n', newText: 'const v = 3;\nexport default v;\n' }],
    },
  });

  const messages = [
    { role: 'user', text: '改一下' },
    turn,
    { role: 'user', text: '再改一下' },
    turn2,
  ];

  const timeline = buildActivityTimeline(messages);
  assert.equal(timeline.counts.total, 3);
  assert.equal(timeline.counts.edit, 2);
  assert.equal(timeline.counts.execute, 1);
  assert.equal(timeline.items[1].status, 'cancelled');
  assert.equal(formatActivityDuration(timeline.items[0].durationMs), '350ms');

  const mod = extractSessionModifiedFiles(messages, 'C:\\repo');
  assert.equal(mod.files.length, 1);
  assert.equal(mod.files[0].path, 'src/app.js');
  assert.equal(mod.files[0].editCount, 2);
  assert.equal(mod.files[0].added, 2);
  assert.equal(mod.files[0].removed, 1);

  const targetInWs = computeWorkspaceFileTarget('C:\\repo\\src\\utils\\helper.js', 'C:\\repo');
  assert.equal(targetInWs.ws, 'C:\\repo');
  assert.equal(targetInWs.rel, 'src/utils');
  assert.equal(targetInWs.fileName, 'helper.js');

  const targetOutWs = computeWorkspaceFileTarget('D:\\external\\notes.md', 'C:\\repo', { openFile: true });
  assert.equal(targetOutWs.ws, 'D:\\external');
  assert.equal(targetOutWs.rel, '');
  assert.equal(targetOutWs.open, 'notes.md');

  const normHist = normalizeHistoryMessages([
    { role: 'user', text: 'test' },
    { role: 'assistant', status: 'interrupted', text: '', tools: [{ toolCallId: 'x1', name: 'run_command', kind: 'execute', status: 'in_progress' }] },
  ], 's-hist');
  assert.equal(normHist[1].status, 'interrupted');
  assert.equal(normHist[1].toolsById.x1.status, 'cancelled');
});

test('modelDisplayName 与 Bridge MCP 工具分类：统一展示友好名且不把 ui_view 误判为本地读文件', () => {
  assert.equal(modelDisplayName('claude-sonnet-4-6', []), 'Claude Sonnet 4.6');
  assert.equal(modelDisplayName('claude-opus-4-6', [], { short: true }), 'Claude Opus 4.6');
  assert.equal(modelDisplayName('gemini-4-carbon', [{ id: 'gemini-4-carbon', name: 'Gemini 4 Carbon' }]), 'Gemini 4 Carbon');
  assert.equal(modelDisplayName('gpt-oss-120b', []), 'GPT-OSS 120B');

  const imgMeta = classifyToolKind({ name: 'mcp__bridge__media_image', args: { prompt: '水墨江南小桥' } });
  assert.equal(imgMeta.icon, 'extension');
  assert.equal(imgMeta.verb, '生成图片');
  assert.equal(imgMeta.summary, '水墨江南小桥');

  // bridge 自己的名字（mcp_bridge_*）走细分文案并带 bridge 标记（审批卡据此不露工具代号）；别的写法仍走通用那一支
  const uiMeta = classifyToolKind({ name: 'mcp_bridge_ui_view', args: {} });
  assert.equal(uiMeta.verb, '查看当前界面');
  assert.equal(uiMeta.bridge, 'ui_view');
  assert.equal(uiMeta.category, 'other');
  assert.equal(classifyToolKind({ name: 'bridge:ui_view', args: {} }).verb, '界面协同');

  const phoneMeta = classifyToolKind({ name: 'bridge:phone_list', args: { path: '@r1/Photos' } });
  assert.equal(phoneMeta.icon, 'extension');
  assert.equal(phoneMeta.verb, '手机文件');
  assert.equal(phoneMeta.summary, '@r1/Photos');
});

test('bridge 工具的审批文案：看得清要动什么、落在哪（终端重启、操作电脑、电脑与手机文件、bridge 操作）', () => {
  const k = (name, args) => classifyToolKind({ name: 'mcp_bridge_' + name, args });
  // 终端：重启不再叫「查看」，只读动作也有一句人话
  const restart = k('terminal', { action: 'restart' });
  assert.equal(restart.verb, '重启共享终端');
  assert.ok(restart.detail && restart.note);
  assert.equal(restart.group, '重启共享终端');
  assert.equal(k('terminal', { action: 'read' }).detail, '读取终端内容');
  assert.equal(k('terminal', { action: 'read' }).group, '查看共享终端');
  assert.equal(k('terminal', { action: 'run', command: 'npm test' }).detail, 'npm test');
  // 操作电脑：输入了什么、启动了什么、批量几步
  assert.match(k('device_act', { action: 'type', text: 'hello' }).detail, /hello/);
  assert.match(k('device_act', { action: 'launch', file: 'notepad.exe', args: ['a.txt'] }).detail, /notepad\.exe a\.txt/);
  assert.match(k('device_act', { action: 'key', keys: 'Ctrl+S' }).detail, /Ctrl\+S/);
  const batch = k('device_act', { action: 'batch', actions: [{ action: 'click', ref: 3 }, { action: 'type', text: 'x' }] });
  assert.match(batch.detail, /2/);
  assert.match(batch.detail, /#3/);
  // 电脑文件：读、写、删各是各的；分类仍是 other（不数进「本会话改了几个文件」）
  const del = k('device_files', { action: 'delete', path: 'C:/x', recursive: true });
  assert.equal(del.verb, '删除电脑文件');
  assert.equal(del.category, 'other');
  assert.match(del.detail, /C:\/x/);
  assert.equal(k('device_files', { action: 'read', path: 'C:/x' }).verb, '读取电脑文件');
  assert.equal(k('device_files', { action: 'write', path: 'C:/x' }).verb, '写入电脑文件');
  assert.match(k('device_files', { action: 'push', from: 'out.zip', path: 'D:/in.zip' }).summary, /out\.zip → D:\/in\.zip/);
  // 在电脑上执行：说明句写明是用户的电脑
  const sh = k('device_shell', { command: 'dir' });
  assert.equal(sh.category, 'execute');
  assert.match(sh.note, /你的电脑/);
  // 手机文件：删除看得出是删除
  assert.equal(k('phone_delete', { path: '@r1/a.mp4' }).verb, '删除手机文件');
  assert.equal(k('phone_delete', { path: '@r1/a.mp4' }).bridge, 'phone_delete');
  assert.equal(k('phone_list', {}).summary, '');
  // 合并工具（服务端 catalog.mjs）：文案照 action 对应的原工具来
  assert.equal(k('phone_files', { action: 'delete', path: '@r1/a.mp4' }).verb, '删除手机文件');
  assert.match(k('phone_files', { action: 'delete', path: '@r1/a.mp4' }).note, /无法撤销/);
  assert.equal(k('pr', { action: 'set_auto_merge', enabled: true }).verb, '开启自动合并');
  assert.equal(k('pr', { action: 'status' }).verb, '查看拉取请求');
  assert.equal(k('project_memory', { action: 'write', name: 'a.md' }).verb, '写入项目记忆');
  assert.equal(k('media', { action: 'image', prompt: '江南' }).verb, '生成图片');
  assert.equal(k('media', { action: 'models', kind: 'video' }).verb, '查询媒体模型');
  assert.equal(k('ui', { action: 'open', page: 'settings' }).verb, '跳转到');
  assert.equal(k('sessions', { action: 'start', title: '跑评测' }).verb, '新建 Claude 会话');
  // 派给别家：按入参 agent 写（缺省 Claude，文案同原来）
  assert.equal(k('sessions', { action: 'start', agent: 'codex', title: '跑评测' }).verb, '新建 Codex 会话');
  assert.equal(k('sessions', { action: 'start', agent: 'agy', title: '跑评测' }).verb, '新建 Antigravity 会话');
  assert.match(k('sessions', { action: 'start', agent: 'dimensio', title: 'x' }).note, /dimensio 分页/);
  assert.equal(k('sessions', { action: 'start', agent: 'gemini', title: 'x' }).verb, '新建 Claude 会话', '认不出的当 Claude');
  assert.equal(k('sessions', { action: 'read', to: 'sub' }).verb, '读取会话汇报');
  // bridge 操作：审批卡那一行带参数
  assert.match(k('call', { op: 'routines.create', args: { name: '晨报' } }).detail, /routines\.create .*晨报/);
  assert.equal(k('call', { op: 'routines.list' }).summary, 'routines.list');
  // 媒体：没有 prompt 时不拿工具代号凑数
  assert.equal(k('media_image', {}).summary, '');
  assert.equal(k('media_image', { prompt: '水墨' }).verb, '生成图片');
});

test('第 6 期验收修复：审批结论合并进工具卡、命令去 Set-Location 前缀、同名项目消歧与前 5 组折叠', () => {
  const ws = 'C:\\Users\\you\\my-project';
  assert.equal(
    stripWorkspaceCdPrefix('Set-Location "C:\\Users\\you\\my-project"; node app.js --verify', ws),
    'node app.js --verify'
  );
  assert.equal(
    stripWorkspaceCdPrefix('cd /d "c:/users/you/my-project/" && npm test', ws),
    'npm test'
  );
  assert.equal(
    stripWorkspaceCdPrefix('cd packages/client && npm run build', ws),
    'cd packages/client && npm run build',
    '切换到子目录的命令不应被误剥离'
  );

  const turn = createEmptyAssistantTurn();
  applyAgyStreamEvent(turn, {
    type: 'tool',
    tool: {
      toolCallId: 'call_node_1',
      name: 'run_command',
      kind: 'execute',
      status: 'pending',
      command: 'Set-Location "C:\\Users\\you\\my-project"; node app.js',
    },
  });
  applyAgyStreamEvent(turn, {
    type: 'permission',
    requestId: 'perm-1',
    sessionId: 's-1',
    toolCall: {
      toolCallId: 'call_node_1',
      name: 'run_command',
      kind: 'execute',
      command: 'Set-Location "C:\\Users\\you\\my-project"; node app.js',
    },
    options: [
      { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
      { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
    ],
  });
  assert.equal(turn.permissions.filter((p) => p.status === 'pending').length, 1);

  applyAgyStreamEvent(turn, {
    type: 'permission-resolved',
    requestId: 'perm-1',
    toolCallId: 'call_node_1',
    outcome: 'selected',
    optionId: 'allow',
  });
  assert.equal(turn.permissions.filter((p) => p.status === 'pending').length, 0, '批准后待确认审批卡立即收起');
  assert.equal(turn.toolsById.call_node_1.approvalState, 'allowed', '批准结论合并到同一 toolCallId 的工具卡');
  assert.equal(turn.toolsById.call_node_1.command, 'Set-Location "C:\\Users\\you\\my-project"; node app.js', '展开详情保留完整原始命令');
  const execMeta = classifyToolKind(turn.toolsById.call_node_1, { sessionCwd: ws });
  assert.equal(execMeta.summary, 'node app.js', '工具卡标题去掉 Set-Location 前缀');

  const act = buildActivityTimeline([turn], ws);
  assert.equal(act.items[0].summary, 'node app.js');
  assert.equal(act.items[1].entryType, 'tool');
  assert.equal(act.items[1].targetId, 'call_node_1');

  const replayed = normalizeHistoryMessages([
    { role: 'user', text: '验证' },
    { role: 'assistant', status: 'done', text: '完成', tools: [{ toolCallId: 'call_node_1', name: 'run_command', kind: 'execute', status: 'completed', approvalState: 'allowed', command: 'node app.js' }] },
  ], 's-1');
  assert.equal(replayed[1].toolsById.call_node_1.approvalState, 'allowed');

  const manySessions = [
    { sessionId: 'c-vault', cwd: 'D:\\Notes', updatedMs: 9000, title: 'Vault 会话' },
    { sessionId: 'c-icloud', cwd: 'C:\\Users\\you\\iCloudDrive\\iCloud~md~obsidian\\Claude', updatedMs: 8900, title: 'iCloud 笔记会话' },
    { sessionId: 'p-3', cwd: 'E:\\Work\\alpha', updatedMs: 8800, title: 'Alpha' },
    { sessionId: 'p-4', cwd: 'E:\\Work\\beta', updatedMs: 8700, title: 'Beta' },
    { sessionId: 'p-5', cwd: 'E:\\Work\\gamma', updatedMs: 8600, title: 'Gamma' },
    { sessionId: 'p-6', cwd: 'E:\\Scratch\\study-1', updatedMs: 8500, title: '一次性调研 1' },
    { sessionId: 'p-7', cwd: 'E:\\Scratch\\study-2', updatedMs: 8400, title: '深入排查关键字XYZ' },
  ];
  const grouped = groupSessionsByProjectAndTime(manySessions, [], '', 10_000);
  assert.equal(grouped.primaryProjects.length, 5);
  assert.equal(grouped.moreProjects.length, 2);
  assert.equal(grouped.primaryProjects[0].displayName, 'Claude · Vault');
  assert.equal(grouped.primaryProjects[0].parentHint, 'Vault');
  assert.equal(grouped.primaryProjects[1].displayName, 'Claude · iCloudDrive');
  assert.equal(grouped.primaryProjects[1].parentHint, 'iCloudDrive');
  assert.equal(grouped.moreProjects[0].defaultCollapsed, true);

  const searched = groupSessionsByProjectAndTime(manySessions, [], '关键字XYZ', 10_000);
  assert.equal(searched.total, 1);
  assert.equal(searched.byProject[0].name, 'study-2');
});

test('模型描述去冗余：选择器不带副标题注释', () => {
  // 模型、思考档位与运行模式选择器一律不带副标题注释；effort 严格显示小写调用原名
  const grouped = groupModels([
    {
      id: 'model',
      category: 'model',
      currentValue: 'gemini-4-carbon',
      options: [
        { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
        { value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', description: 'Experimental' },
      ],
    },
  ]);
  assert.equal(grouped.flat[0].description, '');
  assert.equal(grouped.flat[1].description, '');

  const thoughts = extractThoughtOptions([
    {
      id: 'thought_level',
      category: 'thought_level',
      currentValue: 'medium',
      options: [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
        { value: 'xhigh', name: 'XHigh' },
      ],
    },
  ]);
  assert.deepEqual(thoughts.options.map((o) => o.name), ['low', 'medium', 'high', 'xhigh']);

  const modes = extractModeOptions([
    {
      id: 'mode',
      category: 'mode',
      currentValue: 'default',
      options: [
        { value: 'default', name: 'Default', description: 'Ask first' },
        { value: 'accept-edits', name: 'Accept edits', description: 'Auto edit' },
        { value: 'auto', name: 'Auto', description: 'Auto run' },
        { value: 'plan', name: 'Plan', description: 'Plan first' },
      ],
    },
  ]);
  assert.deepEqual(modes.options.map((m) => m.name), ['默认', '接受编辑', '自动', '计划', '完全放行']);
  assert.ok(modes.options.every((m) => m.description === ''));
});

test('bridge 工具识别只认工具名：命令里带 mcp_bridge_* 字样不会被显示成 bridge 工具（审批卡用的就是这一行）', async () => {
  const { bridgeToolOf } = await import('./logic.js');
  assert.equal(bridgeToolOf({ name: 'mcp_bridge_browser', title: 'Run mcp_bridge_browser' }), 'browser');
  assert.equal(bridgeToolOf({ name: '', title: 'Run mcp_bridge_manual' }), 'manual');   // 没有工具名的旧记录：标题得整个就是这一句
  assert.equal(bridgeToolOf({ name: 'run_command', kind: 'execute', title: 'echo mcp_bridge_browser' }), '');
  assert.equal(bridgeToolOf({ name: '', kind: 'execute', title: 'Run mcp_bridge_browser', command: 'Run mcp_bridge_browser' }), '');
  assert.equal(bridgeToolOf({ name: '', title: 'echo x; Run mcp_bridge_manual' }), '');
  const cmd = classifyToolKind({ name: 'run_command', kind: 'execute', title: 'echo mcp_bridge_browser', args: { CommandLine: 'echo mcp_bridge_browser' } });
  assert.equal(cmd.category, 'execute');
  assert.notEqual(cmd.verb, '操作浏览器');
  assert.equal(classifyToolKind({ name: 'mcp_bridge_media_models', args: { kind: 'image' } }).verb, '查询媒体模型');
});

test('步骤汇总里 bridge 工具各归各类：操作浏览器不算网络检索，查手册 / 读绘图规范不算读取文件', async () => {
  const { summarizeSteps } = await import('./step-summary.js');
  const tool = (id, name, args = {}, extra = {}) => ({ blk: { type: 'tool' }, tool: { toolCallId: id, name, args, status: 'completed', ...extra } });
  const s = summarizeSteps([
    tool('1', 'mcp_bridge_browser', { action: 'navigate', url: 'https://example.com' }),
    tool('2', 'mcp_bridge_browser', { action: 'screenshot' }),
    tool('3', 'mcp_bridge_manual', { q: 'routines.create' }),
    tool('4', 'mcp_bridge_visualize_read_me', {}),
    tool('5', 'mcp_bridge_terminal', { action: 'run', command: 'echo hi' }),
    tool('6', 'mcp_bridge_terminal', { action: 'read' }),
    tool('7', 'read_file', { Path: 'C:/x/a.txt' }, { kind: 'read' }),
  ]);
  assert.deepEqual(s.pieces.map((p) => p.text), ['操作浏览器 2 次', '查阅 Bridge 手册', '读取绘图规范', '已执行 1 条命令', '查看共享终端', '已读取 1 个文件']);
});

test('agy 多代理与后台任务原生工具分类：invoke_subagent / send_message / swarm / run_workflow / schedule', () => {
  const sub = classifyToolKind({
    name: 'invoke_subagent',
    args: { TypeName: 'self', Role: 'Codebase Researcher', Prompt: '检查 modules/agy 路由' },
  });
  assert.equal(sub.icon, 'smart_toy');
  assert.equal(sub.verb, '启动子代理');
  assert.match(sub.summary, /Codebase Researcher/);

  const img = classifyToolKind({
    name: 'invoke_subagent',
    args: { TypeName: 'image-generator', Role: 'Painter', Prompt: '水墨山水' },
  });
  assert.equal(img.icon, 'image');
  assert.equal(img.verb, '生成图片');

  assert.equal(classifyToolKind({ name: 'define_subagent', args: { Name: 'reviewer' } }).verb, '定义子代理');
  assert.equal(classifyToolKind({ name: 'send_message', args: { Recipient: 'c-1', Message: '继续下一步' } }).verb, '向子代理发送消息');
  assert.equal(classifyToolKind({ name: 'manage_subagents', args: { Action: 'list' } }).verb, '查看子代理状态');
  assert.equal(classifyToolKind({ name: 'manage_subagents', args: { Action: 'kill', ConversationIds: ['c-1'] } }).verb, '停止子代理');
  assert.equal(classifyToolKind({ name: 'run_workflow', args: { Description: '并行审计' } }).verb, '运行工作流');
  const swAdd = classifyToolKind({ name: 'swarm', args: { action: 'add', name: 'worker-1' } });
  assert.equal(swAdd.verb, '多代理协作');
  assert.match(swAdd.summary, /添加成员.*worker-1/);
  const swTitle = classifyToolKind({ name: 'swarm', args: { action: 'title', title: '重构支付' } });
  assert.equal(swTitle.verb, '多代理协作');
  assert.match(swTitle.summary, /重构支付/);
  const swPost = classifyToolKind({ name: 'post_message', args: { channel: 'ui', text: '@frontend 请核对配色' } });
  assert.equal(swPost.verb, '发布协作消息');
  assert.match(swPost.summary, /#ui/);
  const swRead = classifyToolKind({ name: 'read_board', args: { since: 4 } });
  assert.equal(swRead.verb, '读取协作消息板');
  assert.match(swRead.summary, /#4/);
  assert.equal(classifyToolKind({ name: 'swarm_wait', args: { since: 7 } }).verb, '等待协作动态');
  assert.equal(classifyToolKind({ name: 'schedule', args: { Prompt: '检查进度' } }).verb, '定时任务');
  assert.equal(classifyToolKind({ name: 'manage_task', args: { Action: 'list' } }).verb, '管理后台任务');
});

test('parseAgyModelAndEffort：准确拆出真实 agy 转录中的基础模型名与思考强度', async () => {
  const { parseAgyModelAndEffort } = await import('./catalog.js');
  assert.deepEqual(parseAgyModelAndEffort('gemini-4-hydrogen-tiered-high'), {
    raw: 'gemini-4-hydrogen-tiered-high',
    modelId: 'gemini-4-hydrogen',
    modelName: 'Gemini 4 Hydrogen',
    effort: 'high',
  });
  assert.deepEqual(parseAgyModelAndEffort('gemini-4-neon-xhigh'), {
    raw: 'gemini-4-neon-xhigh',
    modelId: 'gemini-4-neon',
    modelName: 'Gemini 4 Neon',
    effort: 'xhigh',
  });
  assert.deepEqual(parseAgyModelAndEffort('gemini-helium-tiered-high'), {
    raw: 'gemini-helium-tiered-high',
    modelId: 'gemini-helium',
    modelName: 'Gemini Helium',
    effort: 'high',
  });
  assert.deepEqual(parseAgyModelAndEffort('gemini-3.8-flash-medium'), {
    raw: 'gemini-3.8-flash-medium',
    modelId: 'gemini-3.8-flash',
    modelName: 'Gemini 3.8 Flash',
    effort: 'medium',
  });
  assert.deepEqual(parseAgyModelAndEffort('claude-sonnet-4-6'), {
    raw: 'claude-sonnet-4-6',
    modelId: 'claude-sonnet-4-6',
    modelName: 'Claude Sonnet 4.6',
    effort: '',
  });
});

test('normalizeHistoryMessages：用户历史图片支持服务端路径与 base64，并与文本前缀附件按路径去重', () => {
  const msgs = normalizeHistoryMessages([
    {
      role: 'user',
      text: '本轮附加文件路径：\n- C:\\up\\1795000000001-report.pdf\n- C:\\brain\\s1\\.user_uploaded\\a.jpg\n\n帮我看图和文档',
      images: [
        { path: 'C:\\brain\\s1\\.user_uploaded\\a.jpg', name: '设计稿.jpg', mimeType: 'image/jpeg', size: 2048 },
        { mimeType: 'image/png', data: 'AAAA' },
        { mimeType: 'image/png', data: '' },
      ],
    },
  ], 's1');

  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].text, '帮我看图和文档');
  assert.equal(msgs[0].atts.length, 3, '丢弃空 data 条目并按路径去重');
  assert.deepEqual(msgs[0].atts[0], {
    path: 'C:\\brain\\s1\\.user_uploaded\\a.jpg',
    name: '设计稿.jpg',
    kind: 'image',
    mime: 'image/jpeg',
    size: 2048,
    url: '',
  });
  assert.deepEqual(msgs[0].atts[1], {
    name: 'image-2.png',
    kind: 'image',
    mime: 'image/png',
    url: 'data:image/png;base64,AAAA',
  });
  assert.equal(msgs[0].atts[2].name, 'report.pdf');

  // 原图与前缀路径大小写/斜杠不同，或原图缺失退回 .user_uploaded 并带 origPath 时，均不得重复展示
  const deduped = normalizeHistoryMessages([
    {
      role: 'user',
      text: '本轮附加文件路径：\n- C:\\up\\1795000000001-shot.png\n- C:\\up\\1795000000002-gone.png\n- C:\\up\\1795000000003-doc.pdf\n\n核对',
      images: [
        { path: 'c:/up/1795000000001-shot.png', name: 'shot.png', mimeType: 'image/png', size: 100 },
        { path: 'C:\\brain\\s1\\.user_uploaded\\uploaded_media_1.jpg', origPath: 'C:\\up\\1795000000002-gone.png', name: 'gone.png', mimeType: 'image/jpeg', size: 80 },
      ],
    },
  ], 's1');
  assert.equal(deduped[0].text, '核对');
  assert.deepEqual(deduped[0].atts.map((a) => a.name), ['shot.png', 'gone.png', 'doc.pdf']);
});

test('中途插话：会话协作转来的留下 relay 与 source；用户自己插的话形状不变', () => {
  const turn = createEmptyAssistantTurn({ sessionId: 's' });
  applyAgyStreamEvent(turn, { type: 'steer', id: 'u1', text: '再改一下', atts: [] });
  assert.deepEqual({ ...turn.blocks[0] }, { type: 'steer', id: 'u1', text: '再改一下', atts: [] });
  const source = { agent: 'codex', sessionId: 'cx-1', title: '跑测试', name: 'tests', relation: 'child', callId: 'call_12345678', kind: 'report' };
  applyAgyStreamEvent(turn, { type: 'steer', id: 'u2', text: '（这条由 bridge 自动转来，不是用户本人发的。）…', atts: [], relay: true, source });
  assert.equal(turn.blocks[1].relay, true);
  assert.deepEqual(turn.blocks[1].source, source);
  applyAgyStreamEvent(turn, { type: 'steer', id: 'u3', text: 'x', relay: true });
  assert.equal(turn.blocks[2].source, null, '没带来源时界面从信封里读');
});

test('spawnTargetOf：只有开成了的 start_session 合进派出卡；在跑、失败、发消息、认不出目标的仍是步骤行', async () => {
  const { spawnTargetOf } = await import('./logic.js');
  const start = (extra = {}) => ({ name: 'mcp_bridge_sessions', status: 'completed', args: { action: 'start', agent: 'codex', title: '审查接口契约', prompt: '只审不改' }, output: '已在 Codex 开了会话「审查接口契约」（id: cx-42），回报会自动转回这里。', ...extra });
  assert.deepEqual(spawnTargetOf(start()), { agent: 'codex', sessionId: 'cx-42', title: '审查接口契约' });
  // 旧的单独工具名、缺省是 Claude
  assert.deepEqual(spawnTargetOf({ name: 'mcp_bridge_start_session', status: 'completed', args: { title: '写文案' }, output: 'id: c-7' }), { agent: 'claude', sessionId: 'c-7', title: '写文案' });
  assert.equal(spawnTargetOf(start({ status: 'in_progress', output: '' })), null, '还在跑');
  assert.equal(spawnTargetOf(start({ status: 'failed' })), null, '失败');
  assert.equal(spawnTargetOf(start({ args: { action: 'send', to: 'cx-42', message: 'hi' } })), null, '发消息不算');
  assert.equal(spawnTargetOf({ name: 'run_command', kind: 'execute', status: 'completed', command: 'echo id: x' }), null);
  // 历史里没有结果：按父子关系找标题对得上的子会话；找不到就不算开成（仍是步骤行）
  const links = [{ id: 'cx-42', agent: 'codex', parent: 'agy-1', parentAgent: 'agy', title: '审查接口契约' }];
  assert.deepEqual(spawnTargetOf(start({ output: '' }), { sid: 'agy-1', links }), { agent: 'codex', sessionId: 'cx-42', title: '审查接口契约' });
  assert.equal(spawnTargetOf(start({ output: '' }), { sid: 'agy-1', links: [] }), null);
  // 结果里只有调用号（会话还没开出来）
  assert.equal(spawnTargetOf(start({ output: '已派出 id: call_0a1b2c3d' }), { sid: 'agy-1', links: [] }), null);
});

test('spawnTargetOf：服务端回「没有开 / 没能开」不算（里面的 id 是项目）；taken 里认走的会话不再认', async () => {
  const { spawnTargetOf } = await import('./logic.js');
  const tool = (output, extra = {}) => ({ name: 'mcp_bridge_sessions', status: 'completed', args: { action: 'start', agent: 'codex', title: '审查' }, output, ...extra });
  assert.equal(spawnTargetOf(tool('没有开：这个文件夹不在项目里（id: proj-1）')), null);
  assert.equal(spawnTargetOf(tool('没能开 Codex 会话：额度用完了')), null);
  assert.equal(spawnTargetOf(tool('id: cx-1', { status: 'error' })), null, '工具行出错');
  const links = [
    { id: 'cx-2', agent: 'codex', parent: 'agy-1', parentAgent: 'agy', title: '审查', at: 2 },
    { id: 'cx-1', agent: 'codex', parent: 'agy-1', parentAgent: 'agy', title: '审查', at: 1 },
  ];
  assert.equal(spawnTargetOf(tool(''), { sid: 'agy-1', links, taken: new Set() }).sessionId, 'cx-1', '取最早的那条');
  assert.equal(spawnTargetOf(tool(''), { sid: 'agy-1', links, taken: new Set(['cx-1']) }).sessionId, 'cx-2');
  assert.equal(spawnTargetOf(tool(''), { sid: 'agy-1', links, taken: new Set(['cx-1', 'cx-2']) }), null);
});

// —— 派出卡的取数：真跑逻辑（哪些步骤并进卡、哪些留在步骤里、步骤数怎么变）——
const sessTool = (tid, { title = '审查', status = 'completed', output = '', action = 'start' } = {}) => ({
  type: 'tool', toolCallId: tid,
  tool: { toolCallId: tid, name: 'mcp_bridge_sessions', status, args: { action, agent: 'codex', title }, output },
});
const readTool = (tid) => ({ type: 'tool', toolCallId: tid, tool: { toolCallId: tid, name: 'read_file', kind: 'read', status: 'completed', args: {} } });
const asMsg = (blocks) => ({ role: 'assistant', blocks, toolsById: Object.fromEntries(blocks.filter((b) => b.type === 'tool').map((b) => [b.toolCallId, b.tool])) });
// Message.svelte 的分段：连续的思考 / 工具并成一个步骤段，正文单独一段（这里只留这两种）
const segsOf = (blocks) => {
  const out = [];
  blocks.forEach((blk, bi) => {
    if (blk.type === 'text') { out.push({ kind: 'text', key: 't' + bi }); return; }
    const last = out[out.length - 1];
    if (last && last.kind === 'steps') last.items.push({ bi, blk });
    else out.push({ kind: 'steps', key: 's' + bi, items: [{ bi, blk }] });
  });
  return out;
};

test('spawnPlan：整条会话照先后逐个认——前面消息里认走的会话，后面同标题的调用不再认到；在跑 / 失败 / 没开成 / 发消息的不认', async () => {
  const { spawnPlan } = await import('./logic.js');
  const links = [
    { id: 'cx-1', agent: 'codex', parent: 'agy-1', parentAgent: 'agy', title: '审查', at: 1 },
    { id: 'cx-2', agent: 'codex', parent: 'agy-1', parentAgent: 'agy', title: '审查', at: 2 },
  ];
  const messages = [
    { role: 'user', text: '开两个审查' },
    asMsg([sessTool('t1'), readTool('r1'), sessTool('t2', { status: 'failed' })]),
    { role: 'user', text: '再开一个' },
    asMsg([sessTool('t3'), sessTool('t4', { status: 'in_progress' }), sessTool('t5', { action: 'send' }), sessTool('t6', { output: '没有开：（id: p-1）' }), sessTool('t7')]),
  ];
  const plan = spawnPlan(messages, { sid: 'agy-1', links });
  assert.deepEqual([...plan.entries()].map(([k, v]) => [k, v.sessionId]), [['1:t1', 'cx-1'], ['3:t3', 'cx-2']], 't7 同标题，两条都被认走了就不认');
  assert.deepEqual([...spawnPlan(messages, { sid: 'agy-1', links, upTo: 1 }).keys()], ['1:t1'], 'upTo 之后的不看');
  // 结果里写着 id 的直接认，也算认走——后面按标题找的不会再认到它
  const withId = [asMsg([sessTool('a', { output: '已开（id: cx-1）' }), sessTool('b')])];
  assert.deepEqual([...spawnPlan(withId, { sid: 'agy-1', links }).values()].map((v) => v.sessionId), ['cx-1', 'cx-2']);
});

test('pullSpawns：开成了的拿出步骤段合成一张派出卡，挂在第一个所在那一段之后；没开成的留在步骤里，步骤数跟着少；拿空的段不留', async () => {
  const { spawnPlan, pullSpawns } = await import('./logic.js');
  const links = [{ id: 'cx-1', agent: 'codex', parent: 'agy-1', parentAgent: 'agy', title: '审查', at: 1 }];
  const blocks = [
    { type: 'thinking', text: '想' }, sessTool('t1'), readTool('r1'), sessTool('t2', { status: 'failed', title: '别的' }),
    { type: 'text', text: '派好了' },
    sessTool('t3', { output: 'id: cx-9' }),
    { type: 'text', text: '又派了一个' },
  ];
  const msgs = [asMsg(blocks)];
  const plan = spawnPlan(msgs, { sid: 'agy-1', links });
  const { segments, rows } = pullSpawns(segsOf(blocks), (blk) => plan.get('0:' + blk.toolCallId) || null);
  assert.deepEqual(rows.map((r) => r.sessionId), ['cx-1', 'cx-9']);
  assert.deepEqual(segments.map((s) => (s.kind === 'steps' ? `steps:${s.items.length}` : s.kind)), ['steps:3', 'out', 'text', 'text'],
    '第一段 4 步剩 3 步（思考、读文件、没开成的那次），卡在它后面；只有 t3 的那一段拿空了不留');
  assert.deepEqual(segments[0].items.map((it) => it.bi), [0, 2, 3]);
  assert.equal(segments[0].key, 's0', '段的键不变');
  // 一个都没开成：原样返回（同一个数组），没有卡
  const none = segsOf([readTool('r'), sessTool('x', { status: 'in_progress' })]);
  const same = pullSpawns(none, () => null);
  assert.equal(same.segments, none);
  assert.deepEqual(same.rows, []);
});

test('agyTitleAllowed：agy 自己起的名只写到没改过名、不是被派活开出来的会话上；这一行还没有时看父子关系', async () => {
  const { agyTitleAllowed } = await import('./logic.js');
  const links = [{ id: 'a-2', agent: 'agy', parent: 'c-1', parentAgent: 'claude', title: '核对首页计数' }, { id: 'cx-1', agent: 'codex', parent: 'a-9', parentAgent: 'agy' }];
  assert.equal(agyTitleAllowed({ title: 'Untitled' }, 'a-1', links), true);
  assert.equal(agyTitleAllowed(null, 'a-1', links), true, '不在列表里、也不是被派活开出来的');
  assert.equal(agyTitleAllowed({ customTitle: '我改的' }, 'a-1', links), false);
  assert.equal(agyTitleAllowed({ familyTitle: '核对首页计数' }, 'a-2', []), false);
  assert.equal(agyTitleAllowed(null, 'a-2', links), false, '还不在列表里，但父子关系里它是被派活开出来的');
  assert.equal(agyTitleAllowed({ title: '核对首页计数' }, 'a-2', links), false, '在跑表插的占位行不带 familyTitle');
  assert.equal(agyTitleAllowed(null, 'cx-1', links), true, '别家的子会话不算');
});

test('clippedOutput：省略处写明少了多少；没省略、已清空、不带位置的原样给', () => {
  const output = 'head\n\n…\n\ntail';
  assert.equal(clippedOutput({ output, clipped: { output: 1008, at: 4 } }), 'head\n\n…… 已省略中间 1000 个字符 ……\n\ntail');
  assert.equal(clippedOutput({ output }), output, '输出里自带的省略号不是记号');
  assert.equal(clippedOutput({ output, clipped: { args: true } }), output);
  assert.equal(clippedOutput({ output: '', clipped: { output: 1008, at: 4 } }), '');
  assert.equal(clippedOutput(null), '');
});

test('审批事件：userOnly 卡带上说明与插件名、普通卡不带；直接拒绝的把原因记到工具卡上', () => {
  const turn = createEmptyAssistantTurn();
  const base = { type: 'permission', sessionId: 's1', options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] };
  applyAgyStreamEvent(turn, { ...base, requestId: '1', toolCall: { toolCallId: 'a', name: 'run_command' }, userOnly: true, note: '本人过目', by: 'guard' });
  applyAgyStreamEvent(turn, { ...base, requestId: '2', toolCall: { toolCallId: 'b', name: 'run_command' } });
  assert.deepEqual(turn.permissions.map((p) => [p.userOnly, p.note, p.by]), [[true, '本人过目', 'guard'], [false, '', '']]);

  const t2 = createEmptyAssistantTurn();
  applyAgyStreamEvent(t2, { type: 'tool', tool: { toolCallId: 'c', name: 'run_command', status: 'pending' } });
  applyAgyStreamEvent(t2, { type: 'permission-resolved', requestId: '9', toolCallId: 'c', outcome: 'selected', optionId: 'deny', auto: true });
  assert.equal(t2.toolsById.c.approvalState, null, '自动应答不挂标记');
  applyAgyStreamEvent(t2, { type: 'permission-resolved', requestId: '9', toolCallId: 'c', outcome: 'selected', optionId: 'deny', auto: true, reason: '无法执行' });
  assert.deepEqual([t2.toolsById.c.approvalState, t2.toolsById.c.approvalNote], ['denied', '无法执行']);
});
