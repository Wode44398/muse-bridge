<script>
  import { t } from '../../../lib/i18n.js';
  let { checked, ontoggle } = $props();
</script>

<button type="button" role="checkbox" aria-checked={checked} aria-label="Ultra"
  title={t('自动并行处理')} onclick={ontoggle}>
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <rect x="1.5" y="1.5" width="13" height="13" rx="4.25" />
    <path pathLength="1" d="M4.8 8.1 7 10.3l4.4-4.7" />
  </svg>
  Ultra
</button>

<style>
  button {
    position: relative; flex: none; display: inline-flex; align-items: center; justify-content: center;
    gap: 5px; height: 26px; padding: 0 10px 0 8px; border-radius: 13px;
    font-size: 12.5px; font-weight: 500; color: var(--fg2); background: var(--fill2);
    transition: color 160ms, background-color 160ms, transform 220ms cubic-bezier(.2,.9,.3,1.4);
  }
  button::before { content: ''; position: absolute; inset: -5px -3px; }
  button:active { transform: scale(.95); }
  button:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  svg { width: 15px; height: 15px; fill: none; stroke: currentColor; }
  rect { stroke-width: 1.25; opacity: .65; transition: fill 160ms, opacity 160ms; }
  path { stroke: #fff; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round;
    stroke-dasharray: 1; stroke-dashoffset: 1; transition: stroke-dashoffset 120ms; }
  button[aria-checked="true"] { color: var(--cx-max-text); background: color-mix(in srgb, #924ff7 14%, transparent); }
  button[aria-checked="true"] rect { opacity: 1; fill: #924ff7; stroke: #924ff7; }
  button[aria-checked="true"] path { stroke-dashoffset: 0; transition: stroke-dashoffset 220ms 45ms ease-out; }
  @media (hover: hover) { button:hover { box-shadow: inset 0 0 0 1px color-mix(in srgb, currentColor 18%, transparent); } }
  @media (prefers-reduced-motion: reduce) { button, rect, path { transition: none; } }
</style>
