<script>
  // 通知弹窗左侧标识：四家 agent 正式标（Clawd / Codex / Antigravity / dimensio）+ 定时任务时钟 + 通用月桥标，
  // 外围语义状态环（琥珀 = 待批准 / 待回复，清蓝 = 已完成，冷玫红 = 失败，中性墨 = 提醒）。
  import { CLAWD, markSrc } from '../../lib/collab/agents.js';

  let { agent = '', kind = 'done', sub = '', dark = true, size = 38 } = $props();

  const tone = $derived(
    kind === 'question' || kind === 'permission' ? 'need'
    : kind === 'error' ? 'err'
    : kind === 'done' ? 'done'
    : 'push'
  );
  const iconSrc = $derived(sub === 'routine' || !agent || agent === 'claude' ? '' : markSrc(agent, dark));
</script>

<span class="ag-wrap" class:dark data-tone={tone} data-agent={sub === 'routine' ? 'routine' : (agent || 'bridge')} style:--s="{size}px" aria-hidden="true">
  <span class="ag-disc"></span>
  <svg class="ag-ring" viewBox="0 0 38 38">
    <circle class="ag-track" cx="19" cy="19" r="17.2" pathLength="100" />
    <circle class="ag-arc" cx="19" cy="19" r="17.2" pathLength="100" stroke-dasharray="100 0" />
  </svg>
  <span class="ag-glyph">
    {#if sub === 'routine'}
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="12" r="8.2" />
        <path d="M12 7.5V12l3.1 1.9" />
      </svg>
    {:else if agent === 'claude'}
      <svg viewBox={CLAWD.viewBox}>
        <path fill={CLAWD.fill} d={CLAWD.body} />
        <path fill={CLAWD.eyeFill} d={CLAWD.eyes} />
      </svg>
    {:else if iconSrc}
      <img src={iconSrc} alt="" draggable="false" />
    {:else}
      <!-- Bridge 月桥极简线稿（与 icon-master.svg 同源几何） -->
      <svg viewBox="16 26 76 56" fill="none" stroke="currentColor" stroke-linecap="round">
        <path d="M35 55A19 19 0 0 1 73 55" stroke-width="7.2" />
        <path d="M23 55H85" stroke-width="2.6" />
        <path d="M72.6 58.8A19 19 0 0 1 35.4 58.8" stroke-width="2.8" opacity=".42" />
      </svg>
    {/if}
  </span>
</span>

<style>
  .ag-wrap {
    position: relative; flex: none;
    width: var(--s); height: var(--s);
    display: grid; place-items: center;
    color: var(--i-label);
    --ring-track: rgba(29, 27, 24, .11);
    --disc-bg: rgba(29, 27, 24, .055);
  }
  .ag-wrap.dark {
    --ring-track: rgba(241, 236, 226, .13);
    --disc-bg: rgba(255, 255, 255, .07);
  }
  .ag-disc {
    position: absolute; inset: 3px; border-radius: 50%;
    background: var(--disc-bg);
  }
  .ag-ring {
    position: absolute; inset: 0; width: 100%; height: 100%;
    transform: rotate(-90deg); overflow: visible;
  }
  .ag-track, .ag-arc { fill: none; stroke-linecap: round; }
  .ag-track { stroke: var(--ring-track); stroke-width: 1.5; }
  .ag-arc { stroke-width: 2.05; stroke: var(--ring-c, var(--i-label2)); }
  .ag-wrap[data-tone='need'] { --ring-c: var(--c-need); }
  .ag-wrap[data-tone='done'] { --ring-c: var(--c-done); }
  .ag-wrap[data-tone='err'] { --ring-c: var(--c-err); }
  .ag-wrap[data-tone='push'] { --ring-c: var(--i-label2); }

  .ag-glyph {
    position: relative; width: 54%; height: 54%;
    display: grid; place-items: center;
  }
  .ag-wrap[data-agent='claude'] .ag-glyph { width: 58%; height: 58%; }
  .ag-wrap[data-agent='agy'] .ag-glyph { width: 50%; height: 50%; }
  .ag-wrap[data-agent='bridge'] .ag-glyph { width: 64%; height: 64%; }
  .ag-glyph svg, .ag-glyph img { width: 100%; height: 100%; display: block; object-fit: contain; }
</style>
