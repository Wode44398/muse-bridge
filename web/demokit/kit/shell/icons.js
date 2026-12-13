// 外框用的线稿图标（16×16，描边 1.5，跟随文字颜色）
const svg = (d, extra = '') => `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra}>${d}</svg>`;

export const ICONS = {
  play: svg('<path d="M5 3.6v8.8a.6.6 0 0 0 .9.5l7-4.4a.6.6 0 0 0 0-1L5.9 3.1a.6.6 0 0 0-.9.5z" fill="currentColor" stroke="none"/>'),
  prev: svg('<path d="M4 3.5v9"/><path d="M12.5 4.2v7.6a.5.5 0 0 1-.8.4L6.6 8.4a.5.5 0 0 1 0-.8l5.1-3.8a.5.5 0 0 1 .8.4z" fill="currentColor" stroke="none"/>'),
  next: svg('<path d="M12 3.5v9"/><path d="M3.5 4.2v7.6a.5.5 0 0 0 .8.4l5.1-3.8a.5.5 0 0 0 0-.8L4.3 3.8a.5.5 0 0 0-.8.4z" fill="currentColor" stroke="none"/>'),
  frames: svg('<rect x="2.25" y="3.25" width="11.5" height="9.5" rx="1.75"/><path d="M6 3.5v9M10 3.5v9"/>'),
  sun: svg('<circle cx="8" cy="8" r="2.75"/><path d="M8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.6 3.6l1.05 1.05M11.35 11.35l1.05 1.05M3.6 12.4l1.05-1.05M11.35 4.65l1.05-1.05"/>'),
  moon: svg('<path d="M13.2 9.6A5.6 5.6 0 0 1 6.4 2.8a5.6 5.6 0 1 0 6.8 6.8z"/>'),
  phone: svg('<rect x="4.25" y="1.75" width="7.5" height="12.5" rx="1.9"/><path d="M7 3.9h2"/>'),
  tablet: svg('<rect x="2.75" y="1.75" width="10.5" height="12.5" rx="1.6"/><path d="M7.2 12.2h1.6"/>'),
  desktop: svg('<rect x="1.75" y="2.75" width="12.5" height="8.5" rx="1.4"/><path d="M5.5 14h5M8 11.25V14"/>'),
  compare: svg('<rect x="1.75" y="2.75" width="5.25" height="10.5" rx="1.2"/><rect x="9" y="2.75" width="5.25" height="10.5" rx="1.2"/>'),
  panel: svg('<rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.6"/><path d="M10 3v10"/>'),
  stall: svg('<path d="M1.75 9.5h2.5l1.5-4 2.5 7 1.75-5 1 2h3.25"/>'),
  copy: svg('<rect x="5.25" y="5.25" width="8" height="8" rx="1.5"/><path d="M10.75 5.25V4.1a1.35 1.35 0 0 0-1.35-1.35H4.1A1.35 1.35 0 0 0 2.75 4.1v5.3a1.35 1.35 0 0 0 1.35 1.35h1.15"/>'),
  reset: svg('<path d="M2.9 6.6A5.25 5.25 0 1 1 3.4 10.6"/><path d="M2.6 3.4v3.4H6"/>'),
  chevron: svg('<path d="M4.5 6.25 8 9.75l3.5-3.5"/>'),
  more: svg('<circle cx="3.75" cy="8" r=".9" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r=".9" fill="currentColor" stroke="none"/><circle cx="12.25" cy="8" r=".9" fill="currentColor" stroke="none"/>'),
  check: svg('<path d="m3.5 8.4 2.9 2.85L12.5 5"/>'),
};
