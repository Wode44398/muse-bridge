<script module>
  // 各分页的品牌标，和 lib/settingsIcons.js 的 agentMark 是同一批素材。这里用 import 而不是拼地址：平台前端不带 public/ 目录
  import crab from '../visuals/assets/mascot/claude-小人-图标.svg';   // i18n-ignore 文件名
  import codexD from '../../public/assets/icons/codex-dark.svg';
  import codexL from '../../public/assets/icons/codex-light.svg';
  import dimD from '../../public/assets/icons/dimensio-dark.svg';
  import dimL from '../../public/assets/icons/dimensio-light.svg';
  import stuD from '../../public/assets/icons/studio-dark.svg';
  import stuL from '../../public/assets/icons/studio-light.svg';
  import agy from '../../public/assets/icons/antigravity.svg';
  // 先是亮色主题用的，后是暗色主题用的。素材文件名说的是墨迹深浅，正好相反
  const ART = { claude: [crab], codex: [codexD, codexL], dimensio: [dimD, dimL], studio: [stuD, stuL], agy: [agy] };
  export const NAMES = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', dimensio: 'dimensio', studio: 'Media Studio' };
  // 墨迹在画板里的底边、与别家看齐的缩放（量出来的）：站在桥面上时要用
  export const FOOT = { claude: .82, codex: .9225, agy: .96, dimensio: .7575, studio: .755 };
  export const FIT = { claude: 1, codex: .92, agy: .84, dimensio: 1.06, studio: 1.08 };
</script>
<script>
  // 彩色＝这个分页自己的位置（入口、桥面上、给不给用）；mono＝只说明是谁（名单、进行中的对话），外形取自同一份素材。
  // 旁边已经写了名字的给 alt={false}。明暗两张都在，由样式按主题挑一张，不用告诉它现在是哪种
  let { id, s = 18, alt = true, mono = false } = $props();
  const label = $derived(alt ? NAMES[id] ?? id : ''), art = $derived(ART[id] ?? []);
</script>
{#if mono && id === 'claude'}
  <svg class="lk-mk" width={s} height={s} viewBox="-2 -23.5 133 133" fill="currentColor" fill-rule="evenodd" shape-rendering="crispEdges" role={label ? 'img' : null} aria-label={label || null} aria-hidden={label ? null : 'true'}>
    <path d="M22 0h85v28h22v23h-22v35h-11v-21h-10v21h-11v-21h-21v21h-11v-21h-10v21h-11v-35h-22v-23h22zM32 11v11h11v-11zM86 11v11h11v-11z" /></svg>
{:else if mono && id === 'agy'}
  <svg class="lk-mk" width={s * .9} height={s * .9} viewBox="0 0 24 24" fill="currentColor" role={label ? 'img' : null} aria-label={label || null} aria-hidden={label ? null : 'true'}>
    <path d="M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z" /></svg>
{:else}
  {#each art as src, i (i)}<img class="lk-mk {art.length > 1 ? (i ? 'lk-mkd' : 'lk-mkl') : ''}" {src} width={s} height={s} alt={label} title={label || null} draggable="false" />{/each}
{/if}
