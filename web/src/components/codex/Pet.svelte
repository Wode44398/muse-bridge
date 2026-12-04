<script>
  // 吉祥物（可选，默认关）：住在输入栏上沿，用官方桌面版精灵图的原始帧。引擎在 lib/codexPet/（不依赖 Svelte），这里只接线：
  //   · 当前线程 → 心情（思考托腮、看文件张望、跑命令敲电脑、改文件冒 + −、写回答跟着吐字、等你批准、压缩上下文、额度用完打盹）
  //     和一下子的事（发出去、你批准了、跑完、出错、停下），判定见 lib/codexPet/detect.js；
  //   · 输入框打字（他看你打，一直打他也掏电脑陪你敲）、输入栏上方叠的卡片高度（站到卡片上）、减少动态效果、安静一点；
  //   · 长按 / 右键出节目单（PetMenu.svelte），点他轻震一下。
  // 不跟着鼠标指针转头（2026-12-03 维护者定）。精灵图取不到（没装桌面版、Linux、云端）就不出现。
  import { untrack } from 'svelte';
  import { t } from '../../lib/i18n.js';
  import { current } from '../../lib/codex/store.svelte.js';
  import { codexPrefs, setCodexPref } from '../../lib/codex/prefs.svelte.js';
  import { assetUrl } from '../../lib/codex/assets.js';
  import { reduced } from '../../lib/codex/motion.js';
  import { haptic } from '../../lib/codex/feedback.js';
  import { openPop, closePop } from '../../lib/codex/ui.svelte.js';
  import { CodexPet } from '../../lib/codexPet/engine.js';
  import { measureSheet } from '../../lib/codexPet/measure.js';
  import { petMood, petSnap, petEvents, MoodGate } from '../../lib/codexPet/detect.js';
  import PetMenu from './PetMenu.svelte';

  /** host：输入栏外框（.comp-wrap），他那一层挂在里面；input：输入框；lift：输入栏上方叠的卡片有多高；
      mode：输入栏是 input 还是 ask（审批 / 提问面板，这时托盘滑走了） */
  let { host = null, input = null, lift = 0, mode = 'input' } = $props();

  let pet = $state.raw(null);
  let sheet = $state.raw(null);      // { name, url, meta }

  // 当前角色的精灵图和量好的尺寸
  $effect(() => {
    const name = codexPrefs.petName;
    if (!codexPrefs.pet) return;
    let live = true;
    (async () => {
      const url = await assetUrl('pet', name);
      if (!live) return;
      if (!url) { sheet = null; return; }
      const meta = await measureSheet(url);
      if (live) sheet = { name, url, meta };
    })();
    return () => { live = false; };
  });

  const small = (w) => w <= 640;

  // 开了、图到了、宿主在：建引擎；换角色走 setPet（一团烟里换人）
  $effect(() => {
    const s = sheet, h = host, want = codexPrefs.pet;
    if (!want || !s || !h) return;
    untrack(() => {
      if (pet) { if (pet.pet !== s.name || pet.url !== s.url) pet.setPet(s.name, { url: s.url, meta: s.meta }); return; }
      const p = new CodexPet({
        host: h,
        root: h.closest('.cx') || h,
        pet: s.name, url: s.url, meta: s.meta,
        label: t('吉祥物'),
        sizeFor: (w) => (small(w) ? 50 : 60),
        rightFor: (w) => (small(w) ? 18 : 26),
        quiet: codexPrefs.petQuiet,
        reduced: reduced(),
        onTap: () => { haptic('tick'); closePop('pet'); },
        onMenu: (el) => { haptic('tick'); openPop('pet', el); },
      });
      p.setLift(ground(lift, mode, h));
      p.setMood(gate.mood);
      p.appear();
      pet = p;
      if (import.meta.env.DEV) window.__codexPet = p;
    });
  });
  // 关了（设置里、或者节目单里收起）：拆掉
  $effect(() => {
    if (codexPrefs.pet && host) return;
    untrack(() => { if (pet) { pet.destroy(); pet = null; closePop('pet'); } });
  });
  $effect(() => () => { pet?.destroy(); pet = null; });

  // 他脚下那条线：上方叠着卡片就站卡片上；没有卡片、托盘又滑走了（审批 / 提问面板）就站到面板顶上，不悬在托盘原来的高度
  function ground(l, m, h) {
    if (l > 0 || m !== 'ask') return l;
    const c = h?.querySelector(':scope > .comp');
    return c ? -c.offsetTop : l;
  }
  $effect(() => { const p = pet, g = ground(lift, mode, host); untrack(() => p?.setLift(g)); });
  $effect(() => { const q = codexPrefs.petQuiet; untrack(() => pet?.setQuiet(q)); });

  // 系统的「减少动态效果」中途切换
  $effect(() => {
    if (!pet) return;
    let mq;
    try { mq = matchMedia('(prefers-reduced-motion: reduce)'); } catch { return; }
    const on = () => pet?.setReduced(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  });

  // ---------------------------------------------------------------- 线程 → 心情与一下子的事
  const thread = $derived(current());
  const gate = new MoodGate();          // Codex 一两秒换一步时不跟每一下，跟这一阵的主活儿（lib/petTempo.js）
  let prevSnap = null;
  let regate = $state(0);
  let gateT = 0;

  $effect(() => {
    void regate;
    const th = thread;
    const want = petMood(th);
    const snap = petSnap(th);
    untrack(() => {
      const now = performance.now();
      const g = gate.next(want, now);
      clearTimeout(gateT);
      if (g.wait > 0) gateT = setTimeout(() => { regate++; }, g.wait + 20);
      const evs = petEvents(prevSnap, snap);
      prevSnap = snap;
      if (!pet) return;
      pet.setMood(g.mood);
      for (const e of evs) pet.event(e.name, e);
    });
  });
  $effect(() => () => clearTimeout(gateT));

  // ---------------------------------------------------------------- 打字
  $effect(() => {
    const el = input, p = pet;
    if (!el || !p) return;
    const on = () => {
      const r = el.getBoundingClientRect();
      const end = el.selectionStart ?? el.value.length;
      const line = el.value.slice(el.value.lastIndexOf('\n', end - 1) + 1, end);
      p.event('typing', { at: { x: r.left + Math.min(r.width - 10, 14 + line.length * 8), y: r.top + 12 } });
    };
    el.addEventListener('input', on);
    return () => el.removeEventListener('input', on);
  });

  // ---------------------------------------------------------------- 节目单
  function play(name) { pet?.program(name, { pri: 2 }); }
  async function hideAll() {
    if (pet) await pet.disappear();
    setCodexPref('pet', false);
  }
</script>

{#if pet}
  <PetMenu onplay={play} onhide={hideAll} />
{/if}
