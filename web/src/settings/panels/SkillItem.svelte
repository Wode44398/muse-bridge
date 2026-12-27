<script>
  // 某个技能、连接器、插件，某一整包，或市场里的一条
  import { parseSeen, skills } from '../state/skills.svelte.js';
  import Skills from './Skills.svelte';
  let { arg = '' } = $props();
  const at = $derived(parseSeen(arg));
  // 详情里要知道是哪一类：标签的叫法、连接器状态都看它
  const type = $derived.by(() => {
    if (!at) return 'skill';
    if (at.k === 'mk') return at.kind === 'skillpack' ? 'skill' : at.kind;
    return skills().items.find((x) => (at.k === 'item' ? x.id === at.id : x.pkg === at.pkg))?.type || 'skill';
  });
</script>

{#key arg}<Skills {type} {at} />{/key}
