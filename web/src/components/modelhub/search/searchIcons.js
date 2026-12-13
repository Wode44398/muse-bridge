// 搜索资源页专用 24-grid 1.6-stroke 线稿图标（遵循墨与象牙克制原则，不用彩色方块或汉字充当图标）。
const wrap = (inner) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;

export const SEARCH_ICON = Object.freeze({
  // 专用搜索源图标
  tavily: wrap('<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/><path d="M8.5 11h5M11 8.5v5"/>'),
  bocha: wrap('<circle cx="12" cy="12" r="8"/><path d="M4.5 12h15M12 4a11 11 0 0 1 0 16M12 4a11 11 0 0 0 0 16"/>'),
  exa: wrap('<path d="M5 7h14M5 12h10M5 17h14"/><circle cx="18" cy="12" r="2"/>'),
  brave: wrap('<path d="M12 3.5 19 6.5v5.2c0 4.2-2.9 7.6-7 8.8-4.1-1.2-7-4.6-7-8.8V6.5l7-3Z"/><path d="m9.5 12 1.8 1.8 3.4-3.6"/>'),
  serper: wrap('<path d="M4 17 9 11.5l4 3L20 7"/><path d="M15 7h5v5"/>'),
  searxng: wrap('<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4.5 4.5"/><circle cx="10.5" cy="10.5" r="2"/>'),
  ddg: wrap('<circle cx="12" cy="12" r="8"/><path d="M9.5 10.2h.01M14.5 10.2h.01"/><path d="M9 14.5c1 .9 2 1.3 3 1.3s2-.4 3-1.3"/>'),
  custom: wrap('<path d="M8 7 4 12l4 5M16 7l4 5-4 5M13.5 5.5l-3 13"/>'),

  // 工具与分组图标
  globe: wrap('<circle cx="12" cy="12" r="8.5"/><path d="M3.8 12h16.4M12 3.5a12 12 0 0 1 0 17M12 3.5a12 12 0 0 0 0 17"/>'),
  grip: wrap('<circle cx="9.5" cy="7" r="1.1" fill="currentColor" stroke="none"/><circle cx="14.5" cy="7" r="1.1" fill="currentColor" stroke="none"/><circle cx="9.5" cy="12" r="1.1" fill="currentColor" stroke="none"/><circle cx="14.5" cy="12" r="1.1" fill="currentColor" stroke="none"/><circle cx="9.5" cy="17" r="1.1" fill="currentColor" stroke="none"/><circle cx="14.5" cy="17" r="1.1" fill="currentColor" stroke="none"/>'),
  bolt: wrap('<path d="M13 3.5 5.5 13h5.5l-1 7.5 7.5-9.5h-5.5l1-7.5Z"/>'),
  play: wrap('<path d="M7.5 5.5 18 12 7.5 18.5v-13Z"/>'),
  plus: wrap('<path d="M12 5v14M5 12h14"/>'),
  sliders: wrap('<path d="M4 7h16M4 12h16M4 17h16"/><circle cx="9" cy="7" r="2" fill="var(--hh-card, #fff)"/><circle cx="15" cy="12" r="2" fill="var(--hh-card, #fff)"/><circle cx="11" cy="17" r="2" fill="var(--hh-card, #fff)"/>'),
  clock: wrap('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v4.8l3.2 1.8"/>'),
  doc: wrap('<path d="M7 3.8h7l4 4v12.4a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4.8a1 1 0 0 1 1-1Z"/><path d="M14 3.8v4h4M9.5 12h5M9.5 15.5h5"/>'),
  users: wrap('<circle cx="9.5" cy="8.5" r="3"/><path d="M4 19c.6-3 2.7-4.5 5.5-4.5s4.9 1.5 5.5 4.5"/><circle cx="16.5" cy="9.5" r="2.2"/><path d="M16.5 14.5c2 0 3.5 1.1 4 3.5"/>'),
  up: wrap('<path d="m7 14 5-5 5 5"/>'),
  down: wrap('<path d="m7 10 5 5 5-5"/>'),
});

export function searchKindIcon(kind) {
  return SEARCH_ICON[kind] || SEARCH_ICON.globe;
}
