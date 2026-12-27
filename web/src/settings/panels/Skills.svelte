<script>
  // 技能、连接器、Claude 插件：正文与旧外壳共用（components/ext/Customize）。标题、三类标签、返回归外壳，详情是单独的一页（SkillItem）。
  import Customize from '../../components/ext/Customize.svelte';
  import '../../components/ext/look.css';
  import { Act, Btn, Empty, Pick, PickList, Pop, Row, Said, Seg, Switch, ToggleRow } from '../ui.js';
  import { scoped } from '../adapters/skills.svelte.js';
  import { useShell } from '../shell/ctx.js';
  import { panelConfirm, panelToast } from '../state/panel-ask.js';
  import { seenArg, skills } from '../state/skills.svelte.js';
  import { opsOf } from './ops.js';
  /** type：哪一类；at：看哪一个，不给是列表 */
  let { type = 'skill', at = null } = $props();
  const { nav, page } = useShell(), KIT = { Act, Btn, Empty, Pick, PickList, Pop, Row, Said, Seg, Switch, ToggleRow }, W = opsOf('skills');
  const ops = { at: (key, item) => W.at(key, scoped(key, item)), set: (key, item, ...a) => W.set(key, scoped(key, item), ...a) };
  const go = { open: (v) => nav.push({ page: 'shared/skill', arg: seenArg(v) }), tab: (k) => (at ? undefined : nav.tab(k)), toast: panelToast, confirm: panelConfirm };
</script>

<Customize skin="look" title={false} {type} {at} store={skills()} kit={KIT} nav={go} live={page?.active !== false} {ops} />
