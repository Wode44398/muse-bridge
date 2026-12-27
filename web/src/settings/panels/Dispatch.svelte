<script>
  // 子 agent 调用策略：正文与旧外壳共用（components/claude/dispatch）。Claude Code 与 dimensio 各一份，按 agent 取。
  // 没保存的改动登记在这一页名下：换页、关设置、Ctrl+, 都先问
  import DispatchPolicy from '../../components/claude/dispatch/DispatchPolicy.svelte';
  import { claudeDispatch, dimDispatch } from '../../lib/dispatchPolicy.svelte.js';
  import { SaveBar, Seg, Switch, ToggleRow } from '../ui.js';
  import { cx } from '../context.svelte.js';
  import { useShell } from '../shell/ctx.js';
  let { agent = 'claude' } = $props();
  const { nav, page } = useShell(), KIT = { SaveBar, Seg, Switch, ToggleRow };
</script>

<DispatchPolicy shell="look" kit={KIT} touch={cx.touch} rows="{agent}Dispatch" store={agent === 'claude' ? claudeDispatch : dimDispatch} onguard={(g) => page.hold(g)} onclaude={() => nav.go({ page: 'agents/claude/dispatch' })} />
