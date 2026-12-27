<script>
  // 图标：正式版 settingsIcons 那一套为底，这里补它没有的。24 网格、1.6 描边、圆头圆角
  import { SI } from '../lib/settingsIcons.js';
  let { n, s = 20, w = 1.6 } = $props();
  const X = {
    out: '<path d="M9.5 14.5L18.5 5.5M12 5.5h6.5V12"/><path d="M17 15v2.6a1.9 1.9 0 0 1-1.9 1.9H6.4a1.9 1.9 0 0 1-1.9-1.9V8.9A1.9 1.9 0 0 1 6.4 7H9"/>',
    chev: '<path d="M9.5 6l6 6-6 6"/>', back: '<path d="M14.5 5.5L8 12l6.5 6.5"/>', minus: '<path d="M6 12h12"/>', pick: '<path d="M8 9.8l4-4 4 4M8 14.2l4 4 4-4"/>',
    check: '<path d="M5.5 12.5l4.3 4.3L18.5 8"/>', copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2.4"/><path d="M15.5 5.6A2.4 2.4 0 0 0 13.4 4.5H6.9a2.4 2.4 0 0 0-2.4 2.4v6.5a2.4 2.4 0 0 0 1.1 2.1"/>',
    tablet: '<rect x="4.5" y="3.5" width="15" height="17" rx="2.6"/><path d="M10.5 17.6h3"/>', laptop: '<rect x="5" y="5.5" width="14" height="10" rx="2"/><path d="M3 18.5h18"/>', link: '<path d="M10 14a3.6 3.6 0 0 0 5.1 0l3-3a3.6 3.6 0 0 0-5.1-5.1l-1 1"/><path d="M14 10a3.6 3.6 0 0 0-5.1 0l-3 3A3.6 3.6 0 0 0 11 18.1l1-1"/>',
    log: '<rect x="5" y="4" width="14" height="16" rx="2.6"/><path d="M8.5 9h7M8.5 12.5h7M8.5 16h4"/>', swap: '<path d="M5 9h13l-3.5-3.5M19 15H6l3.5 3.5"/>', user: '<circle cx="12" cy="8.4" r="3.7"/><path d="M5 19.6a7 7 0 0 1 14 0"/>',
    qr: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.6"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.6"/><path d="M13.5 13.5h2.5v2.5M20 13.5v.01M13.5 20h.01M17 20h3v-3"/>',
    door: '<path d="M4 19.5h16"/><path d="M7 19.5v-8a5 5 0 0 1 10 0v8"/><path d="M9.5 13h5M12.3 10.8l2.2 2.2-2.2 2.2"/>', upload: '<path d="M12 15.5v-10M8 9.2l4-4 4 4"/><path d="M4.5 15.5v1.5a2.5 2.5 0 0 0 2.5 2.5h10a2.5 2.5 0 0 0 2.5-2.5v-1.5"/>',
    health: '<path d="M3.5 12.5h4l2.4-6 4.2 11 2.4-5h4"/>',
    notify: '<path d="M6.2 16.5V11a5.8 5.8 0 0 1 11.6 0v5.5l1.7 1.6H4.5z"/><path d="M10 20.3h4"/>',
    eye: '<path d="M3.4 12C5.3 8.3 8.4 6.4 12 6.4s6.7 1.9 8.6 5.6c-1.9 3.7-5 5.6-8.6 5.6S5.3 15.7 3.4 12z"/><circle cx="12" cy="12" r="2.7"/>', eyeoff: '<path d="M3.4 12C5.3 8.3 8.4 6.4 12 6.4s6.7 1.9 8.6 5.6c-1.9 3.7-5 5.6-8.6 5.6S5.3 15.7 3.4 12z"/><circle cx="12" cy="12" r="2.7"/><path d="M5 19L19 5"/>',
  };
</script>
<svg class="lk-ic" width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={w} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{@html X[n] ?? SI[n] ?? ''}</svg>
