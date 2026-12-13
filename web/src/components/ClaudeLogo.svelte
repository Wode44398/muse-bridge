<script module>
  // 条带缓存必须是【模块级】——Thread 里每条消息一个 logo 实例，不能各自重复取同一组条带。
  // 值是 Promise<{ url, ratio } | null>：条带取一次转成本页的 blob 地址当遮罩用（切换相位时同一帧就能换上），
  // ratio = 视框高 / 宽（条带的高按它算，和以前「宽占满、高随比例」的排法一致）。
  const stripCache = new Map();
  // 首次进入任何循环运行态时，顺手预取其余循环条带（见 run）。否则相位切换（如 thinking→orbiting）要现取新条带，
  // 星标会冻住几百 ms。预取后切换在同一帧内完成。
  let loopsPreloaded = false;
</script>

<script>
  // Claude 星标：原版竖向条带（清单 data.marks.strips = { 名字: { file, frames, speed, loop } }，
  // 图在 logo-animations/strips/<file>.svg），用 Web Animations API 逐帧播；静止 = static 条带第 0 帧。
  // 条带当 CSS 遮罩用（底色 = currentColor），不把取来的 SVG 塞进页面。
  // `color` 给颜色；`interactive`：点一下播一次 tickle 彩蛋，然后回到原状态。
  // `onpress(el)`：点击时额外回调，参数是标志按钮本身（Claude 页拿它当明暗换场的波心；运行态点了也照样触发，只是不播彩蛋）。
  // NB: the prop is `anim`, NOT `state` (which collides with the $state rune).
  import { MARKS } from '../visuals/data.js';
  // 条带动画原件（visuals/logo-animations/strips/<file>.svg），vite 收进产物
  const STRIPS = import.meta.glob('../visuals/logo-animations/strips/*.svg', { eager: true, query: '?url', import: 'default' });

  let { anim = 'static', size = 30, color = 'var(--coral)', interactive = false, onpress = null } = $props();

  const ANIM = MARKS.strips;

  // 原版条带的帧是首尾紧贴的（地球那几帧的圆环直接顶着帧格上下边），窗口一落在小数像素上，相邻帧的边就会渗进来；
  // 以前靠 .clogo 的 clip-path: inset(.5px 0) 削掉上下各半像素来挡，代价是把顶边的笔画一起削平（维护者 12-06：
  // 「思考动画下面被切了一小节」）。现在取来后重排一遍：每帧用嵌套 svg 的视框单独裁好，帧与帧之间留出 GAP 的空白，
  // 渗进窗口的只有空白，不用再削边。返回 { url, ratio, pitch, gap }：ratio = 新条带高 / 宽，
  // pitch / gap = 每格高度、帧上方空白占新条带总高的比例（run 里换算成 translateY 百分比）。
  const GAP = 0.15;   // 每帧上下各留帧高的 15%：18px 的标记里也超过 2 个设备像素
  // 缓存键带帧数：重排结果依赖帧数，只按 file 存会让先到的那次（哪怕帧数不对）污染后面所有人
  function loadStrip(file, frames) {
    const nf = Math.max(1, Math.floor(Number(frames)) || 1);
    const key = `${file}|${nf}`;
    if (!stripCache.has(key)) {
      stripCache.set(key, fetch(STRIPS[`../visuals/logo-animations/strips/${file}.svg`])
        .then((r) => (r.ok ? r.text() : ''))
        .then((txt) => {
          const vb = /viewBox="\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*"/.exec(txt);
          const open = /<svg[^>]*>/.exec(txt), close = txt.lastIndexOf('</svg>');
          if (!vb || !open || close < 0) return null;
          const W = Number(vb[1]), H = Number(vb[2]), n = nf;
          if (!(W > 0 && H > 0)) return null;
          const body = txt.slice(open.index + open[0].length, close);
          const fh = H / n, g = fh * GAP, P = fh + 2 * g;
          let cells = '';
          for (let i = 0; i < n; i++) {
            cells += `<svg x="0" y="${i * P + g}" width="${W}" height="${fh}" viewBox="0 ${i * fh} ${W} ${fh}" overflow="hidden"><use href="#s" xlink:href="#s"/></svg>`;
          }
          const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${W} ${n * P}"><defs><g id="s">${body}</g></defs>${cells}</svg>`;
          return { url: URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })), ratio: (n * P) / W, pitch: 100 / n, gap: (g / (n * P)) * 100 };
        })
        .catch(() => null));
    }
    return stripCache.get(key);
  }

  let inner = $state();
  let player = null;
  let playing = false; // a one-shot (tickle) is in flight; don't let the effect interrupt it
  let gen = 0;         // run() 代际：anim 快速切换时，慢加载的旧次完成后直接丢弃，不覆盖新动画

  // 第 t 帧的位移：跳过帧上方的空白 gap，再按格高 pitch 往下数（都是占条带总高的百分比）
  const shift = (sp, n, t) => `translateY(-${(sp ? sp.gap : 0) + t * (sp ? sp.pitch : 100 / n)}%)`;
  const keyframes = (sp, n) => Array.from({ length: n }, (_, t) => ({ transform: shift(sp, n, t) }));

  async function run(tbl, name, once) {
    const g = ++gen;
    const a = tbl[name] || tbl.static;
    if (!a) return;
    if (a.loop && !loopsPreloaded) {
      loopsPreloaded = true;
      for (const n of ['thinking', 'writing', 'orbiting', 'shimmer', 'waiting']) if (tbl[n]) loadStrip(tbl[n].file, tbl[n].frames);
    }
    const frames = Math.max(1, Number(a.frames) || 1);
    const sp = await loadStrip(a.file, frames);
    if (g !== gen || !inner) return;
    inner.style.height = (sp ? sp.ratio : frames) * 100 + '%';
    const m = sp ? `url("${sp.url}")` : 'none';
    inner.style.webkitMaskImage = m;
    inner.style.maskImage = m;
    if (player) { player.cancel(); player = null; }
    if (name === 'static') { inner.style.transform = shift(sp, frames, 0); playing = false; return; }
    player = inner.animate(keyframes(sp, frames), { duration: a.speed * frames, iterations: once ? 1 : (a.loop ? Infinity : 1), easing: `steps(${frames}, jump-none)` });
    if (once) { playing = true; player.onfinish = () => { playing = false; run(tbl, anim, false); }; }
  }

  function tickle(e) {
    onpress?.(e?.currentTarget ?? null);
    // 循环运行态（thinking/writing/orbiting/shimmer/waiting）不接彩蛋：状态动画不被点断。
    const tbl = ANIM;
    if (!tbl || !interactive || playing || (tbl[anim] && tbl[anim].loop)) return;
    run(tbl, 'tickle', true);
  }

  $effect(() => {
    const a = anim, tbl = ANIM, el = inner;
    if (!tbl || !el) return;
    if (!playing) run(tbl, a, false);
    return () => { if (player) player.cancel(); };
  });
</script>

{#if interactive}
  <button class="clogo interactive" style="width:{size}px;height:{size}px;color:{color}" onclick={tickle} aria-label="Claude">
    <span class="strip" bind:this={inner}></span>
  </button>
{:else}
  <span class="clogo" style="width:{size}px;height:{size}px;color:{color}">
    <span class="strip" bind:this={inner}></span>
  </span>
{/if}

<style>
  .clogo { display: inline-block; overflow: hidden; line-height: 0; flex: none; padding: 0; border: none; background: none; }
  .clogo.interactive { cursor: pointer; }
  /* 条带：宽 = 方框，高按条带视框比例（run 里设）；底色跟 color，形状来自遮罩 */
  .strip { display: block; width: 100%; height: 100%; background: currentColor; will-change: transform;
    -webkit-mask-repeat: no-repeat; mask-repeat: no-repeat; -webkit-mask-size: 100% 100%; mask-size: 100% 100%; }
</style>
