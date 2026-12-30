<script>
  // 这一轮的前沿：小球 + 「正在思考 · 0:12」，永远排在这一轮已有内容的最下面——新的步骤、说明、图都长在它上面，
  // 小球就是「Codex 现在在这儿」。判断（球什么样、写什么、最后一条思考归谁）在 lib/codex/thread/front.js。
  //
  // 小球（.ball data-s）：思考时呼吸 think、跑命令压成闪烁的 `_` exec、等你时停住 wait。
  // 字：正在思考 / 正在处理 / 正在压缩上下文 / 待批准 / 待回复（中性术语）；最后一条是还在写的思考时，写它的小标题，没有小标题的写最后说完的一句（扫着光）；
  //     等批准的那条命令就在正上方、自己写着时不写字，只留停住的球和计时。换字时宽度从旧的弹到新的，后面的计时跟着平移、不跳。
  // 进场：首页发第一句时由标志本体变过来（chrome/hero.js 落地后叫 land）；在线程里接着发时原地弹出来；
  //       打开一条正在跑的线程时直接摆好。
  // 开始回答：小球贴着正文第一行滑到最后一个字后面（thread/fx.js handoff），之后由 .md.streaming::after 那颗领着字走，
  //           这一行收起。跑完：Turn 卸掉它，退场是收起 + 球缩没。
  import { onDestroy, onMount, untrack } from 'svelte';
  import { t } from '../../lib/i18n.js';
  import { rolled, anim, EASE, reduced } from '../../lib/codex/motion.js';
  import { clock } from '../../lib/codex/thread/words.js';
  import { ballState, frontLabel, answering, tokenCount, tokenSpeed } from '../../lib/codex/thread/front.js';
  import { codexPrefs } from '../../lib/codex/prefs.svelte.js';
  import { holdLatest } from '../../lib/codex/thread/thought.js';
  import { handoff } from '../../lib/codex/thread/fx.js';
  import { heroRef } from '../../lib/codex/chrome/hero.js';
  import { watchElapsed } from '../../lib/codex/thread/elapsed.js';

  let { turn, ask = null } = $props();

  let el = $state(null);
  let dotEl = $state(null);
  let txtEl = $state(null);
  let lblEl = $state(null);
  let held = $state(untrack(() => !!heroRef.launch && !heroRef.launch.done));   // 首页那一场还没落地：球和字先藏着（挂上的第一帧就藏）
  let popping = $state(false);    // 弹出来的那一下：呼吸先停，弹完从头开始，接得上

  // 跑完时如果正文已经接手了，这一行退场时也保持收着（不然 answering 一变假，它会先撑开一下再走）
  const away = $derived(answering(turn) || (!turn.live && !!turn.answer));
  const ball = $derived(ballState(turn));
  const now0 = $derived(frontLabel(turn, ask));
  // 压完到这一轮收尾还隔着一小会儿：先不换成「正在思考」，单独压缩的那一轮就此退场；后面真接着想的，过一下再换
  const packing = $derived(now0.key === 'compact');
  let packed = $state(false);
  let wasPacking = false;
  $effect.pre(() => {
    const was = wasPacking;
    wasPacking = packing;
    if (packing || !was) return;
    packed = true;
    const id = setTimeout(() => { packed = false; }, 600);
    return () => { clearTimeout(id); packed = false; };
  });
  const lab = $derived(packed && now0.key === 'think' ? { key: 'compact', head: '' } : now0);
  // 原文思考一秒能写完好几句：每句停够了才换，不然换字动画一直从头重播，字在闪、计时被推来推去
  let line = $state('');
  const lines = holdLatest((s) => { line = s; });
  $effect.pre(() => { lines.push(lab.key === 'line' ? lab.head : ''); });
  onDestroy(lines.stop);
  const label = $derived(
    lab.key === 'none' ? '' : lab.key === 'perm' ? t('待批准') : lab.key === 'ask' ? t('待回复') : lab.key === 'head' ? lab.head
      : lab.key === 'line' && line ? line
      : lab.key === 'compact' ? t('正在压缩上下文')
      : lab.key === 'work' ? t('正在处理') : t('正在思考'),
  );
  const shimmer = $derived(lab.key !== 'perm' && lab.key !== 'ask');
  // 单独压缩的那一轮没有用量可报，不摆两个空的「—」
  const metrics = $derived(lab.key !== 'compact' || !!turn.turnUsage);

  // 收起或滚出视口后，不再为不可见的秒数做数字翻滚。
  let now = $state(Date.now());
  let outside = $state(false);
  $effect(() => {
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => { outside = !entries.at(-1).isIntersecting; });
    io.observe(el);
    return () => io.disconnect();
  });
  $effect(() => {
    if (!away && !held && !outside) return watchElapsed(turn.startedAt, (ms) => { now = ms; });
  });
  const elapsed = $derived(clock(now - (turn.startedAt || now)));

  /* ---------------- 进场 ---------------- */

  // 刚发出去的这一轮（不是打开旧线程、也不是重连接上的）才演
  const fresh = untrack(() => turn.live && turn.startedAt && Date.now() - turn.startedAt < 2500);

  /** 弹出来：从无到有（在线程里接着发）；bloom = 落地那一下从原大小鼓一下再回来（首页变过来的那颗，接得上影子的大小）。 */
  function pop(delay = 0, bloom = false) {
    if (!dotEl || reduced()) return;
    popping = true;
    const kf = bloom
      ? [{ transform: 'scale(1)' }, { transform: 'scale(1.24)', offset: 0.32 }, { transform: 'scale(1)' }]
      : [{ transform: 'scale(0)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }];
    const a = anim(dotEl, kf, { dur: bloom ? 440 : 460, ease: bloom ? EASE.out : EASE.pop, delay });
    const end = () => { popping = false; };
    a ? a.finished.then(end, end) : end();
  }
  function reveal(delay = 0) {
    if (!txtEl || reduced()) return;
    anim(txtEl, [
      { opacity: 0, transform: 'translateX(-8px)', clipPath: 'inset(0 100% 0 0)' },
      { opacity: 1, transform: 'none', clipPath: 'inset(0 0% 0 0)' },
    ], { dur: 420, ease: EASE.out, delay });
  }

  onMount(() => {
    const L = heroRef.launch;
    if (L && !L.done) {
      // 首页发第一句：标志正在变过来，落地那一刻接手——球从影子的大小鼓一下再回来，字从球里展开
      held = true;
      L.land = () => { held = false; pop(0, true); reveal(40); };
      return;
    }
    held = false;
    if (fresh) { pop(160); reveal(240); }
  });

  /* ---------------- 换字：宽度从旧的弹到新的 ---------------- */

  let w0 = 0;
  $effect.pre(() => {
    label;
    w0 = untrack(() => !away && !held && !outside && lblEl ? lblEl.getBoundingClientRect().width : 0);
  });
  let lastLabel = untrack(() => label);
  $effect(() => {
    const l = label;
    if (l === lastLabel) return;
    lastLabel = l;
    if (!lblEl || reduced() || held || away || outside) return;
    const w1 = lblEl.getBoundingClientRect().width;
    if (w0 && Math.abs(w1 - w0) > 0.5) anim(lblEl, [{ width: w0 + 'px' }, { width: w1 + 'px' }], { dur: 360, ease: EASE.soft });
    anim(lblEl, [{ opacity: 0.2, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { dur: 300, ease: EASE.soft });
  });

  /* ---------------- 开始回答：小球就近交给正文末尾 ---------------- */

  let wasAway = untrack(() => away);
  $effect(() => {
    const a = away;
    if (a && !wasAway) untrack(passBall);
    wasAway = a;
  });

  function passBall() {
    if (reduced() || held || document.visibilityState !== 'visible' || !dotEl || !el) return;
    const md = el.parentElement?.querySelector(':scope > .md.answer');
    if (!md) return;
    // 正文刚插在前沿上面、把这一行顶下去了一截：你眼里球还在原来那一行（= 正文现在的顶）
    const r = dotEl.getBoundingClientRect();
    const shift = el.getBoundingClientRect().top - md.getBoundingClientRect().top;
    handoff({ x: r.left + r.width / 2, y: r.top + r.height / 2 - shift, size: 9 }, md);
  }

  /* ---------------- 退场（Turn 在跑完时卸掉这一行） ---------------- */

  /** 收起 + 球缩没：高度和上面那道间距一起收，字先淡（退场短、加速）。已经因为回答收起的，不再演。 */
  function leave(node) {
    const h = node.offsetHeight;
    if (!h || reduced() || node.classList.contains('away')) return { duration: 0 };
    const dot = node.querySelector('.ball i');
    if (dot) anim(dot, [{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(0)', opacity: 0 }], { dur: 200, ease: EASE.in, keep: true });
    return {
      duration: 300,
      css: (u) => {
        const e = u * u * (3 - 2 * u);
        return `height:${(h * e).toFixed(2)}px;margin-top:${(-10 * (1 - e)).toFixed(2)}px;opacity:${Math.min(1, u * 1.6).toFixed(3)};overflow:hidden`;
      },
    };
  }
</script>

<div class="front" class:away class:held class:outside bind:this={el} out:leave aria-live="off">
  <div class="f-in"><div class="f-row">
    <span class="ball" data-s={ball}><i class:popping bind:this={dotEl}></i></span>
    <span class="f-txt" bind:this={txtEl}>
      <!-- 字和后面那个「·」一起量宽、一起伸缩：没有字时（等批准）只剩计时，往左平移过去 -->
      <span class="f-lbl" bind:this={lblEl}>{#if label}<span class="l" class:shimmer>{label}</span><span class="sep">·</span>{/if}</span>
      <span class="tm roll t" use:rolled={elapsed}></span>
      {#if metrics && codexPrefs.tokenUsage}
        <span class="f-metric" title={t('本轮 Token 消耗') + ' · ' + (turn.turnUsage?.totalTokens ?? '—')}>
          <span class="sep">·</span>{tokenCount(turn.turnUsage?.totalTokens)} tok
        </span>
      {/if}
      {#if metrics && codexPrefs.tokenSpeed}
        <span class="f-metric" title={t('Token 平均输出速度')}>
          <span class="sep">·</span>{tokenSpeed(turn.turnUsage)} tok/s
        </span>
      {/if}
    </span>
  </div></div>
</div>
