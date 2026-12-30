import { t } from '../../i18n.js';
import { agentVerb, exploreText, isWidgetRow, mediaKindOf } from './words.js';

// 白名单以外的行可能含有交互或产物，始终留在原位。思考摘要常穿插在调用之间。
const steps = new Set(['cmd', 'explore', 'edit', 'web', 'tool', 'mcp', 'think', 'image']);
// 子智能体的活动和「等它们」也算步骤：谁在做什么由这一轮的子智能体卡一直摆着，这里不必逐条占行
const isStep = (r) => steps.has(r.kind) || (r.kind === 'agent' && (!!r.act || r.tool === 'wait'));

export function activityGroups(rows, brief) {
  const groups = [];
  let current;
  for (const row of rows) {
    const merge = brief && isStep(row) && row.status !== 'wait' && row.status !== 'deny' && row.status !== 'stop'
      && !row.gen && !isWidgetRow(row) && !mediaKindOf(row);
    if (!merge) {
      current = null;
      groups.push({ row });
    } else if (current) {
      current.push(row);
    } else {
      current = [row];
      groups.push({ row, steps: current });
    }
  }
  return groups;
}

// 只精简显示用的首行。审批、复制和展开后的终端保留原命令。
export function commandPreview(command) {
  const raw = String(command || '');
  const inner = raw.startsWith("'") && raw.endsWith("'") ? raw.slice(1, -1) : raw;
  const body = inner.replace(/^[ \t]*(?:\$OutputEncoding\s*=\s*)?\[Console\]::OutputEncoding\s*=\s*\[(?:System\.)?Text\.UTF8Encoding\]::new\(\$false\)[ \t]*[;\r\n]\s*/i, '');
  return body && body !== inner ? body : raw;
}

export function failureCount(rows) {
  let n = 0;
  for (const row of rows) {
    if (row.kind === 'explore' && row.states) n += Object.values(row.states).filter(s => s === 'fail').length;
    else if (row.status === 'fail') n++;
  }
  return n;
}

export function activitySummary(rows) {
  let commands = 0, tools = 0, searches = 0, images = 0, agents = 0;
  const files = new Set(), items = [];
  for (const r of rows) {
    switch (r.kind) {
      case 'cmd': commands++; break;
      case 'tool': case 'mcp': tools++; break;
      case 'web': searches++; break;
      case 'image': images++; break;
      case 'agent': agents += r.ids?.length || 1; break;
      case 'edit': for (const f of r.files) files.add(f.path); break;
      case 'explore': items.push(...r.items); break;
    }
  }
  const parts = [];
  if (files.size) parts.push(t('已更改 {n} 个文件', { n: files.size }));
  if (commands) parts.push(t('{n} 条命令', { n: commands }));
  if (tools) parts.push(t('{n} 次工具调用', { n: tools }));
  if (searches) parts.push(t('{n} 次网页搜索', { n: searches }));
  if (agents) parts.push(t('{n} 次子智能体协作', { n: agents }));
  if (items.length) parts.push(exploreText(items));
  if (images) parts.push(t('{n} 张图片', { n: images }));
  return parts.join(' · ') || t('已完成思考');
}

export function activeStep(row) {
  switch (row.kind) {
    case 'cmd': return [t('正在运行'), commandPreview(row.cmd)];
    case 'edit': return [t('正在编辑'), row.files[0]?.name];
    case 'explore': return [t('正在查看'), exploreText(row.items)];
    case 'web': return [t('正在搜索网页'), row.query];
    case 'image': return [t('正在查看'), row.path];
    case 'agent': return [agentVerb(row.tool), ''];
    case 'compact': return [t('正在压缩上下文'), ''];
    default: return [t('正在调用'), row.args?.op || row.args?.topic || [row.ns || row.server, row.tool].filter(Boolean).join('.')];
  }
}
