// 舞台：把样稿组件挂进这一页，按外框（或检测脚本）的指令复位、摆到某个动作的第 0 帧、逐帧推进、按当前速度演一遍。
// 同一份接口挂在 window.__demokit 上（检测脚本直接调），也经 rpc.js 给外框用。
import { mount, unmount, flushSync } from 'svelte';
import { createProps } from './props.svelte.js';
import { serve, emit } from './rpc.js';
import { devicesOf, variantsOf, themesOf, paramDefaults } from '../devices.js';

const SETTLE_MS = 1500;
const KEYS = new Set([',', '.', 'p', 'r']);

export function bootFrame(config, Scene) {
  const clock = window.__demokitClock;
  if (!clock) throw new Error('样稿台时钟没有先装上：clock.js 必须是页面里第一个脚本');
  // 逐帧时每一帧的回调跑完当场把 Svelte 的更新落到 DOM 上，截图和下一帧读到的都是这一帧的样子
  clock.setAfterCallbacks(() => flushSync());

  const flags = readFlags();
  const variants = variantsOf(config), themes = themesOf(config), devices = devicesOf(config);
  const p = createProps({
    variant: pick(flags.variant, variants.map((v) => v.id)),
    theme: pick(flags.theme, themes.length ? themes : ['light']),
    device: pick(flags.device, devices.map((d) => d.id)),
    params: { ...paramDefaults(config), ...(flags.params || {}) },
  });
  const scenarios = config.scenarios || [];
  let current = scenarios[0]?.id ?? null;

  const kit = {
    clock,
    // 样稿里用户直接点出来的动作：从这一刻起计时，外框的时间轴和说明跟着换。
    // 动作函数自己触发的那一下不算（组件里的 open() 往往也会顺手报一次 act）
    act(id) { if (triggering) return; clock.mark(); if (id) current = id; emit('act', { id }); startTicker(find(id)?.duration ?? 800); },
    get variant() { return p.variant; },
    get theme() { return p.theme; },
    get dark() { return p.theme === 'dark'; },
    get device() { return p.device; },
    get params() { return p.params; },
    // 舞台把参数的实际值回写给调参面板（选了预设、一次改好几项时）
    setParams(patch) { p.params = { ...p.params, ...patch }; emit('params', p.params); },
  };
  const sceneProps = {
    get variant() { return p.variant; },
    get theme() { return p.theme; },
    get dark() { return p.theme === 'dark'; },
    get device() { return p.device; },
    get params() { return p.params; },
    kit,
  };
  applyTheme(p.theme);

  const target = document.getElementById('app') || document.body;
  const isSvelte = typeof Scene === 'function';
  let inst = null;
  async function mountScene() {
    await destroyScene();
    inst = isSvelte ? mount(Scene, { target, props: sceneProps }) : (await Scene.mount(target, sceneProps)) || {};
    flushSync();
    if (inst && inst.ready && typeof inst.ready.then === 'function') await inst.ready;
  }
  async function destroyScene() {
    if (!inst) return;
    const old = inst;
    inst = null;
    try { if (isSvelte) await unmount(old); else old.destroy?.(); } catch (e) { console.error(e); }
    target.replaceChildren();
  }
  const find = (id) => scenarios.find((s) => s.id === id) || null;

  // 指令一条一条来：外框连拖时间轴时，上一次重演没走完不能插进下一次
  let chain = Promise.resolve();
  const serial = (fn) => { const r = chain.then(fn, fn); chain = r.catch(() => {}); return r; };

  async function doReset() {
    clock.setManual(true);              // 复位在逐帧里做：入场过渡走完、停稳
    if (inst && typeof inst.reset === 'function') { await inst.reset(); flushSync(); }
    else await mountScene();
    await clock.settle(SETTLE_MS);
  }
  async function stage(id) {
    const sc = find(id);
    if (!sc) throw new Error('没有这个动作：' + id);
    current = id;
    await doReset();
    if (sc.setup) { await sc.setup(inst, kit); flushSync(); await clock.settle(SETTLE_MS); }
    return sc;
  }
  let triggering = false;
  function trigger(sc) {
    clock.mark();
    // 动作函数不能等虚拟时间（逐帧时没人推时间就永远等不到）；要分几步演就在里面用 setTimeout 排
    triggering = true;
    try {
      const r = sc.run(inst, kit);
      if (r && typeof r.then === 'function') r.catch((e) => console.error(e));
      flushSync();
    } finally { triggering = false; }
    clock.adopt();
    clock.flush();
  }

  const api = {
    version: 1,
    config: {
      id: config.id, title: config.title, variants, themes, devices,
      scenarios: scenarios.map((s) => ({ id: s.id, label: s.label, duration: s.duration ?? 600, check: s.check !== false })),
    },
    ready: null,
    state: () => ({ ...clock.state, scenario: current, variant: p.variant, theme: p.theme, device: p.device }),
    set: (patch = {}) => serial(async () => {
      let remount = false;
      if (patch.theme && patch.theme !== p.theme) { p.theme = patch.theme; applyTheme(p.theme); }
      if (patch.params) p.params = { ...p.params, ...patch.params };
      if (patch.variant && patch.variant !== p.variant) { p.variant = patch.variant; remount = true; }
      if (patch.device && patch.device !== p.device) { p.device = patch.device; remount = true; }
      flushSync();
      // 重挂在逐帧里做（入场过渡走完、停稳），挂好后和首次加载（api.ready）一样交还真实时间：
      // 外框切版本 / 设备后回到「空闲」，人直接在舞台里点，动画要照常走（以前停在手动时钟，点了不动，要先按一次演）
      if (remount) { clock.setManual(true); await mountScene(); await clock.settle(SETTLE_MS); clock.setManual(false); }
      return api.state();
    }),
    reset: () => serial(async () => { await doReset(); return api.state(); }),
    // 逐帧：从头摆好、触发动作，停在第 0 帧（trigger:false 时只摆好不触发，检测要先拍一帧「动作前」）
    prepare: (id, { trigger: fire = true } = {}) => serial(async () => { const sc = await stage(id); if (fire) trigger(sc); return { duration: sc.duration ?? 600, ...api.state() }; }),
    fire: (id) => serial(async () => { const sc = find(id ?? current); if (!sc) throw new Error('没有这个动作：' + id); current = sc.id; trigger(sc); return api.state(); }),
    step: (n = 1, ms = clock.FRAME) => serial(async () => { await clock.run(n * ms, { frame: ms }); return api.state(); }),
    seek: (id, ms) => serial(async () => { const sc = await stage(id); trigger(sc); await clock.run(ms); return api.state(); }),
    // 按指定速度演一遍（1× 时时钟透传，时序和正式版一样）
    play: (id, { scale = 1, busy = false } = {}) => serial(async () => {
      const sc = await stage(id);
      clock.setBusy(busy);
      clock.setScale(scale);
      clock.setManual(false);
      trigger(sc);
      startTicker(sc.duration ?? 600);
      return { duration: sc.duration ?? 600, ...api.state() };
    }),
    clock: (op, ...args) => {
      if (!['setScale', 'setManual', 'setBusy', 'mark'].includes(op)) throw new Error('不支持的时钟操作：' + op);
      clock[op](...args);
      return api.state();
    },
  };

  // —— 给外框报时间：接管时跟着时钟的帧走，透传（1×）时自己用真 rAF 报一阵 ——
  let lastSent = 0, tickerUntil = 0, tickerOn = false;
  const send = (s) => { const n = clock.real.now(); if (n - lastSent < 33) return; lastSent = n; emit('frame', s); };
  clock.onFrame(send);
  function startTicker(ms) {
    tickerUntil = clock.real.now() + ms / Math.max(0.05, clock.state.scale) + 500;
    if (tickerOn) return;
    tickerOn = true;
    const loop = () => {
      if (clock.real.now() > tickerUntil) { tickerOn = false; emit('frame', api.state()); return; }
      if (clock.state.mode === 'pass') send(api.state());
      clock.real.raf(loop);
    };
    clock.real.raf(loop);
  }

  // 舞台里按的快捷键转给外框（焦点在舞台里时外框收不到键盘事件）
  window.addEventListener('keydown', (e) => {
    if (!KEYS.has(e.key) || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t && (t.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]'))) return;
    e.preventDefault();
    emit('key', { key: e.key, shift: e.shiftKey });
  });

  api.ready = (async () => {
    clock.setManual(true);
    await mountScene();
    await clock.settle(SETTLE_MS);
    clock.setManual(false);
    document.documentElement.dataset.kitReady = '1';
    emit('ready', api.state());
  })().catch((e) => { console.error(e); emit('error', { message: String(e?.message || e) }); });

  Object.defineProperty(window, '__demokit', { value: api, configurable: true });
  serve(api);
  return api;
}

function applyTheme(theme) {
  const de = document.documentElement;
  de.dataset.theme = theme;
  de.classList.toggle('dark', theme === 'dark');
  de.style.colorScheme = theme === 'dark' ? 'dark' : 'light';
}

function pick(v, list) { return v && list.includes(v) ? v : list[0]; }

function readFlags() {
  if (window.__kitFrame) return window.__kitFrame;
  const q = new URLSearchParams(location.search);
  let params = null;
  try { params = JSON.parse(q.get('params') || 'null'); } catch {}
  return { variant: q.get('variant'), theme: q.get('theme'), device: q.get('device'), params };
}
