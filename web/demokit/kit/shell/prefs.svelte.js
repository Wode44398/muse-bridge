// 外框的选择（版本、明暗、设备、速度、参数……）按样稿记在本机，下次打开接着用。卡顿仿真不记，每次默认关。
import { paramDefaults } from '../devices.js';

const SCALES = [1, 0.5, 0.25, 0.1];

export function createPrefs(config, { variants, themes, devices, scenarios }) {
  const key = 'demokit:' + (config.id || config.title || location.pathname);
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch {}
  const has = (list, id) => list.some((x) => x.id === id);
  const s = $state({
    variant: has(variants, saved.variant) ? saved.variant : variants[0].id,
    theme: themes.includes(saved.theme) ? saved.theme : themes[0] || 'light',
    device: has(devices, saved.device) ? saved.device : devices[0]?.id,
    compare: !!saved.compare && variants.length > 1 && config.compare !== false,
    scale: SCALES.includes(saved.scale) ? saved.scale : 1,
    busy: false,
    panel: saved.panel ?? window.innerWidth >= 1280,
    scenario: has(scenarios, saved.scenario) ? saved.scenario : scenarios[0]?.id ?? null,
    params: { ...paramDefaults(config), ...(saved.params || {}) },
  });
  $effect.root(() => {
    $effect(() => {
      const snap = JSON.stringify({ variant: s.variant, theme: s.theme, device: s.device, compare: s.compare, scale: s.scale, panel: s.panel, scenario: s.scenario, params: s.params });
      try { localStorage.setItem(key, snap); } catch {}
    });
  });
  return s;
}

export { SCALES };
