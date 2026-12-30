<script>
  // 工作组块：规划者那一行是头（标题 = 目标，环按成员数分段，右侧「已回报 / 派出」），下面一棵调用树是它派出去的成员。
  // 四个分页的侧栏（SideGroups）与协作芯片的卡（CollabPop）用的是同一个块；成员不管是哪一家的都列在这里：
  // 点本页这一家的交给页面自己的打开函数，点别家的跳到那一家的分页（route.js）。行的画法就是主页通览的行（../Row.svelte，dense）。
  // 成员多于 8 个时已回报的收成一行「已回报 n」（同主页通览，../shape.js 的 treeItems）。
  // 成员回报时一颗珠子从它那一行沿树干回到头上的环，环上对应的一段随之变实（数据来源的动效事件）。
  // 规划者空缺的头行只显示、不可点——接任在主页通览的工作组详情里。
  import { onMount } from 'svelte';
  import { flip } from 'svelte/animate';
  import { slide } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import Row from '../Row.svelte';
  import Mark from '../Mark.svelte';
  import Glyph from './Glyph.svelte';
  import { segsOf } from '../../../lib/collab/viewCore.js';
  import { groupShown, splitTitles } from '../../../lib/collab/pagesCore.js';
  import { treeItems, groupHead } from '../shape.js';
  import { calm } from '../calm.js';
  import { t } from '../../../lib/i18n.js';
  import { canOpenTarget, openTarget, isOpening } from './route.js';
  import { awaySel, peer, reveal, rowOfTag } from './reveal.js';
  import { pageSource } from './wiring.js';
  import './pageTokens.css';
  import './fx.css';

  // view：页内视图；G：视图里的组对象（view.groups[组 id]）；now：算时长用的表。
  // agent：本页是哪一家；selected：本页当前打开的会话 id——它那一行垫本页的选中色，它所在的组默认展开。
  // collapsible：头行带不带展开 / 收起的箭头；
  // open：null = 照约定来（用户手动展开 / 收起过就以用户的为准；没动过时，活动的展开、含本页当前会话的也展开，其余收成头行一行——
  //       lib/collab/pagesCore.js 的 groupShown），true / false = 不管这些、强制展开 / 收起（协作芯片的卡用）。
  // inCard：画在芯片的卡里——卡头已经有暂停 / 继续，头行不再出一枚。
  // onopen(会话 id, { agent, el })：点了本页这一家的会话；
  // onmenu({ agent, sessionId, mine, st, title }, { x, y, el, via })：长按 / 右键本页这一家的会话（mine 恒为真；形状同 RelayCard 的 onmenu）。
  //   两个都不给：本页的行不可点、没有菜单。别家的行由数据来源负责跳、没有菜单，这里都不交给页面。
  // dnd({ agent, sessionId, title, st, mine })：这一行怎么拖。本页这一家的行（mine）同侧栏普通会话行：拖进输入栏 / 另一条会话 =
  //   引用这段对话，松在这一行上 = 引用进这一条；别家的行（mine 为假，维护者 12-13：任何一家的会话都能拖进任何一家的输入栏）
  //   只当拖源，页面一般交给 lib/sessionRef.svelte.js 的 foreignRowDnd。返回挂在行外面那层上的东西，不给 / 返回 null 就不能拖：
  //   { draggable, ondragstart, ondragend, ondragover, ondragleave, ondrop, onpointerdown, onpointermove, onpointerup, onpointercancel,
  //     oncontextmenu（别家的行右键出什么由页面定，onmenu 不管它们）,
  //     acts（[[action, 参数], …]：要挂在这一层上的 Svelte action——手指拖放的落点 [dropZone, 参数]、dimensio 的 [dragSource, 参数]；
  //       由页面交进来，共用组件不引各页的拖拽库）,
  //     lifted（拎起来了，行变淡）, over（有东西拖到这一行上） }。
  //   给了时行上按住不再直接出菜单（Row 的 hold 关掉、右键照旧）——手指长按 = 拿起，原地松手由页面的拖法补回菜单。
  let { view, G, now = 0, dark = false, agent = '', selected = '', collapsible = true, open = null,
        onopen = null, onmenu = null, dnd = null, inCard = false, source = pageSource } = $props();

  const P = $derived(view && G ? view.sess[G.planner] : null);
  const head = $derived(view && G ? groupHead(view, G) : { rows: 0, toggle: false, progress: '', finished: false });
  const shown = $derived(open === null ? (view && G ? groupShown(view, G.id, { agent, sessionId: selected }) : false) : !!open);
  // 成员多的组里「已回报 n」那一行点开了没有（只管这一次，不存）
  let unfold = $state(false);
  const items = $derived(view && G ? treeItems(view, G, unfold) : []);
  // 成员行的保尾截断：按组里全部成员（含折进「已回报」的）算，点开折叠时拆分点不跳
  const cuts = $derived.by(() => {
    const ids = view && G ? (G.members || []).filter((id) => view.sess[id]) : [];
    const r = splitTitles(ids.map((id) => view.sess[id].title));
    return new Map(ids.map((id, i) => [id, r[i]]));
  });

  const ctx = () => ({ agent, source, onopen });
  const mine = (s) => !!s && !!s.agent && s.agent === agent;
  const isSel = (s) => mine(s) && !!selected && s.sessionId === selected;
  const canOpen = (s) => canOpenTarget(s, { agent, source, own: typeof onopen === 'function' });
  // 住在组的协作空间外面的成员（维护者 12-10）：调用树上通往它的拐弯画成虚线，第二行开头写它住的工作空间；
  // 点本页这一家的这种成员，打开之后侧栏落在它住的那一行上（那一行带 AwayTag），悬停时那一行描一圈
  const farOf = (s) => (s && G && typeof source.awayMember === 'function' ? source.awayMember(G, s.id) : null);
  const openRow = (s, el) => {
    const ok = openTarget(s, ctx(), el);
    if (ok && mine(s) && s.sessionId && farOf(s)) reveal(awaySel(s.agent, s.sessionId), { pick: rowOfTag, still: calm() });
  };
  const hoverFar = (s, on) => (e) => { if (e.pointerType === 'mouse' && mine(s) && s.sessionId) peer(awaySel(s.agent, s.sessionId), on, rowOfTag); };
  // 菜单只给本页这一家、已经有会话 id 的行
  const menuOf = (s) => (onmenu && mine(s) && s.sessionId
    ? (sid, i) => onmenu({ agent: s.agent, sessionId: s.sessionId, mine: true, st: s.st, title: s.title }, i) : null);

  // 拖：已经有会话 id 的行（本页的与别家的都问页面，mine 区分）；返回值拆成挂在外层上的属性与三样标记
  const dndOf = (s) => (typeof dnd === 'function' && s && s.agent && s.sessionId
    ? dnd({ agent: s.agent, sessionId: s.sessionId, title: s.title, st: s.st, mine: mine(s) }) || null : null);
  // 页面交来的 action 逐个原样挂上（同一位置的 action 没换就 update 参数；换了 / 少了就拆掉重挂）
  function useActs(node, list) {
    let hs = [];   // [{ fn, h }]
    const set = (next) => {
      const L = Array.isArray(next) ? next.filter((p) => Array.isArray(p) && typeof p[0] === 'function') : [];
      const out = [];
      L.forEach(([fn, arg], i) => {
        const old = hs[i];
        if (old && old.fn === fn) { old.h?.update?.(arg); out.push(old); return; }
        old?.h?.destroy?.();
        out.push({ fn, h: fn(node, arg) });
      });
      for (let i = L.length; i < hs.length; i++) hs[i]?.h?.destroy?.();
      hs = out;
    };
    set(list);
    return { update: set, destroy: () => { hs.forEach((x) => x.h?.destroy?.()); hs = []; } };
  }
  const ctl = $derived(G && typeof source.ctlOf === 'function' ? source.ctlOf(G) : null);
  const PA = $derived(P ? dndOf(P) : null);
  // 行内的附属按钮（头行的展开 / 收起，带 data-lp-ignore）上按住不拿起
  const attrsOf = (A) => {
    const { acts, lifted, over, ...rest } = A || {};
    const down = rest.onpointerdown;
    if (typeof down === 'function') rest.onpointerdown = (e) => { if (!e.target?.closest?.('[data-lp-ignore]')) down(e); };
    return rest;
  };

  // 不演 = 系统开了「减少动态效果」或用户关了转场（../calm.js）：过渡给 1ms（给 0 不出关键帧），状态直接到位
  const d = (ms) => (calm() ? 1 : ms);
  // 换位：到位后轻轻回一下（同主页通览）
  const settle = (x) => { const c = 1.25, c3 = c + 1; return 1 + c3 * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); };

  let root = $state();
  let bead = $state();
  const esc = (s) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(String(s)) : String(s).replace(/["\\]/g, '\\$&'));
  // 回报：珠子从成员的标志左侧拐上树干，沿树干回到头行的环下沿。成员那一行不在眼前（组收着、已折进「已回报」）就不演
  function onFx(fx) {
    if (!fx || fx.type !== 'report' || !root || !bead || !G || fx.to !== G.planner || calm()) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    const kid = root.querySelector(`[data-sid="${esc(fx.from)}"] .slot`);
    const top = root.querySelector(`[data-sid="${esc(fx.to)}"] .slot`);
    if (!kid || !top || !root.getClientRects().length || typeof bead.animate !== 'function') return;
    const r = root.getBoundingClientRect(), a = kid.getBoundingClientRect(), b = top.getBoundingClientRect();
    const x0 = a.left + a.width / 2 - r.left, y0 = a.top + a.height / 2 - r.top;
    const x1 = b.left + b.width / 2 - r.left, y1 = b.top + b.height / 2 - r.top + 13;
    const at = (x, y, s = 1) => `translate(${(x - 2.5).toFixed(2)}px, ${(y - 2.5).toFixed(2)}px) scale(${s})`;
    bead.animate([
      { transform: at(x0 - 14, y0, .4), opacity: 0 },
      { transform: at(x1, y0, 1), opacity: 1, offset: .3, easing: 'cubic-bezier(.4, 0, .2, 1)' },
      { transform: at(x1, y1 + 4, 1), opacity: 1, offset: .86 },
      { transform: at(x1, y1, .3), opacity: 0 },
    ], { duration: 560, easing: 'cubic-bezier(.3, 0, .3, 1)' });
  }
  onMount(() => (typeof source.onFx === 'function' ? source.onFx(onFx) : undefined));
</script>

{#snippet leadRow(A)}
  <Row s={P} lead dense {now} {dark} progress={head.progress} fin={head.finished} segs={segsOf(view, G)} open={shown}
    ontoggle={collapsible && head.toggle ? () => source.toggleGroup?.(G.id, shown) : null}
    selected={isSel(P)} readonly={!canOpen(P)} pending={isOpening(P, source)} onopen={openRow} onmenu={menuOf(P)} hold={!A} resume={inCard || ctl?.act !== 'resume' ? null : ctl} />
{/snippet}
{#snippet kidRow(s, A)}
  <Row {s} dense {now} {dark} cut={cuts.get(s.id)} loc={farOf(s)?.name || ''} selected={isSel(s)} readonly={!canOpen(s)} pending={isOpening(s, source)} onopen={openRow} onmenu={menuOf(s)} hold={!A} />
{/snippet}

{#if P}
  <div class="gb co-page" class:dark data-g={G.id} bind:this={root}>
    <div class="hd" data-co-head={G.id}>
      {#if PA}
        <div class="dnd" class:lifted={!!PA.lifted} class:over={!!PA.over} use:useActs={PA.acts} {...attrsOf(PA)}>{@render leadRow(PA)}</div>
      {:else}
        {@render leadRow(null)}
      {/if}
    </div>
    {#if shown && items.length}
      <div class="kids" transition:slide={{ duration: d(300), easing: cubicOut }}>
        {#each items as it (it.key)}
          {@const far = it.fold ? null : farOf(view.sess[it.sid])}
          <!-- 悬停只是互指（另一处描一圈），不是交互：行本身的按钮在 Row 里 -->
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div class="kid" class:far={!!far} data-co-far={far && view.sess[it.sid]?.sessionId ? `${view.sess[it.sid].agent}:${view.sess[it.sid].sessionId}` : undefined}
            onpointerenter={far ? hoverFar(view.sess[it.sid], true) : undefined} onpointerleave={far ? hoverFar(view.sess[it.sid], false) : undefined}
            animate:flip={{ duration: d(420), easing: settle }}
            in:slide={{ duration: d(320), easing: cubicOut }} out:slide={{ duration: d(240), easing: cubicOut }}>
            {#if it.fold}
              <!-- 成员多于 8 个时已回报的收成这一行：环与对勾同已回报的成员，右侧是个数；点开逐个列在它下面 -->
              <button type="button" class="fold" aria-expanded={it.open} aria-label={t('已回报 {n} 项', { n: it.n })} onclick={() => (unfold = !it.open)}>
                <span class="fslot"><Mark st="seen" size={20} {dark} /><span class="fck"><Glyph k="check" size={10} /></span></span>
                <span class="ftt">{t('已回报')}</span>
                <span class="fmeta">{it.n}<span class="fcv" class:up={it.open}><Glyph k="chev" size={11} /></span></span>
              </button>
            {:else}
              {@const s = view.sess[it.sid]}
              {@const A = dndOf(s)}
              {#if A}
                <div class="dnd" class:lifted={!!A.lifted} class:over={!!A.over} use:useActs={A.acts} {...attrsOf(A)}>{@render kidRow(s, A)}</div>
              {:else}
                {@render kidRow(s, null)}
              {/if}
            {/if}
          </div>
        {/each}
      </div>
    {/if}
    <span class="bead" bind:this={bead} aria-hidden="true"></span>
  </div>
{/if}

<style>
  .gb { position: relative; min-width: 0; }
  /* 调用树：树干在规划者标志的正下方，每个成员一个圆角的拐弯 */
  .kids { position: relative; padding-left: 28px; }
  .kid { position: relative; }
  .kid::before { content: ''; position: absolute; left: -9px; top: 0; width: 11px; height: 50%; box-sizing: border-box;
                 border-left: 1px solid var(--co-trunk); border-bottom: 1px solid var(--co-trunk); border-bottom-left-radius: 7px; pointer-events: none; }
  .kid:not(:last-child)::after { content: ''; position: absolute; left: -9px; top: 0; bottom: 0; border-left: 1px solid var(--co-trunk); pointer-events: none; }
  /* 住在组的协作空间外面的成员：只有通往它的那一段拐弯画成虚线（树干照旧是实线），说明这条线出了这个文件夹 */
  .kid.far::before { border-left-style: dashed; border-bottom-style: dashed; border-color: color-mix(in srgb, var(--co-fg, currentColor) 32%, transparent); }
  .kid.far, .hd { border-radius: var(--co-row-r, 10px); }
  .hd { position: relative; min-width: 0; }
  /* 可拖的行外面那一层（dnd）：拎起来变淡（同各页侧栏的普通会话行）；有对话拖到它上面时垫选中底 + 一圈中性描边 */
  .dnd { position: relative; min-width: 0; border-radius: var(--co-row-r, 10px); transition: opacity .2s ease; }
  .dnd[draggable="true"] { -webkit-user-drag: element; }
  .dnd.lifted { opacity: .38; }
  .dnd.over { background: var(--co-sel, transparent); box-shadow: inset 0 0 0 1.5px var(--co-fg3, currentColor); }
  .bead { position: absolute; left: 0; top: 0; width: 5px; height: 5px; border-radius: 50%; background: var(--c-in); opacity: 0; pointer-events: none; }

  /* 「已回报 n」：尺寸与已回报成员的单行一致（../Row.svelte 的 .dense.compact） */
  .fold { position: relative; width: 100%; min-width: 0; display: flex; align-items: center; gap: 9px; min-height: 30px; padding: 4px 8px 4px 6px;
          border: 0; border-radius: var(--co-row-r, 10px); background: none; color: var(--co-fg2, inherit); font: inherit; text-align: left; cursor: pointer;
          -webkit-tap-highlight-color: transparent; touch-action: manipulation; transition: transform .5s cubic-bezier(.3, 1.4, .45, 1); }
  .fold:active { transform: scale(.985); transition-duration: .09s; }
  .fold:focus-visible { outline: 2px solid var(--co-fg2, currentColor); outline-offset: -2px; }
  @media (hover: hover) and (pointer: fine) { .fold:hover { background: var(--co-hover, transparent); } }
  .fslot { position: relative; flex: none; width: 26px; height: 26px; display: grid; place-items: center; }
  .fck { position: absolute; display: grid; color: var(--co-fg3, currentColor); }
  .ftt { flex: 1; min-width: 0; font-size: var(--co-row-fs, 13.5px); line-height: 18px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .fmeta { flex: none; display: inline-flex; align-items: center; justify-content: flex-end; gap: 3px; min-width: 30px;
           font-size: 11.5px; line-height: 16px; color: var(--co-fg3, inherit); font-variant-numeric: tabular-nums; }
  .fcv { display: grid; transform: rotate(90deg); transition: transform .3s cubic-bezier(.3, 1.3, .5, 1); }
  .fcv.up { transform: rotate(-90deg); }
</style>
