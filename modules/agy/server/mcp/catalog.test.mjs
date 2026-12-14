// catalog.mjs：工具清单的体量估算、同族合并、按份额让出（纯函数，不起服务）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  agyDeclUnits, stripSchemaNoise, compactAgyTool, mergeFamilies, expandFamilyCall, memberToolName, familyOfMember, fitBridgeShare, AGY_TOOL_FAMILIES, COMPACT_DESC_MAX,
} from './catalog.mjs';

const tool = (name, props = {}, description = name) => ({ name, description, inputSchema: { type: 'object', properties: props } });
// 体量约为 n 的假工具（说明用 ASCII 凑）
const sized = (name, n) => tool(name, {}, 'x'.repeat(Math.max(0, Math.round(((n - 110) / 1.31 - 12) * 4))));

test('体量估算按 11-24 那份 agy 记录标定：小工具约 190、固定开销约 110', () => {
  // ui_view 原样（agy 记的是 186）
  const uiView = { name: 'ui_view', description: '查看用户当前打开的 Bridge 客户端界面状态（所在分页、打开的文件面板路径、正在预览的文件、前台可见性与手机设备句柄）。', inputSchema: { properties: {}, type: 'object' } };
  const u = agyDeclUnits(uiView);
  assert.ok(u >= 170 && u <= 200, String(u));
  assert.ok(Math.abs(agyDeclUnits(sized('t', 2000)) - 2000) < 10);
});

test('同族合并：一个工具按 action 分派，参数取并集，原顺序位置不变；action 换回原工具名', () => {
  const tools = [
    tool('browser', { url: { type: 'string' } }),
    tool('pr_status'),
    tool('pr_bind', { url: { type: 'string', description: 'PR 链接' } }),
    tool('workspace'),
    tool('pr_set_auto_merge', { enabled: { type: 'boolean' }, url: { type: 'string' }, merge_method: { type: 'string', enum: ['squash'] } }),
  ];
  const out = mergeFamilies(tools);
  assert.deepEqual(out.map((t) => t.name), ['browser', 'pr', 'workspace']);
  const pr = out[1];
  assert.deepEqual(pr.inputSchema.properties.action.enum, ['status', 'bind', 'set_auto_merge']);   // 只列在场的成员
  assert.deepEqual(Object.keys(pr.inputSchema.properties), ['action', 'url', 'enabled', 'merge_method']);
  assert.equal(pr.inputSchema.properties.url.description, 'PR 链接');   // 同名参数取第一个成员的
  assert.deepEqual(pr.inputSchema.required, ['action']);
  assert.deepEqual(pr._members.map((m) => m.name), ['pr_status', 'pr_bind', 'pr_set_auto_merge']);

  assert.deepEqual(expandFamilyCall('pr', { action: 'set_auto_merge', enabled: true }), { family: AGY_TOOL_FAMILIES[0], member: 'pr_set_auto_merge', args: { enabled: true } });
  assert.equal(expandFamilyCall('pr', { action: 'nuke' }).member, '');
  assert.equal(expandFamilyCall('browser', { action: 'navigate' }), null);
  assert.equal(memberToolName('phone_files', { action: 'DELETE' }), 'phone_delete');
  assert.equal(memberToolName('phone_files', { action: 'pull' }), 'phone_files');   // 不认识的 action：按合并名判（偏保守）
  assert.equal(memberToolName('phone_control', { action: 'screen' }), 'phone_control');
  assert.equal(memberToolName('media', { action: 'image' }), 'media_image');
  assert.equal(memberToolName('ui', { action: 'open' }), 'ui_open');
  assert.equal(memberToolName('sessions', { action: 'start' }), 'start_session');
  assert.equal(memberToolName('sessions', { action: 'list' }), 'list_sessions');
  assert.equal(memberToolName('sessions', { action: 'bogus' }), 'sessions');
  assert.equal(familyOfMember('project_memory_write')?.name, 'project_memory');
  assert.equal(familyOfMember('start_session')?.name, 'sessions');
  assert.equal(familyOfMember('media_video')?.name, 'media');
  assert.equal(familyOfMember('ui_toast')?.name, 'ui');
  assert.equal(familyOfMember('phone_control'), null, 'phone_control 不在手机文件那一族里');

  // 异名成员族（sessions）：枚举是短动作名，执行时换回原工具名
  const sessMerged = mergeFamilies([
    tool('start_session', { title: { type: 'string' }, prompt: { type: 'string' } }),
    tool('list_sessions', {}),
    tool('read_session', { to: { type: 'string' } }),
  ]);
  assert.equal(sessMerged.length, 1);
  assert.equal(sessMerged[0].name, 'sessions');
  assert.deepEqual(sessMerged[0].inputSchema.properties.action.enum, ['start', 'list', 'read']);
  assert.deepEqual(Object.keys(sessMerged[0].inputSchema.properties), ['action', 'title', 'prompt', 'to']);
  assert.equal(expandFamilyCall('sessions', { action: 'start', title: 'x' }).member, 'start_session');

  // 成员自己也有 action 参数（manage_session）：合并工具里露成 op，执行前换回 action；别的成员带 op 原样
  const withManage = mergeFamilies([
    tool('list_sessions', {}),
    tool('manage_session', { to: { type: 'string' }, action: { type: 'string' }, title: { type: 'string' } }),
  ])[0];
  assert.deepEqual(withManage.inputSchema.properties.action.enum, ['list', 'manage']);
  assert.deepEqual(Object.keys(withManage.inputSchema.properties), ['action', 'to', 'op', 'title']);
  assert.deepEqual(expandFamilyCall('sessions', { action: 'manage', op: 'delete', to: 'kid' }), { family: familyOfMember('manage_session'), member: 'manage_session', args: { to: 'kid', action: 'delete' } });
  assert.deepEqual(expandFamilyCall('sessions', { action: 'read', op: 'x', to: 'kid' }).args, { op: 'x', to: 'kid' });
  assert.equal(memberToolName('sessions', { action: 'manage', op: 'delete' }), 'manage_session');
});

test('参数表清洗与同构去描述：剥掉 Zod 安全整数边界与 $schema，device_browser 保留全部字段名但省掉与 browser 重复的描述', () => {
  const noisy = {
    $schema: 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      ref: { type: 'integer', minimum: -9007199254740991, maximum: 9007199254740991 },
      history: { type: 'integer', minimum: 1, maximum: 50 },
      args: { type: 'object', additionalProperties: {}, propertyNames: { type: 'string' } },
    },
  };
  const cleaned = stripSchemaNoise(noisy);
  assert.equal('$schema' in cleaned, false);
  assert.deepEqual(cleaned.properties.ref, { type: 'integer' });
  assert.deepEqual(cleaned.properties.history, { type: 'integer', minimum: 1, maximum: 50 });
  assert.deepEqual(cleaned.properties.args, { type: 'object', additionalProperties: {} });

  // bridge#17 / #18：RE2 不认的正则让 agy 整个工具箱构建失败——pattern 挪进说明，patternProperties 去掉；名叫 pattern 的参数照留
  const re = stripSchemaNoise({
    type: 'object',
    properties: {
      script_name: { type: 'string', description: 'Worker name', allOf: [{ type: 'string' }, { pattern: '^(?!\\.\\.?$)' }] },
      slug: { type: 'string', pattern: '^[a-z]+$' },
      pattern: { type: 'string', description: 'grep 用的正则' },
      tags: { type: 'object', patternProperties: { '^x-(?=a)': { type: 'string' } }, additionalProperties: false },
    },
  });
  assert.doesNotMatch(JSON.stringify(re), /"pattern(Properties)?":"|patternProperties/);
  assert.deepEqual(re.properties.script_name.allOf[1], { description: 'pattern: ^(?!\\.\\.?$)' });
  assert.deepEqual(re.properties.slug, { type: 'string', description: 'pattern: ^[a-z]+$' });
  assert.deepEqual(re.properties.pattern, { type: 'string', description: 'grep 用的正则' });
  assert.deepEqual(re.properties.tags, { type: 'object' });

  const db = compactAgyTool({
    name: 'device_browser',
    description: 'x'.repeat(2400),
    inputSchema: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['navigate'], description: '浏览器动作' },
        device: { type: 'string', description: '目标电脑' },
        url: { type: 'string', description: '与 browser 重复的短描述' },
        expect: { type: 'object', properties: { text: { type: 'string', description: '重复嵌套描述' } } },
      },
      required: ['action'],
    },
  });
  assert.equal(db.inputSchema.properties.action.description, '浏览器动作');
  assert.equal(db.inputSchema.properties.device.description, '目标电脑');
  assert.deepEqual(db.inputSchema.properties.url, { type: 'string' });
  assert.deepEqual(db.inputSchema.properties.expect, { type: 'object', properties: { text: { type: 'string' } } });
});

test('份额：不超不动；超了按先后整组让出（拉取请求最先），浏览器 / 终端 / 电脑永远不让，成组的一起让', () => {
  const base = [
    sized('browser', 2200), sized('device_browser', 2300), sized('terminal', 700), sized('device_act', 1400),
    sized('pr', 460), sized('project_memory', 330), sized('phone_files', 620), sized('ui', 520),
    sized('visualize_read_me', 430), sized('visualize_show_widget', 300), sized('plugin_android_android', 1130),
  ];
  const total = base.reduce((a, t) => a + agyDeclUnits(t), 0);
  assert.deepEqual(fitBridgeShare(base, total).withheld, []);
  assert.equal(fitBridgeShare(base, total).tools, base);

  // 超出约 400：只让出拉取请求
  assert.deepEqual(fitBridgeShare(base, total - 400).withheld, ['pr']);
  // 超出约 1500：拉取请求、项目记忆、手机文件、界面依次让
  assert.deepEqual(fitBridgeShare(base, total - 1500).withheld, ['pr', 'project_memory', 'phone_files', 'ui']);
  // 让到图表时一对一起让
  const deep = fitBridgeShare(base, total - 3200);
  assert.ok(deep.withheld.includes('plugin_android_android'));
  const vis = ['visualize_read_me', 'visualize_show_widget'].filter((n) => deep.withheld.includes(n));
  assert.ok(vis.length === 0 || vis.length === 2, `图表两样要么都在要么都让：${deep.withheld}`);
  // 份额再小，浏览器 / 终端 / 电脑也不让
  const floor = fitBridgeShare(base, 100);
  for (const n of ['browser', 'device_browser', 'terminal', 'device_act']) assert.ok(floor.tools.some((t) => t.name === n), n);
  assert.deepEqual(floor.tools.map((t) => t.name), ['browser', 'device_browser', 'terminal', 'device_act']);
});

test('合并工具的总说明写成一段、不超过精简截断长度：体量大的合并工具只留第一段的这么多字', () => {
  for (const f of AGY_TOOL_FAMILIES) {
    assert.equal(f.description.includes('\n'), false, f.name);
    assert.ok(f.description.length <= COMPACT_DESC_MAX, `${f.name} 的总说明 ${f.description.length} 字，超过 ${COMPACT_DESC_MAX}`);
    const big = compactAgyTool({ name: f.name, description: f.description, inputSchema: { type: 'object', properties: { x: { type: 'string', description: 'y'.repeat(3000) } } } });
    assert.ok(big.description.startsWith(f.description + '\n'), `${f.name} 精简后说明被截断`);
  }
});
