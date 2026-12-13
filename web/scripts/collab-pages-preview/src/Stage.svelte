<script>
  // 一个分页的替身：侧栏、顶栏、对话、输入框照各页正式版的版式画一个轮廓（配色是各页自己的令牌，见 hosts.css），
  // 只为看共用的那几样放进去之后的样子——侧栏里的工作组块（SideGroups）、文件夹行的标识（SpaceBadge）、
  // 对话里的往来卡（RelayCard）、输入框上的协作芯片与它的卡（CollabChip / CollabPop）。这几样用的是正式版的原件，
  // 接法也是四个分页接入时要照的那一套：
  //   · 侧栏：把每个文件夹的全部会话交给 planPage 问怎么摆，arrangeRows 排成要画的东西（块算一行），块用 SideGroups 画；
  //   · 文件夹行：planPage 给的 space 交给 SpaceBadge，文件夹收起时 counts 为真；
  //   · 对话：带信封的原文经 relayItems 换成条目，派出去的经 outItem，一轮回答之后经 reportsForTurns 出「已回报」；
  //   · 输入框：CollabChip 绑出锚点，CollabPop 挂在输入区那一列上（相对定位、不裁切）。
  // 其余（导航、型号、工具摘要行、批准与提问的卡）都是静物。
  // i18n-ignore-file（开发专用页）
  import { onMount } from 'svelte';
  import { slide } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import ClaudeCodeWordmark from '../../../src/components/claude/ClaudeCodeWordmark.svelte';
  import Mark from '../../../src/components/collab/Mark.svelte';
  import Glyph from '../../../src/components/collab/inpage/Glyph.svelte';
  import SideGroups from '../../../src/components/collab/inpage/SideGroups.svelte';
  import SpaceBadge from '../../../src/components/collab/inpage/SpaceBadge.svelte';
  import RelayCard from '../../../src/components/collab/inpage/RelayCard.svelte';
  import CollabChip from '../../../src/components/collab/inpage/CollabChip.svelte';
  import CollabPop from '../../../src/components/collab/inpage/CollabPop.svelte';
  import { usePages, planPage, arrangeRows, spaceOf } from '../../../src/lib/collab/pages.svelte.js';
  import { relayItems, outItem, sentItem, reportsForTurns } from '../../../src/lib/collab/relayCore.js';
  import { agentName } from '../../../src/lib/collab/agents.js';
  import { renderMarkdown } from '../../../src/lib/md.js';

  // agent：这是哪一家的分页；scene：stage.js 的 load() 给的场景；source：共用组件的数据来源（stage.js 的 sourceFor）。
  // open：本页打开着的会话 id（可绑定）；drawer / pop / folded：手机抽屉、芯片的卡、协作空间那个文件夹收起（都可绑定，截图时由外面拨）。
  let { agent = 'claude', scene, source, dark = true, phone = false, open = $bindable(''), drawer = $bindable(false), pop = $bindable(false),
        folded = $bindable(false) } = $props();

  onMount(() => usePages());          // 各页的侧栏 / 输入框挂载时调的那一下
  const HOST = { claude: 'cc-tone', agy: 'agy-root', codex: 'cx', dimensio: 'hxroot' };
  const page = $derived(scene.pages[agent] || { open: '', folders: [] });
  const folders = $derived(page.folders);
  // ① 先套摆法：每个文件夹的【全部】会话 id 一次交进去
  const plans = $derived(planPage(agent, folders.map((f) => ({ id: f.id, path: f.path, ids: f.rows.map((r) => r.id) }))));
  const sid = $derived(open || page.open);
  const curFolder = $derived(folders.find((f) => f.rows.some((r) => r.id === sid)) || folders[0] || null);
  const cur = $derived(curFolder ? curFolder.rows.find((r) => r.id === sid) || null : null);
  // 这条会话所在的文件夹是不是协作空间：是才有芯片
  const space = $derived(curFolder ? spaceOf(agent, { id: curFolder.id, path: curFolder.path }) : null);
  // 本页打开的是不是场景里那条带对话的会话（工作组里的那一条）；别的会话只画一句占位
  const feed = $derived(sid === page.open ? scene.feeds[agent] || [] : [{ k: 'user', text: cur ? cur.title : '' }, { k: 'text', text: space ? '这条会话不在任何工作组里。输入框上的协作芯片仍然在：点开能看到这个协作空间里的工作组。' : '这个文件夹没有开启协作，输入框上不出现协作芯片。' }]);
  // 对话：带信封的原文 → 条目；由转来卡开头的那一轮，回答之后看台账出「已回报」
  const shown = $derived.by(() => {
    const out = [];
    let turn = null;
    for (const f of feed) {
      if (f.k === 'relay') {
        const r = relayItems(f.text, { host: agent });
        for (const item of r.items) { out.push({ k: 'card', item }); if (item.k === 'in') turn = item; }
        if (r.rest) out.push({ k: 'user', text: r.rest });
      } else if (f.k === 'out') { const item = outItem(f.rows); if (item) out.push({ k: 'card', item }); }
      else if (f.k === 'answer') {
        out.push({ k: 'text', text: f.text });
        const [done] = turn ? reportsForTurns([{ from: turn.from, call: turn.call }], source.callsOf(agent, sid)) : [null];
        const item = sentItem(done);
        if (item) out.push({ k: 'card', item });
      } else out.push(f);
    }
    return out;
  });

  let fold = $state({});               // 哪几个文件夹收起了（协作空间那个由外面的 folded 管）
  const isShut = (f, i) => (plans[i] && plans[i].space ? folded : !!fold[f.id]);
  const toggleFolder = (f, i) => { if (plans[i] && plans[i].space) folded = !folded; else fold[f.id] = !fold[f.id]; };
  // 本页这一家的会话：页面自己的打开函数（这里就是换一下选中的会话、收抽屉）
  function openOwn(id) { open = id; drawer = false; pop = false; }
  let menu = $state('');               // 长按 / 右键了哪一条（预览页只记下来显示，正式版在那一点开各页的会话菜单）
  const onMenu = (target) => { menu = `${agentName(target.agent)} · ${target.sessionId.slice(0, 8)}${target.mine === false ? '（别家）' : ''}`; };
  let chipEl = $state(null);
  let scroller = $state();
  $effect(() => { shown.length; if (scroller) requestAnimationFrame(() => { scroller.scrollTop = scroller.scrollHeight; }); });

  const TOOLS = { claude: (n) => `Ran ${n} commands, read a file`, codex: () => '工作了 20 秒', agy: (n) => `读取 2 个文件 · ${n} 步`, dimensio: (n) => `读取了 2 个文件，用了 ${n} 个工具` };
  const PLACEHOLDER = { claude: '发消息…', codex: '要求后续更改', agy: '继续对话，键入 / 使用命令', dimensio: '继续说点什么' };
  const MODEL = { claude: ['Fable 5.2', 'Max'], codex: ['GPT-6.1-Sol', 'Medium'], agy: ['Gemini 4 Hydrogen', 'high'], dimensio: ['DeepSeek-V4.1-Flash', 'high'] };
</script>

{#snippet ico(k)}
  <svg class="ic" viewBox="0 0 16 16" aria-hidden="true">
    {#if k === 'side'}<rect x="2" y="3" width="12" height="10" rx="2.6" /><path d="M6.2 3.2v9.6" />
    {:else if k === 'pen'}<path d="M9.8 3.2 12.8 6.2 6 13H3v-3Z" />
    {:else if k === 'search'}<circle cx="7" cy="7" r="4" /><path d="M10.1 10.1 13 13" />
    {:else if k === 'folder'}<path d="M2.5 5.2a1.4 1.4 0 0 1 1.4-1.4h2.4l1.4 1.6h4.4a1.4 1.4 0 0 1 1.4 1.4v4.4a1.4 1.4 0 0 1-1.4 1.4H3.9a1.4 1.4 0 0 1-1.4-1.4Z" />
    {:else if k === 'chevD'}<path d="m4.2 6.2 3.8 3.8 3.8-3.8" />
    {:else if k === 'plus'}<path d="M8 3.5v9M3.5 8h9" />
    {:else if k === 'clock'}<circle cx="8" cy="8" r="5.2" /><path d="M8 5.2V8l2 1.2" />
    {:else if k === 'menu'}<path d="M3 5h10M3 8h10M3 11h10" />
    {:else if k === 'up'}<path d="M8 12.5v-9M4.4 7 8 3.4 11.6 7" />
    {:else if k === 'branch'}<circle cx="5" cy="4.2" r="1.4" /><circle cx="5" cy="11.8" r="1.4" /><circle cx="11" cy="5.6" r="1.4" /><path d="M5 5.6v4.8M11 7c0 2.2-6 1.2-6 3.4" />
    {:else if k === 'device'}<rect x="2.5" y="3.5" width="11" height="7" rx="1.4" /><path d="M6 13h4M8 10.5V13" />
    {:else if k === 'home'}<path d="M3 7.5 8 3.5l5 4v5a.9.9 0 0 1-.9.9H3.9a.9.9 0 0 1-.9-.9Z" />
    {:else if k === 'back'}<path d="M9.5 4 5.5 8l4 4" />
    {:else if k === 'chat'}<path d="M3 4.6A1.6 1.6 0 0 1 4.6 3h6.8A1.6 1.6 0 0 1 13 4.6v4.8a1.6 1.6 0 0 1-1.6 1.6H7.2L4.4 13v-2H4.6A1.6 1.6 0 0 1 3 9.4Z" />
    {:else if k === 'gear'}<circle cx="5.4" cy="5.2" r="1.6" /><circle cx="10.6" cy="10.8" r="1.6" /><path d="M7 5.2h6M3 5.2h.8M3 10.8h6M12.2 10.8h.8" />
    {/if}
  </svg>
{/snippet}

<div class="pg {HOST[agent]}" class:light={!dark} class:dark class:phone data-theme={dark ? 'dark' : 'light'} data-agent={agent}>
  {#if agent === 'codex' && !phone}
    <nav class="rail" aria-label="Codex 栏目">
      <span class="rl-logo">{@render ico('home')}</span>
      <span class="rl on">{@render ico('chat')}</span><span class="rl">{@render ico('clock')}</span><span class="rl">{@render ico('folder')}</span>
      <span class="rl-me" aria-hidden="true"></span>
    </nav>
  {/if}

  {#if phone && drawer}<button type="button" class="scrim" aria-label="收起侧栏" onclick={() => (drawer = false)}></button>{/if}
  <aside class="side" class:open={drawer} aria-label="{agentName(agent)} 的会话列表" inert={phone && !drawer}>
    <div class="s-head">
      {#if agent === 'claude'}<span class="wm"><ClaudeCodeWordmark height={15} /></span>
      {:else if agent === 'agy'}<span class="wm"><Mark agent="agy" size={18} {dark} bare /><b>Antigravity</b></span>
      {:else if agent === 'codex'}<span class="wm"><b>Codex</b></span>
      {:else}<span class="wm"><Mark agent="dimensio" size={18} {dark} bare /><b class="serif">dimensio</b></span>{/if}
      <span class="s-tools">{#if agent === 'codex'}{@render ico('search')}{/if}{@render ico('side')}</span>
    </div>
    <div class="s-nav">
      {#if agent === 'claude'}
        <span class="nv">{@render ico('home')}主页</span><span class="nv">{@render ico('pen')}新对话</span><span class="nv">{@render ico('search')}搜索</span><span class="nv">{@render ico('clock')}定时触发</span>
      {:else if agent === 'agy'}
        <span class="nv pill">{@render ico('plus')}新建对话</span>
      {:else if agent === 'codex'}
        <span class="nv">{@render ico('pen')}新线程</span>
      {:else}
        <span class="nv">{@render ico('back')}主页</span><span class="nv">{@render ico('pen')}新对话</span><span class="nv field">{@render ico('search')}搜索项目或对话</span>
      {/if}
    </div>
    <div class="s-list">
      {#if agent !== 'agy'}<div class="s-label">项目</div>{/if}
      {#each folders as f, i (f.id)}
        {@const shut = isShut(f, i)}
        <div class="fd">
          <!-- 文件夹行：右侧的标识只在协作空间里出现（space 为 null 时 SpaceBadge 不产生节点）；计数只在收起时出现 -->
          <button type="button" class="fd-row" aria-expanded={!shut} onclick={() => toggleFolder(f, i)}>
            <span class="fd-ic" class:shut={agent === 'agy' && shut}>{@render ico(agent === 'agy' ? 'chevD' : 'folder')}</span>
            <span class="fd-nm">{f.name}</span>
            {#if agent === 'codex' && f.collab}<span class="fd-br">main</span>{/if}
            <span class="fd-badge"><SpaceBadge {agent} space={plans[i] ? plans[i].space : null} counts={shut} {dark} {source} /></span>
          </button>
          {#if !shut}
            <div transition:slide={{ duration: 300, easing: cubicOut }}>
              <!-- ② 照摆法排：块算一行；锚点那条会话原位换成块，hidden 的不画，top 的排最前 -->
              {#each arrangeRows(plans[i], f.rows) as it (it.key)}
                {#if it.kind === 'group'}
                  <div class="fd-group"><SideGroups {agent} gids={[it.gid]} selected={sid} {dark} {source} onopen={openOwn} onmenu={onMenu} /></div>
                {:else}
                  <button type="button" class="ss" class:on={it.row.id === sid} aria-current={it.row.id === sid ? 'true' : undefined} onclick={() => openOwn(it.row.id)}>
                    <span class="ss-tt">{it.row.title}</span>
                    {#if it.row.when && agent !== 'claude' && agent !== 'agy'}<span class="ss-when">{it.row.when}</span>{/if}
                  </button>
                {/if}
              {/each}
            </div>
          {/if}
        </div>
      {/each}
    </div>
    <div class="s-foot">
      {#if agent === 'claude'}<span class="me">A</span>admin · 管理员
      {:else if agent === 'dimensio'}{@render ico('gear')}设置
      {:else if agent === 'agy'}<span class="dim">已隐藏 30</span>{/if}
    </div>
  </aside>

  <main class="main">
    <header class="top">
      {#if phone}
        <button type="button" class="tb" aria-label="打开会话列表" aria-expanded={drawer} onclick={() => (drawer = !drawer)}>{@render ico(agent === 'claude' ? 'menu' : 'side')}</button>
      {/if}
      {#if agent === 'codex'}<span class="top-mark"><Mark agent="codex" size={20} {dark} bare /></span>{/if}
      {#if (agent === 'agy' || agent === 'dimensio') && curFolder}<span class="crumb">{@render ico('folder')}{curFolder.name}<i>/</i></span>{/if}
      <h2 class="top-tt">{agent === 'claude' && !phone ? '' : cur ? cur.title : ''}</h2>
      {#if agent === 'codex' && !phone && curFolder}<span class="top-sub">{curFolder.name} · main</span>{/if}
      {#if menu}<span class="top-menu">菜单：{menu}</span>{/if}
    </header>

    <div class="scroll" bind:this={scroller}>
      <div class="col">
        {#each shown as it, i (i)}
          {#if it.k === 'user'}
            <div class="u"><p>{it.text}</p></div>
          {:else if it.k === 'text'}
            <p class="a">{it.text}</p>
          {:else if it.k === 'tools'}
            <p class="tl">{TOOLS[agent](it.n)}<Glyph k="chev" size={11} /></p>
          {:else if it.k === 'card'}
            <!-- ③ 往来卡：四页同一个组件。agent + sessionId 是这条对话所在的会话；md 是所在分页自己的 Markdown 渲染函数
                 （这里借 Claude 页用的那一个）；本页的会话交给页面自己的打开函数 -->
            <RelayCard item={it.item} {agent} sessionId={sid} {dark} md={renderMarkdown} {source} onopen={openOwn} onmenu={onMenu} />
          {:else if it.k === 'ask'}
            <div class="ask">
              {#if it.kind === 'permission'}
                <p class="ask-q">运行命令</p><p class="ask-cmd">{it.text}</p>
                <div class="ask-bt"><span class="b2">拒绝</span><span class="b1">允许</span></div>
              {:else}
                <p class="ask-q">{it.text}</p>
                <div class="ask-bt"><span class="b2">沉稳的一版</span><span class="b2">轻快的一版</span></div>
              {/if}
            </div>
          {/if}
        {/each}
      </div>
    </div>

    <div class="dock">
      <!-- ④ 芯片的卡挂在输入区这一列上：相对定位、不裁切；不放进会横向滚动的那一排芯片里 -->
      <div class="col anchor">
        {#if pop && space}
          <CollabPop anchor={chipEl} {agent} sessionId={sid} {space} {dark} {source} onopen={openOwn} onclose={() => (pop = false)} />
        {/if}
        {#if agent === 'claude' || agent === 'codex'}
          <div class="tray">
            {#if agent === 'claude'}
              <span class="ch">{@render ico('device')}MOONLIGHT</span><span class="ch">{@render ico('folder')}{curFolder ? curFolder.name : ''}</span>
              <CollabChip {agent} sessionId={sid} {space} open={pop} {dark} {source} bind:el={chipEl} ontoggle={(v) => (pop = v)} />
              <span class="ch">{@render ico('branch')}main</span>
            {:else}
              <span class="ch">{@render ico('folder')}{curFolder ? curFolder.name : ''}</span><span class="ch">{@render ico('device')}本地 · MOONLIGHT</span>
              <CollabChip {agent} sessionId={sid} {space} open={pop} {dark} {source} bind:el={chipEl} ontoggle={(v) => (pop = v)} />
              <span class="ch">{@render ico('branch')}main</span>
            {/if}
          </div>
        {/if}
        <div class="comp">
          <div class="comp-in">{PLACEHOLDER[agent]}</div>
          <div class="comp-row">
            <span class="cb">{@render ico('plus')}</span>
            {#if agent === 'agy' || agent === 'dimensio'}
              <span class="model">{MODEL[agent][0]}<i>{MODEL[agent][1]}</i></span>
              <CollabChip {agent} sessionId={sid} {space} open={pop} {dark} {source} bind:el={chipEl} ontoggle={(v) => (pop = v)} />
            {/if}
            <span class="grow"></span>
            {#if agent === 'claude' || agent === 'codex'}<span class="model">{MODEL[agent][0]}<i>{MODEL[agent][1]}</i></span>{/if}
            <span class="send" aria-hidden="true">{@render ico('up')}</span>
          </div>
        </div>
      </div>
    </div>
  </main>
</div>

<style>
  /* 配色是各页自己的令牌与它们到 --co-* 的映射（hosts.css，全局）；这里只有替身的版式 */
  .pg { position: relative; width: 100%; height: 100%; display: flex; overflow: hidden; background: var(--pv-chrome); color: var(--co-fg); font-family: var(--pv-font); font-size: 14px; line-height: 20px;
        -webkit-font-smoothing: antialiased; text-align: left; }
  .ic { flex: none; width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.35; stroke-linecap: round; stroke-linejoin: round; }

  /* —— Codex 的窄栏 —— */
  .rail { flex: none; width: 52px; display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 12px 0; color: var(--co-fg3); }
  .rl-logo { margin-bottom: 8px; opacity: .8; }
  .rl { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; }
  .rl.on { background: var(--co-sel); color: var(--co-fg); }
  .rl-me { margin-top: auto; width: 26px; height: 26px; border-radius: 50%; background: var(--co-fg); opacity: .85; }

  /* —— 侧栏 —— */
  .side { flex: none; width: var(--pv-side-w); display: flex; flex-direction: column; min-height: 0; background: var(--pv-side); z-index: 6; box-shadow: inset -1px 0 0 var(--co-line); }
  [data-agent='codex'] .side { border-radius: 12px 0 0 0; margin-top: 8px; }
  [data-agent='codex'] .main { margin-top: 8px; }
  .phone .side { position: absolute; left: 0; top: 0; bottom: 0; width: min(318px, 84%); margin: 0; border-radius: 0; transform: translateX(-102%); box-shadow: none;
                 transition: transform .42s cubic-bezier(.22, 1, .3, 1); will-change: transform; }
  .phone .side.open { transform: none; box-shadow: 18px 0 50px rgba(0, 0, 0, .35); }
  .scrim { position: absolute; inset: 0; z-index: 5; border: 0; padding: 0; background: rgba(0, 0, 0, .42); animation: pg-fade .25s linear both; }
  @keyframes pg-fade { from { opacity: 0; } }

  .s-head { flex: none; display: flex; align-items: center; justify-content: space-between; height: 52px; padding: 0 14px 0 16px; }
  .wm { display: inline-flex; align-items: center; gap: 8px; color: var(--co-fg); }
  .wm b { font-size: 15.5px; font-weight: 600; letter-spacing: -.1px; }
  .wm .serif { font-family: "Dimensio Serif", "Noto Serif SC", Georgia, serif; font-size: 21px; font-weight: 600; letter-spacing: 0; }
  .s-tools { display: inline-flex; gap: 12px; color: var(--co-fg3); }
  .s-nav { flex: none; display: flex; flex-direction: column; padding: 0 8px 6px; }
  .nv { display: flex; align-items: center; gap: 10px; height: 33px; padding: 0 8px; border-radius: 8px; font-size: 14px; color: var(--co-fg); white-space: nowrap; }
  [data-agent='claude'] .nv { font-size: 15px; }
  .nv .ic { color: var(--co-fg2); }
  .nv.pill { margin: 0 0 4px; height: 36px; border-radius: 12px; background: var(--co-card); box-shadow: inset 0 0 0 1px var(--co-line); font-weight: 500; }
  .nv.field { margin-top: 4px; height: 34px; border-radius: 10px; background: color-mix(in srgb, var(--co-fg) 5%, transparent); color: var(--co-fg3); font-size: 13.5px; }

  .s-list { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; padding: 2px 8px 10px; scrollbar-width: none; }
  .s-list::-webkit-scrollbar { display: none; }
  .s-label { padding: 10px 8px 4px; font-size: 12px; line-height: 16px; color: var(--co-fg3); }
  .fd { margin-bottom: 6px; }
  .fd-row { display: flex; align-items: center; gap: 9px; width: 100%; min-height: 34px; padding: 0 8px; min-width: 0; border: 0; background: none; color: inherit; font: inherit; text-align: left;
            cursor: pointer; border-radius: var(--co-row-r); -webkit-tap-highlight-color: transparent; }
  @media (hover: hover) and (pointer: fine) { .fd-row:hover { background: var(--co-hover); } }
  .fd-row:focus-visible { outline: 2px solid var(--co-fg2); outline-offset: -2px; }
  .fd-ic { flex: none; display: grid; color: var(--co-fg2); transition: transform .3s cubic-bezier(.3, 1.3, .5, 1); }
  .fd-ic.shut { transform: rotate(-90deg); }
  .fd-nm { flex: 0 1 auto; min-width: 3em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; font-weight: 500; }
  [data-agent='claude'] .fd-nm { font-size: 15px; }
  [data-agent='agy'] .fd-nm { font-size: 13px; font-weight: 400; color: var(--co-fg3); }
  [data-agent='dimensio'] .fd-nm { font-weight: 600; }
  .fd-br { flex: 0 1000 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: var(--co-fg3); }
  .fd-badge { margin-left: auto; padding-left: 8px; display: grid; }
  .fd-group { padding: 1px 0 3px; }
  .ss { position: relative; display: flex; align-items: center; gap: 8px; width: 100%; min-height: 33px; padding: 0 8px 0 41px; border: 0; border-radius: var(--co-row-r); background: none; color: var(--co-fg);
        font: inherit; font-size: var(--co-row-fs); text-align: left; cursor: pointer; -webkit-tap-highlight-color: transparent; }
  [data-agent='agy'] .ss { padding-left: 10px; }
  .ss.on { background: var(--co-sel); }
  @media (hover: hover) and (pointer: fine) { .ss:hover:not(.on) { background: var(--co-hover); } }
  .ss:focus-visible { outline: 2px solid var(--co-fg2); outline-offset: -2px; }
  .ss-tt { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ss-when { flex: none; font-size: 12px; color: var(--co-fg3); font-variant-numeric: tabular-nums; }
  .s-foot { flex: none; display: flex; align-items: center; gap: 10px; min-height: 46px; padding: 0 16px; font-size: 13.5px; color: var(--co-fg2); }
  .me { width: 24px; height: 24px; border-radius: 50%; display: grid; place-items: center; background: var(--co-sel); font-size: 12px; font-weight: 600; color: var(--co-fg); }
  .dim { color: var(--co-fg3); font-size: 12.5px; }

  /* —— 主区 —— */
  .main { flex: 1; min-width: 0; display: flex; flex-direction: column; background: var(--pv-bg); position: relative; }
  .top { flex: none; display: flex; align-items: center; gap: 10px; height: 48px; padding: 0 16px; min-width: 0; }
  .tb { flex: none; width: 34px; height: 34px; margin-left: -6px; border: 0; border-radius: 50%; background: none; color: var(--co-fg2); display: grid; place-items: center; cursor: pointer;
        -webkit-tap-highlight-color: transparent; }
  [data-agent='claude'] .tb { background: var(--co-card); box-shadow: inset 0 0 0 1px var(--co-line); }
  .tb:focus-visible { outline: 2px solid var(--co-fg2); outline-offset: 1px; }
  .top-mark { flex: none; display: grid; opacity: .7; }
  .crumb { flex: none; display: inline-flex; align-items: center; gap: 7px; font-size: 13.5px; color: var(--co-fg3); white-space: nowrap; }
  .crumb i { font-style: normal; opacity: .6; margin-left: 2px; }
  .top-tt { margin: 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; line-height: 20px; font-weight: 600; }
  .top-sub { flex: none; font-size: 12.5px; color: var(--co-fg3); }
  .top-menu { margin-left: auto; flex: none; font-size: 12px; color: var(--co-fg3); }

  .scroll { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; scrollbar-width: none; }
  .scroll::-webkit-scrollbar { display: none; }
  .col { width: 100%; max-width: 760px; margin: 0 auto; padding: 0 18px; display: flex; flex-direction: column; gap: 12px; box-sizing: border-box; }
  .scroll .col { padding-top: 8px; padding-bottom: 20px; }
  .u { display: flex; justify-content: flex-end; }
  .u p { margin: 0; max-width: 86%; padding: 9px 14px; border-radius: 18px; background: var(--pv-user); font-size: var(--pv-fs); line-height: 1.55; text-wrap: pretty; }
  .a { margin: 0; font-size: var(--pv-fs); line-height: 1.6; text-wrap: pretty; }
  .tl { margin: 0; display: inline-flex; align-items: center; gap: 4px; font-size: 13.5px; color: var(--co-fg3); }
  .ask { border-radius: var(--co-card-r); background: var(--co-card); box-shadow: inset 0 0 0 1px var(--co-line); padding: 12px 14px; }
  .ask-q { margin: 0 0 4px; font-size: 14px; font-weight: 600; }
  .ask-cmd { margin: 0 0 10px; font-family: var(--co-mono); font-size: 12.5px; color: var(--co-fg2); }
  .ask-bt { display: flex; gap: 8px; flex-wrap: wrap; }
  .b1, .b2 { height: 32px; padding: 0 14px; border-radius: 10px; display: inline-grid; place-items: center; font-size: 13.5px; font-weight: 500; }
  .b1 { background: var(--co-fg); color: var(--pv-bg); }
  .b2 { box-shadow: inset 0 0 0 1px var(--co-line); color: var(--co-fg); }

  /* —— 输入区 —— */
  .dock { flex: none; padding: 0 0 12px; }
  .dock .col { gap: 8px; }
  /* 芯片的卡挂在这一层：相对定位、不裁切，和输入区同宽 */
  .anchor { position: relative; }
  .tray { display: flex; align-items: center; gap: 6px; min-width: 0; flex-wrap: nowrap; }
  .ch { flex: none; display: inline-flex; align-items: center; gap: 6px; height: var(--co-chip-h, 28px); padding: 0 var(--co-chip-px, 9px); border-radius: var(--co-chip-r, 8px);
        font-size: var(--co-chip-fs, 13px); white-space: nowrap; color: var(--co-chip-fg, var(--co-fg2)); background: var(--co-chip-bg, none); }
  .ch .ic { width: 14px; height: 14px; color: var(--co-fg3); }
  [data-agent='codex'] .tray { gap: 2px; padding: 0 6px; }
  /* 手机上这一排能横向滚（会裁切）：芯片的卡不在它里面 */
  .phone .tray { overflow-x: auto; scrollbar-width: none; margin: 0 -18px; padding: 0 18px; }
  .phone[data-agent='codex'] .tray { padding: 0 24px; }
  .phone .tray::-webkit-scrollbar { display: none; }
  .comp { border-radius: 20px; background: var(--pv-comp); box-shadow: inset 0 0 0 1px var(--co-line); padding: 12px 12px 10px 16px; }
  [data-agent='agy'] .comp { border-radius: 24px; }
  .comp-in { min-height: 26px; font-size: 15px; line-height: 24px; color: var(--co-fg3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .comp-row { display: flex; align-items: center; gap: 10px; margin-top: 8px; min-width: 0; }
  .cb { flex: none; display: grid; color: var(--co-fg2); margin-left: -4px; }
  .model { flex: 0 1 auto; display: inline-flex; align-items: baseline; gap: 7px; font-size: 13.5px; font-weight: 500; white-space: nowrap; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .model i { font-style: normal; font-weight: 400; color: var(--co-fg3); }
  .grow { flex: 1; }
  .send { flex: none; width: 30px; height: 30px; border-radius: 10px; display: grid; place-items: center; background: var(--co-fg); color: var(--pv-bg); }
  [data-agent='agy'] .send, [data-agent='dimensio'] .send, [data-agent='codex'] .send { border-radius: 50%; }
  @media (prefers-reduced-motion: reduce) { .phone .side { transition: none; } }
</style>
