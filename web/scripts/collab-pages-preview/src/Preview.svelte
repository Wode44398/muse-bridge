<script>
  // 分页里的工作组 · 预览页（只给施工与验收时对照样稿用，不进正式构建）：把共用组件（components/collab/inpage）放进四个分页
  // 各自的配色里看。数据是真的协作 store，经调试口喂回放台的页内夹具（stage.js）；四个分页画的是替身（Stage.svelte）。
  // 地址参数（都可以不给）：
  //   host=claude|codex|agy|dimensio   看哪一家的分页          theme=dark|light
  //   scene=run|bg|need|done|idle|seen|vacant|many|prefix   场景：运行中 / 后台进展 / 待处理 / 全部回报 / 没有工作组 / 全部回报 · 已读 / 规划者空缺 / 成员多于 8 个 / 成员标题同开头
  //   phone=1  手机宽度的排法（侧栏是抽屉）；缺省按视口宽 < 760      drawer=1  手机抽屉开着
  //   pop=1    协作芯片的卡开着          fold=1   协作空间那个文件夹收起（文件夹行上出计数）
  //   view=gallery  状态一览：行的各种状态、往来卡的各种样子（不画分页的替身）
  //   bare=1   不画控制条（截图用）       lang=en  英文
  // 控制台 / 无头驱动：window.__pp（见 onMount）。
  // i18n-ignore-file（开发专用页）
  import { onMount } from 'svelte';
  import Stage from './Stage.svelte';
  import Gallery from './Gallery.svelte';
  import { SCENES, load, loadGallery, sourceFor, act } from './stage.js';

  const q = new URLSearchParams(location.search);
  const HOSTS = [['claude', 'Claude'], ['codex', 'Codex'], ['agy', 'Antigravity'], ['dimensio', 'dimensio']];
  const pick = (v, list, d) => (list.includes(v) ? v : d);
  let host = $state(pick(q.get('host'), HOSTS.map((h) => h[0]), 'claude'));
  let dark = $state(q.get('theme') !== 'light');
  const scene0 = pick(q.get('scene'), Object.keys(SCENES), 'need');
  let sceneKey = $state(scene0);
  const view = q.get('view') === 'gallery' ? 'gallery' : 'page';     // 两种视图靠换地址切，页面里不变
  let vw = $state(innerWidth);
  let phoneOver = $state(q.get('phone') === '1' ? true : q.get('phone') === '0' ? false : null);
  const phone = $derived(phoneOver ?? vw < 760);
  const bare = q.get('bare') === '1';
  let drawer = $state(q.get('drawer') === '1');
  let pop = $state(q.get('pop') === '1');
  let folded = $state(q.get('fold') === '1');
  // 各家分页里打开着哪条会话（'' = 场景给的那一条）
  let open = $state({ claude: '', codex: '', agy: '', dimensio: '' });

  const galleryKey = view === 'gallery' ? loadGallery() : '';
  let scene = $state.raw(view === 'gallery' ? null : load(scene0));
  // 点了别家的会话：切到那一家的替身、落在那条会话上（正式版是 openAgentSession 的纵深淡换）
  const source = sourceFor((o) => { if (view !== 'page') return; pop = false; drawer = false; open[o.agent] = o.sessionId || ''; host = o.agent; });

  function pickScene(k) { sceneKey = k; open = { claude: '', codex: '', agy: '', dimensio: '' }; pop = false; scene = load(k); }
  function pickHost(h) { host = h; pop = false; drawer = false; }

  onMount(() => {
    const onR = () => { vw = innerWidth; };
    addEventListener('resize', onR);
    window.__pp = {
      ready: true, source, act,
      set(o) {
        if (o.scene && o.scene !== sceneKey) pickScene(o.scene);
        if (o.host) host = o.host;
        if ('dark' in o) dark = !!o.dark;
        if ('phone' in o) phoneOver = o.phone;
        if ('drawer' in o) drawer = !!o.drawer;
        if ('pop' in o) pop = !!o.pop;
        if ('fold' in o) folded = !!o.fold;
        if ('open' in o) open[host] = o.open || '';
      },
      state: () => ({ host, dark, scene: sceneKey, phone, drawer, pop, folded, opened: source.opened }),
    };
    return () => removeEventListener('resize', onR);
  });
</script>

<div class="pv" class:bare class:lit={!dark}>
  {#if !bare}
    <header class="bar">
      <h1>分页里的工作组<small>共用组件预览</small></h1>
      <div class="seg" role="group" aria-label="分页">
        {#each HOSTS as [k, label] (k)}<button type="button" class:on={host === k} onclick={() => pickHost(k)}>{label}</button>{/each}
      </div>
      {#if view === 'page'}
        <div class="seg" role="group" aria-label="场景">
          {#each Object.entries(SCENES) as [k, label] (k)}<button type="button" class:on={sceneKey === k} onclick={() => pickScene(k)}>{label}</button>{/each}
        </div>
        <div class="seg" role="group" aria-label="设备">
          <button type="button" class:on={!phone} onclick={() => (phoneOver = false)}>电脑</button>
          <button type="button" class:on={phone} onclick={() => (phoneOver = true)}>手机</button>
        </div>
      {/if}
      <div class="seg" role="group" aria-label="明暗">
        <button type="button" class:on={dark} onclick={() => (dark = true)}>深色</button>
        <button type="button" class:on={!dark} onclick={() => (dark = false)}>浅色</button>
      </div>
      {#if view === 'page'}
        <div class="seg" role="group" aria-label="开合">
          <button type="button" class:on={folded} onclick={() => (folded = !folded)}>文件夹收起</button>
          <button type="button" class:on={pop} onclick={() => (pop = !pop)}>芯片的卡</button>
          {#if phone}<button type="button" class:on={drawer} onclick={() => (drawer = !drawer)}>抽屉</button>{/if}
        </div>
      {/if}
      <a class="lnk" href={view === 'page' ? `?view=gallery&host=${host}&theme=${dark ? 'dark' : 'light'}` : `?host=${host}&theme=${dark ? 'dark' : 'light'}`}>{view === 'page' ? '状态一览' : '回到分页'}</a>
    </header>
  {/if}

  <main class="main">
    {#if view === 'gallery'}
      <Gallery {host} {dark} spaceKey={galleryKey} {source} />
    {:else}
      <div class="stage" class:frame={!bare} class:tall={phone && !bare} style:width={bare ? '100%' : phone ? '393px' : 'min(1240px, calc(100vw - 40px))'} style:height={bare ? '100%' : phone ? '800px' : '700px'}>
        {#key host + (phone ? 'p' : 'd')}
          <Stage agent={host} {scene} {source} {dark} {phone} bind:open={open[host]} bind:drawer bind:pop bind:folded />
        {/key}
      </div>
    {/if}
  </main>
</div>

<style>
  :global(html, body) { margin: 0; height: 100%; }
  :global(body) { background: #111110; }
  :global(*) { box-sizing: border-box; }
  .pv { min-height: 100%; --ui: #ebe7df; --ui2: rgba(235, 231, 223, .62); --rule: rgba(235, 231, 223, .1); --chipx: rgba(235, 231, 223, .08); --chipx-on: rgba(235, 231, 223, .92); --chipx-ink: #151412;
        background: #111110; color: var(--ui); font-family: system-ui, -apple-system, "PingFang SC", "Segoe UI", "Microsoft YaHei", sans-serif; }
  .pv.lit { --ui: #1d1b18; --ui2: rgba(29, 27, 24, .62); --rule: rgba(29, 27, 24, .1); --chipx: rgba(29, 27, 24, .06); --chipx-on: #1d1b18; --chipx-ink: #f6f3ec; background: #e9e7e1; }
  .pv.bare { position: fixed; inset: 0; min-height: 0; }
  .bar { position: sticky; top: 0; z-index: 50; display: flex; align-items: center; gap: 8px 12px; flex-wrap: wrap; padding: 10px 20px; background: inherit; }
  h1 { margin: 0 8px 0 0; font-size: 16px; line-height: 22px; font-weight: 650; white-space: nowrap; }
  h1 small { margin-left: 8px; font-size: 12.5px; font-weight: 400; color: var(--ui2); }
  .seg { display: inline-flex; padding: 2px; border-radius: 17px; background: var(--chipx); }
  .seg button { height: 28px; padding: 0 10px; border: 0; border-radius: 14px; background: none; color: var(--ui2); font: inherit; font-size: 12.5px; cursor: pointer; white-space: nowrap; }
  .seg button.on { background: var(--chipx-on); color: var(--chipx-ink); font-weight: 600; }
  .lnk { color: var(--ui2); font-size: 12.5px; }
  .main { display: flex; justify-content: center; padding: 6px 20px 28px; }
  .bare .main { padding: 0; height: 100%; }
  .stage { flex: none; display: grid; overflow: hidden; isolation: isolate; }
  .stage.frame { border-radius: 16px; box-shadow: 0 0 0 1px var(--rule), 0 30px 80px rgba(0, 0, 0, .35); }
  .stage.tall { border-radius: 34px; }
</style>
