<script>
  // 设置 › 账户 › 用量：四个分页（Claude / Codex / Antigravity / dimensio）合在一起的 token 用量，外加 Media Studio 的生成量。
  // 从上到下：成员的额度 → 时间范围 → 年历带（每天用了多少，点一格选一天、横着拖选一段）→ 合计与六个指标 →
  // 按 Agent / 按模型 的占比条与图例（点名字只看它）→ 随时间的堆叠柱 → 明细表（点一行展开另一个维度）→
  // 流向（哪个 Agent 用了哪些模型）→ 一周各小时 → 几条记录 → 生成量。全部数字只跟着一个范围走。
  // 三套设置外壳共用：variant 'desk'（桌面设置）/ 'ios'（手机设置）只差字号和卡片圆角；'look'（新外壳）没有卡片，用多孔桥的线与字，
  // 额度由外面画（settings/panels/Usage.svelte）。宽度窄于 600 时换成竖排。
  // 图是手写 SVG（lib/usage/charts.js），提示卡挂在 body 上（外壳带 transform，fixed 浮层在里面会被圈住）。
  import { onMount, untrack } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { t, tc } from '../../lib/i18n.js';
  import { me } from '../../lib/state.svelte.js';
  import { isOffline } from '../../lib/server.js';
  import { agentMark } from '../../lib/settingsIcons.js';
  import { fetchMyUsage, quotaMeters } from '../../lib/me.js';
  import { usage, usageData, loadUsage, usagePeople, loadPeople, onlySide, sumHours, SPAN } from '../../lib/usage/store.svelte.js';
  import { query } from '../../lib/usage/query.js';
  import { compact, full, pct, monthDay, weekday, weekRowLabels, hh } from '../../lib/usage/format.js';
  import { timeline, alluvial, heat, calendar } from '../../lib/usage/charts.js';

  let { variant = 'desk', dark = true } = $props();

  const PRESETS = [['1d', 1], ['7d', 7], ['30d', 30], ['90d', 90], ['all', 0]];
  const presetLabel = (k) => ({ '1d': t('今天'), '7d': t('7 天'), '30d': t('30 天'), '90d': t('90 天'), all: t('全部') })[k];
  // 分类色的实际色值：分段条上的字按底色选黑或白（明暗两套，和样式里的 --c0…--c7 一致）
  const PAL = {
    dark: ['#5c5954', '#b1913c', '#4c8bc5', '#598240', '#9a6ba9', '#45a786', '#675ca7', '#ba616e'],
    light: ['#b9b5ad', '#b18d2a', '#286da7', '#416b25', '#835392', '#1d8869', '#564a96', '#aa4b5b'],
  };
  const lum = (h) => { const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4))); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const inkOn = (h) => ((lum(h) + 0.05) / (lum('#151412') + 0.05) > 1.05 / (lum(h) + 0.05) ? '#151412' : '#ffffff');

  // 成员的用量分「服务器账号 / 自己的账号 / 来源未记录」：有两种以上才出筛选，下面所有数字跟着它走
  const book = $derived(usageData());
  const sides = $derived(book?.sides?.length > 1 ? book.sides : []);
  let side = $state('all');
  const sideName = (k) => ({ all: t('全部'), s: tc('用量来源', '服务器账号'), o: tc('用量来源', '自己的账号'), '': tc('用量来源', '来源未记录') })[k];
  const refresh = () => { loadUsage({ force: true }); loadPeople(); };
  const ds = $derived(book && sides.includes(side) ? onlySide(book, side) : book);
  const T = $derived(ds?.today ?? SPAN - 1);
  let preset = $state('30d');
  let custom = $state(null);               // 年历带上拖出来的范围（和哪个预设都对不上时）
  let dim = $state('agent');
  let focus = $state(null);
  const open = new SvelteSet();
  let width = $state(0);
  const narrow = $derived(width > 0 && width < 600);
  // 中等宽度（手机设置的宽屏右栏、桌面窄窗）：合计和六个指标摆不下一行，指标挪到合计下面
  const mid = $derived(width >= 600 && width < 820);

  const range = $derived.by(() => {
    if (custom) return custom.map((off) => Math.max(0, T + off));
    const n = PRESETS.find((p) => p[0] === preset)?.[1] ?? 30;
    if (n) return [T - n + 1, T];
    return [ds && ds.first >= 0 ? ds.first : T - 29, T];
  });
  const q = $derived(ds && ds.first >= 0 ? query(ds, range[0], range[1]) : null);
  const dimKey = $derived(dim === 'agent' ? 'a' : 'm');
  const seriesAll = $derived.by(() => {
    if (!ds) return [];
    if (dim === 'agent') return ds.agents.map((a) => ({ key: a.id, name: a.name, slot: a.slot, color: `var(--c${a.slot})`, mark: a.id }));
    const l = ds.models.filter((m) => m.slot).map((m) => ({ key: m.id, name: m.name, slot: m.slot, color: `var(--c${m.slot})` }));
    if (ds.models.some((m) => !m.slot)) l.push({ key: '_other', name: t('其他'), slot: 0, color: 'var(--c0)' });
    return l;
  });
  const list = $derived(q ? seriesAll.filter((s) => q[dimKey][s.key]?.all > 0) : []);
  const ranked = $derived([...list].sort((x, y) => q[dimKey][y.key].all - q[dimKey][x.key].all));
  const focusOn = $derived(list.some((s) => s.key === focus) ? focus : null);
  const pal = $derived(PAL[dark ? 'dark' : 'light']);

  // —— 数据 ——
  let quota = $state([]);
  onMount(() => {
    loadUsage(); loadPeople();
    if (me.kind === 'user' && variant !== 'look') fetchMyUsage().then((r) => { quota = quotaMeters(r); }).catch(() => {});
  });

  // —— 交互 ——
  let why = 'grow';   // 下一次重画时间柱的方式：grow 换范围时柱子长出来；fade 换维度时新旧交叉淡化；none 原样
  function pickPreset(k) { why = 'grow'; custom = null; preset = k; }
  function pickSide(k) { why = 'grow'; side = k; focus = null; open.clear(); }
  function pickDim(k) { if (k === dim) return; why = 'fade'; dim = k; focus = null; open.clear(); }
  function pickFocus(k) { why = 'none'; focus = focus === k ? null : k; }
  function onRange(a, b) {
    why = 'grow';
    const hit = PRESETS.find(([, n]) => n && b === T && a === T - n + 1);
    if (hit) { preset = hit[0]; custom = null; } else { preset = ''; custom = [a - T, b - T]; }
  }
  function toggleRow(k) { if (open.has(k)) open.delete(k); else open.add(k); }

  // —— 提示卡（挂 body）——
  let tipEl = null, rootEl;
  function tip(node, x, y, side) {
    if (!tipEl) return;
    if (!node) { tipEl.classList.remove('u-on'); return; }
    tipEl.className = 'u-tip u-on' + (dark ? ' u-dark' : '') + (variant === 'ios' ? ' u-ios' : '');
    tipEl.replaceChildren(node);
    const w = tipEl.offsetWidth, h = tipEl.offsetHeight, vw = window.innerWidth;
    const left = Math.max(8, Math.min(vw - w - 8, side === 'start' ? x : side === 'end' ? x - w : x - w / 2));
    const top = side ? Math.max(8, y - h / 2) : y - h - 10 < 8 ? y + 16 : y - h - 10;
    tipEl.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  }
  const mk = (tag, cls, kids) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (typeof kids === 'string') e.textContent = kids;
    else for (const c of kids || []) if (c != null) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    return e;
  };
  const tipHead = (title, value) => mk('div', 'u-th', [mk('span', '', title), value != null ? mk('b', '', value) : null]);
  const tipRow = (color, value, name, extra) => {
    const k = mk('i'); k.style.background = color;
    return mk('div', 'u-tr2', [k, mk('b', '', value), mk('span', '', name), extra ? mk('em', '', extra) : null]);
  };
  onMount(() => {
    tipEl = document.createElement('div');
    tipEl.className = 'u-tip';
    tipEl.setAttribute('role', 'tooltip');
    document.body.appendChild(tipEl);
    // 触屏上点到图外面：收起提示卡，图也退回平常的样子
    const off = (ev) => {
      if (ev.pointerType === 'mouse' || ev.target?.closest?.('svg')) return;
      tip(null);
      rootEl?.querySelectorAll('svg.u-tl, svg.u-al').forEach((g) => g._off && g._off());
    };
    const hide = () => tip(null);
    document.addEventListener('pointerdown', off, true);
    window.addEventListener('scroll', hide, true);
    return () => { document.removeEventListener('pointerdown', off, true); window.removeEventListener('scroll', hide, true); tipEl.remove(); tipEl = null; };
  });

  const dayTitle = (d) => monthDay(ds.dateOf(d)) + ' ' + weekday(ds.dateOf(d));
  function binTitle(b) {
    const d = Math.floor(b.h / 24), h = b.h % 24;
    if (b.step === 1) return monthDay(ds.dateOf(d)) + ' ' + hh(h) + '–' + hh(h + 1);
    if (b.step === 6) return monthDay(ds.dateOf(d)) + ' ' + hh(h) + '–' + hh(h + 6);
    if (b.step === 24) return dayTitle(d);
    return rangeDate(Math.max(q.d0, d)) + ' – ' + rangeDate(Math.min(q.d1, d + 6));
  }

  // —— 图 ——
  let calHost = $state(), tlHost = $state(), flowHost = $state(), heatHost = $state();
  let calRoot = null;
  $effect(() => {
    if (!calHost || !ds) return;
    void width;
    untrack(() => {
      calRoot = calendar(calHost, {
        daily: ds.daily, today: T, dateOf: ds.dateOf, d0: range[0], d1: range[1], quiet: ds.first < 0, label: t('每日用量，拖动以选择范围'),
        onRange, onTip: tip, tip: (d) => mk('div', '', [tipHead(dayTitle(d), compact(ds.daily[d]))]),
      });
    });
  });
  $effect(() => { const [a, b] = range; if (calRoot?._draw) calRoot._draw(a, b); });

  $effect(() => {
    if (!tlHost || !q) return;
    const L = list, key = dimKey, f = focusOn, w = width, nar = narrow;
    untrack(() => {
      const mode = why; why = 'none';
      const old = mode === 'fade' ? tlHost.firstElementChild : null;
      const holder = document.createElement('div');
      tlHost.replaceChildren(holder);
      const n = q.bins.length, every = Math.max(1, Math.ceil(n / (nar ? 4 : 8)));
      const xlabel = (b, i) => {
        const day = Math.floor(b.h / 24), h = b.h % 24;
        if (b.step === 1) return h % 6 === 0 ? hh(h) : '';
        if (b.step === 6) return h === 0 && (!nar || q.days <= 5 || (q.d1 - day) % 2 === 0) ? monthDay(ds.dateOf(day)) : '';
        return (n - 1 - i) % every === 0 ? monthDay(ds.dateOf(Math.max(q.d0, day))) : '';
      };
      timeline(holder, {
        bins: q.bins, series: L, pick: (b) => b[key], focus: f, height: nar ? 180 : 210, grow: mode === 'grow', xlabel, onTip: tip, label: t('用量趋势'),
        tip: (i) => {
          const b = q.bins[i], box = mk('div', '', [tipHead(binTitle(b), compact(b.all))]);
          for (const s of [...L].reverse()) { const v = b[key][s.key]; if (v > 0) box.appendChild(tipRow(s.color, compact(v), s.name, pct(v / b.all))); }
          return box;
        },
      });
      const fresh = holder.firstChild;
      tlHost.replaceChildren(fresh);
      if (old) { old.classList.add('u-old'); fresh.classList.add('u-new'); tlHost.appendChild(old); setTimeout(() => old.remove(), 260); }
      void w;
    });
  });

  $effect(() => {
    if (!flowHost || !q || !ds) return;
    const d = dim, f = focusOn, nar = narrow; void width;
    untrack(() => {
      const left = ds.agents.filter((a) => q.a[a.id]?.all > 0).map((a) => ({ key: a.id, name: a.name, v: q.a[a.id].all, color: `var(--c${a.slot})` }));
      const fold = Object.fromEntries(ds.models.map((m) => [m.id, m.slot ? m.id : '_other']));
      const models = ds.models.filter((m) => m.slot).map((m) => ({ key: m.id, name: m.name, color: `var(--c${m.slot})` }));
      if (ds.models.some((m) => !m.slot)) models.push({ key: '_other', name: t('其他'), color: 'var(--c0)' });
      const right = models.filter((s) => q.m[s.key]?.all > 0).map((s) => ({ ...s, v: q.m[s.key].all }));
      const lk = {};
      for (const k in q.x) { const [a, m] = k.split('|'); const id = a + '|' + fold[m]; lk[id] = (lk[id] || 0) + q.x[k].all; }
      const links = Object.entries(lk).map(([k, v]) => { const [s, tt] = k.split('|'); return { s, t: tt, v }; });
      const nm = (side, key) => (side === 'left' ? left : right).find((x) => x.key === key);
      const colorOf = (k) => (d === 'agent' ? nm('left', k.s) : nm('right', k.t)).color;
      alluvial(flowHost, {
        left, right, links, colorSide: d === 'agent' ? 'left' : 'right', focus: f, narrow: nar, heads: [t('Agent'), t('模型')], label: t('各 agent 在各模型上的用量分布'),
        height: Math.max(nar ? 250 : 230, Math.max(left.length, right.length) * 27 + 40), onTip: tip, onPick: pickFocus,
        tipNode: (node, side) => {
          const box = mk('div', '', [tipHead(node.name, compact(node.v))]);
          links.filter((k) => (side === 'left' ? k.s : k.t) === node.key).sort((x, y) => y.v - x.v).slice(0, 7).forEach((k) => {
            const o = nm(side === 'left' ? 'right' : 'left', side === 'left' ? k.t : k.s);
            box.appendChild(tipRow(colorOf(k), compact(k.v), o.name, pct(k.v / node.v)));
          });
          return box;
        },
        tipLink: (k) => mk('div', '', [tipHead(nm('left', k.s).name + ' → ' + nm('right', k.t).name), tipRow(colorOf(k), compact(k.v), t('占合计'), pct(k.v / q.tot.all))]),
      });
    });
  });

  $effect(() => {
    if (!heatHost || !q) return;
    void width;
    untrack(() => {
      const W = weekRowLabels();
      heat(heatHost, { values: q.heat, label: t('一周各时段用量'), onTip: tip, tip: (r, c, v) => mk('div', '', [tipHead(W[r] + ' ' + hh(c) + '–' + hh(c + 1), compact(v))]) });
    });
  });

  // —— 派生的数字 ——
  const kpis = $derived.by(() => {
    if (!q) return [];
    const hours = Array.from(q.hour).filter((v) => v > 0).length;
    return [
      [compact(q.tot.out), '', t('输出')],
      [compact(q.tot.req), '', t('请求')],
      [full(q.tot.ses), '', t('会话')],
      q.days === 1 ? [String(hours), t('/ 24 小时'), t('活跃')] : [String(q.active), t(' / {n} 天', { n: q.days }), t('活跃')],
      q.days === 1 ? [compact(q.topHour.v), '', t('最高单小时')] : [compact(q.tot.all / q.days), '', t('日均')],
      [pct(q.tot.cr / Math.max(1, q.tot.in + q.tot.cr + q.tot.cw)), '', t('缓存命中率')],
    ];
  });
  const rangeName = $derived(preset === '1d' ? t('今天') : preset === 'all' ? t('全部') : preset ? t('近 {n}', { n: presetLabel(preset) }) : t('{n} 天', { n: q?.days || 0 }));
  const rangeDate = (d) => q.days > 365 || ds.dateOf(q.d0).getFullYear() !== ds.dateOf(q.d1).getFullYear()
    ? ds.dateOf(d).getFullYear() + '/' + (ds.dateOf(d).getMonth() + 1) + '/' + ds.dateOf(d).getDate() : monthDay(ds.dateOf(d));
  const rangeSpan = $derived(q && ds ? (q.days === 1 ? dayTitle(q.d0) : rangeDate(q.d0) + ' – ' + rangeDate(q.d1)) : '');
  const delta = $derived(q && q.prev > 0 ? q.tot.all / q.prev - 1 : null);
  const records = $derived.by(() => {
    if (!q || !(q.tot.all > 0)) return [];
    const r = [];
    if (q.days > 1 && q.topDay.d >= 0) r.push([t('最高单日'), compact(q.topDay.v), monthDay(ds.dateOf(q.topDay.d))]);
    else r.push([t('最高单小时'), compact(q.topHour.v), hh(q.topHour.h)]);
    r.push([t('高峰时段'), hh(q.peak.h) + ' – ' + hh(q.peak.h + 2), '']);
    if (q.days > 1) r.push([t('最长连续活跃'), t('{n} 天', { n: q.streak }), '']);
    r.push([t('每次请求平均输出'), compact(q.tot.out / Math.max(1, q.tot.req)), '']);
    return r;
  });
  // 管理员：本人与各成员。成员只有用服务器账号的那部分；分不清来源的单独写在旁边。本人一次没用过也要看得到
  const shares = $derived((usagePeople() || []).filter((u) => u.shared?.length || u.unknown?.length));
  const people = $derived.by(() => {
    if (!shares.length || !ds) return [];
    const of = (x) => sumHours(x, ds, preset === 'all' ? 0 : range[0], range[1]);
    return [{ id: '', name: t('本人'), v: q?.tot.all || 0, more: 0 }, ...shares.map((u) => ({ id: u.id, name: u.name, v: of(u.shared), more: of(u.unknown) })).sort((x, y) => y.v - x.v)];
  });
  const peopleSum = $derived(people.reduce((n, u) => n + u.v, 0));
  const gen = $derived(q?.media || { img: 0, vid: 0, tts: 0, mus: 0 });
  const genAny = $derived(gen.img + gen.vid + gen.tts + gen.mus > 0);

  // 明细：一行展开成另一个维度
  function subOf(s) {
    const fold = Object.fromEntries(ds.models.map((m) => [m.id, m.slot ? m.id : '_other']));
    const by = new Map();
    for (const k in q.x) {
      const [a, m] = k.split('|');
      if (dim === 'agent' ? a !== s.key : fold[m] !== s.key) continue;
      const showModel = dim === 'agent' || s.key === '_other';
      const id = showModel ? m : a;
      const p = by.get(id);
      if (p) { for (const f in q.x[k]) p.v[f] += q.x[k][f]; }
      else by.set(id, { id, name: showModel ? m : (ds.agents.find((x) => x.id === a)?.name || a), mark: showModel ? null : a, v: { ...q.x[k] } });
    }
    return [...by.values()].sort((x, y) => y.v.all - x.v.all);
  }
  const num = (v) => (v > 0 ? compact(v) : '—');

  function exportCsv() {
    if (!q) return;
    const rows = [[dim === 'agent' ? 'Agent' : t('模型'), t('输入'), t('缓存读取'), t('缓存写入'), t('输出'), t('合计'), t('请求'), t('会话')]];
    for (const s of ranked) { const v = q[dimKey][s.key]; rows.push([s.name, v.in, v.cr, v.cw, v.out, v.all, v.req, v.ses].map((x) => (typeof x === 'number' ? Math.round(x) : '"' + String(x).replace(/"/g, '""') + '"'))); }
    const blob = new Blob(['﻿' + rows.map((r) => r.join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    const iso = (d) => { const x = ds.dateOf(d); return x.getFullYear() + String(x.getMonth() + 1).padStart(2, '0') + String(x.getDate()).padStart(2, '0'); };
    a.href = URL.createObjectURL(blob); a.download = `usage-${sides.includes(side) ? { s: 'server-', o: 'own-', '': 'unrecorded-' }[side] : ''}${iso(q.d0)}-${iso(q.d1)}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  const canCsv = !isOffline();
</script>

{#snippet seg(opts, value, onpick, label)}
  {@const i = opts.findIndex((o) => o[0] === value)}
  <div class="u-seg" class:u-none={i < 0} role="radiogroup" aria-label={label} style:--n={opts.length} style:--i={Math.max(0, i)}>
    <span class="u-thumb" aria-hidden="true"></span>
    {#each opts as [k, l] (k)}
      <button type="button" role="radio" aria-checked={k === value} class:u-on={k === value} onclick={() => onpick(k)}>{l}</button>
    {/each}
  </div>
{/snippet}
{#snippet users()}
  {#if people.length}
    <section class="u-blk">
      <div class="u-lab"><span>{t('使用者')}</span><span class="u-aside">{t('成员仅计使用服务器账号的部分')}</span></div>
      <div class="u-card">
        {#each people as u (u.id)}
          <div class="u-row"><span class="u-t">{u.name}</span><span class="u-v">{compact(u.v)}<small>{pct(u.v / Math.max(1, peopleSum))}</small>{#if u.more}<small>{t('来源未记录 {n}', { n: compact(u.more) })}</small>{/if}</span></div>
        {/each}
      </div>
    </section>
  {/if}
{/snippet}
{#snippet mark(id)}<img class="u-mk" src={agentMark(id, dark)} alt="" draggable="false" />{/snippet}

<div class="u-uv u-{variant}" class:u-dark={dark} class:u-narrow={narrow} class:u-mid={mid} bind:clientWidth={width} bind:this={rootEl}>
  {#if quota.length}
    <section class="u-blk u-first">
      <div class="u-lab"><span>{t('额度')}</span></div>
      <div class="u-card">
        {#each quota as r (r.label)}
          <div class="u-meter">
            <span class="u-mt">{r.label}</span>
            <span class="u-tk">{#if r.ratio != null}<i class:u-hot={r.hot} style:width="{Math.min(100, r.ratio * 100)}%"></i>{/if}</span>
            <span class="u-fg" class:u-hot={r.hot}>{r.value}</span>
          </div>
        {/each}
      </div>
    </section>
  {/if}

  {#if !ds}
    <div class="u-empty">
      {#if usage.error}
        <b>{t('无法获取用量')}</b><span>{usage.error}</span>
        <button class="u-btn u-sec" type="button" onclick={() => loadUsage({ force: true })}>{t('重试')}</button>
      {:else}
        <span class="u-spin" aria-hidden="true"></span><span>{t('正在统计…')}</span>
      {/if}
    </div>
  {:else}
    {#if ds.first >= 0 || people.length}
      <div class="u-fbar" class:u-wrap={sides.length}>
        {@render seg(PRESETS.map(([k]) => [k, presetLabel(k)]), preset, pickPreset, t('时间范围'))}
        <button class="u-ib" class:u-busy={usage.loading} type="button" title={t('刷新')} aria-label={t('刷新')} onclick={refresh}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.75M13.2 2.6v2.9h-2.9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
        {#if sides.length}{@render seg(['all', ...sides].map((k) => [k, sideName(k)]), side, pickSide, t('来源'))}{/if}
      </div>
    {/if}
    <div class="u-calw" bind:this={calHost}></div>

    {#if ds.first < 0}
      {#if people.length}{@render users()}
      {:else}<div class="u-empty"><b>{t('暂无用量记录')}</b><span>{t('发送第一条消息后开始统计。')}</span></div>{/if}
    {:else if q}
      <div class="u-sum">
        <div class="u-hero">
          <div class="u-cap"><b>{rangeName}</b><span>{rangeSpan}</span></div>
          <div class="u-fig"><strong>{compact(q.tot.all)}</strong><span>token</span></div>
          <div class="u-delta">
            {#if delta != null}
              <svg viewBox="0 0 8 8" aria-hidden="true">{#if delta >= 0}<path d="M4 1l3.4 6H.6z" fill="currentColor"/>{:else}<path d="M4 7L.6 1h6.8z" fill="currentColor"/>{/if}</svg>
              <span>{pct(Math.abs(delta))}</span><i>{q.days === 1 ? t('较前一天') : t('较前 {n} 天', { n: q.days })}</i>
            {/if}
          </div>
          {#if sides.length && !sides.includes(side)}
            <div class="u-from">{#each sides as k (k)}<span>{sideName(k)} <b>{compact(q.s[k] || 0)}</b></span>{/each}</div>
          {/if}
        </div>
        <div class="u-kpis">
          {#each kpis as [v, s, l] (l)}
            <div class="u-kpi"><b>{v}{#if s}<small>{s}</small>{/if}</b><span>{l}</span></div>
          {/each}
        </div>
      </div>

      <div class="u-split">{@render seg([['agent', t('按 agent')], ['model', t('按模型')]], dim, pickDim, t('分组方式'))}</div>
      {#if list.length}
        <div class="u-sb" role="img" aria-label={list.map((s) => s.name + ' ' + pct(q[dimKey][s.key].all / q.tot.all)).join(', ')}>
          {#each list as s (s.key)}
            {@const v = q[dimKey][s.key].all}
            <button type="button" class="u-sb-p" class:u-dim={focusOn && focusOn !== s.key} style:flex-grow={v} style:background={s.color} style:color={inkOn(pal[s.slot])}
                    onclick={() => pickFocus(s.key)}
                    onpointerenter={(e) => { if (e.pointerType === 'mouse') { const r = e.currentTarget.getBoundingClientRect(); tip(mk('div', '', [tipHead(s.name, compact(v)), tipRow(s.color, pct(v / q.tot.all), t('占合计'))]), r.left + r.width / 2, r.top); } }}
                    onpointerleave={() => tip(null)}>
              {#if (v / q.tot.all) * width > 46}<span>{pct(v / q.tot.all)}</span>{/if}
            </button>
          {/each}
        </div>
        <div class="u-lg" class:u-has={!!focusOn}>
          {#each list as s (s.key)}
            <button type="button" class:u-on={focusOn === s.key} aria-pressed={focusOn === s.key} onclick={() => pickFocus(s.key)}><span class="u-sw" style:background={s.color}></span>{s.name}</button>
          {/each}
        </div>
      {/if}
      <div class="u-chart" bind:this={tlHost}></div>

      <section class="u-blk">
        <div class="u-lab"><span>{t('明细')}</span>
          {#if canCsv}
            <button class="u-btn u-ghost u-sm" type="button" onclick={exportCsv}>
              <svg viewBox="0 0 14 14" aria-hidden="true"><path d="M7 2v7.2M4 6.6l3 3 3-3M2.5 11.8h9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>{t('导出 CSV')}
            </button>
          {/if}
        </div>
        <div class="u-card u-tbl">
          <div class="u-tr u-hd">
            <span>{dim === 'agent' ? t('Agent') : t('模型')}</span>
            {#each [[t('输入'), 1], [t('缓存读取'), 2], [t('缓存写入'), 3], [t('输出'), 4]] as [l, i] (i)}<span class="u-n"><i style:background="var(--t{i})"></i>{l}</span>{/each}
            <span class="u-n">{t('合计')}</span><span class="u-n">{t('占比')}</span><span class="u-n">{t('请求')}</span>
          </div>
          {#each ranked as s (s.key)}
            {@const v = q[dimKey][s.key]}
            {@const isOpen = open.has(s.key)}
            <button type="button" class="u-tr u-rw" class:u-open={isOpen} class:u-dimmed={focusOn && focusOn !== s.key} aria-expanded={isOpen} onclick={() => toggleRow(s.key)}>
              <span class="u-nm">
                <span class="u-chev" aria-hidden="true"><svg viewBox="0 0 6 10" width="6" height="10"><path d="M1 1l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
                <span class="u-sw" style:background={s.color}></span>
                <span class="u-tx"><b>{#if s.mark}{@render mark(s.mark)}{/if}{s.name}</b>
                  <span class="u-mix">{#each [v.in, v.cr, v.cw, v.out] as x, i (i)}{#if x > 0}<i style:flex-grow={x} style:background="var(--t{i + 1})"></i>{/if}{/each}</span></span>
              </span>
              <span class="u-n">{num(v.in)}</span><span class="u-n">{num(v.cr)}</span><span class="u-n">{num(v.cw)}</span><span class="u-n">{num(v.out)}</span>
              <span class="u-n u-all">{compact(v.all)}<small>{pct(v.all / q.tot.all)}</small></span><span class="u-n">{pct(v.all / q.tot.all)}</span><span class="u-n">{compact(v.req)}</span>
            </button>
            <div class="u-subs" class:u-open={isOpen}>
              <div>
                {#if isOpen}
                  <div class="u-cells">
                    {#each [[t('输入'), v.in, 1], [t('缓存读取'), v.cr, 2], [t('缓存写入'), v.cw, 3], [t('输出'), v.out, 4]] as [l, x, i] (i)}
                      <div><i style:background="var(--t{i})"></i>{l}<b>{num(x)}</b></div>
                    {/each}
                  </div>
                  {#each subOf(s) as o (o.id)}
                    <div class="u-tr u-sub">
                      <span class="u-nm">{#if o.mark}{@render mark(o.mark)}{/if}{o.name}</span>
                      <span class="u-n">{num(o.v.in)}</span><span class="u-n">{num(o.v.cr)}</span><span class="u-n">{num(o.v.cw)}</span><span class="u-n">{num(o.v.out)}</span>
                      <span class="u-n u-all">{compact(o.v.all)}</span><span class="u-n">{pct(o.v.all / v.all)}</span><span class="u-n">{compact(o.v.req)}</span>
                    </div>
                  {/each}
                {/if}
              </div>
            </div>
          {/each}
          <div class="u-tr u-ft">
            <span class="u-nm">{t('合计')}</span>
            <span class="u-n">{num(q.tot.in)}</span><span class="u-n">{num(q.tot.cr)}</span><span class="u-n">{num(q.tot.cw)}</span><span class="u-n">{num(q.tot.out)}</span>
            <span class="u-n u-all">{compact(q.tot.all)}</span><span class="u-n">100%</span><span class="u-n">{compact(q.tot.req)}</span>
          </div>
        </div>
      </section>

      {@render users()}

      {#if q.tot.all > 0}
        <section class="u-blk">
          <div class="u-lab"><span>{t('流向')}</span></div>
          <div class="u-flow" bind:this={flowHost}></div>
        </section>

        <div class="u-two">
          <section class="u-blk">
            <div class="u-lab"><span>{t('时段')}</span>
              <span class="u-scale" aria-hidden="true"><span>{t('少')}</span>{#each [0, 1, 2, 3, 4] as i (i)}<i class="u-s{i}"></i>{/each}<span>{t('多')}</span></span>
            </div>
            <div bind:this={heatHost}></div>
          </section>
          <section class="u-blk">
            <div class="u-lab"><span>{t('记录')}</span></div>
            <div class="u-card">
              {#each records as [l, v, s] (l)}
                <div class="u-row"><span class="u-t">{l}</span><span class="u-v">{v}{#if s}<small>{s}</small>{/if}</span></div>
              {/each}
            </div>
          </section>
        </div>
      {/if}

      {#if genAny}
        <section class="u-blk">
          <div class="u-lab"><span class="u-studio">{@render mark('studio')}Media Studio</span></div>
          <div class="u-card u-gen">
            <div><b>{full(gen.img)}<small>{t('张')}</small></b><span>{t('图像')}</span></div>
            <div><b>{full(gen.vid)}<small>{t('秒')}</small></b><span>{t('视频')}</span></div>
            {#if gen.tts >= 60}<div><b>{Math.round(gen.tts / 60)}<small>{t('分钟')}</small></b><span>{t('语音')}</span></div>
            {:else}<div><b>{Math.round(gen.tts)}<small>{t('秒')}</small></b><span>{t('语音')}</span></div>{/if}
            <div><b>{full(gen.mus)}<small>{t('首')}</small></b><span>{t('音乐')}</span></div>
          </div>
        </section>
      {/if}
    {/if}
  {/if}
</div>

<style>
  /* 颜色：墨与象牙（和两套设置外壳同值）。分类色是七个低彩度矿物色，顺序固定、相邻两色在红绿色弱下也分得开；
     token 四类是同一支墨色的四档（输入 / 缓存读取 / 缓存写入 / 输出）。 */
  .u-uv {
    --panel: #fcfbf8; --raised: #ffffff; --ink: #1d1b18; --ink-2: rgba(29, 27, 24, .6); --ink-3: rgba(29, 27, 24, .42);
    --line: rgba(29, 27, 24, .085); --line-2: rgba(29, 27, 24, .16); --hover: rgba(29, 27, 24, .045); --sel: rgba(29, 27, 24, .07);
    --ctl: rgba(29, 27, 24, .1); --crit: #c4473b; --accent: #1d1b18;
    --c1: #b18d2a; --c2: #286da7; --c3: #416b25; --c4: #835392; --c5: #1d8869; --c6: #564a96; --c7: #aa4b5b; --c0: #b9b5ad;
    --t1: #b0afac; --t2: #8d8b88; --t3: #605e5b; --t4: #1d1b18;
    --h0: rgba(29, 27, 24, .06); --h1: rgba(29, 27, 24, .2); --h2: rgba(29, 27, 24, .4); --h3: rgba(29, 27, 24, .66); --h4: #1d1b18;
    --fs: 13px; --fs-row: 14px; --r-card: 12px; --card-ring: inset 0 0 0 1px var(--line);
    position: relative; color: var(--ink); font-size: var(--fs); line-height: 1.4; min-width: 0;
  }
  .u-uv.u-dark {
    --panel: #1a1917; --raised: #262420; --ink: #f1ece2; --ink-2: rgba(241, 236, 226, .62); --ink-3: rgba(241, 236, 226, .4);
    --line: rgba(241, 236, 226, .07); --line-2: rgba(241, 236, 226, .14); --hover: rgba(241, 236, 226, .05); --sel: rgba(241, 236, 226, .085);
    --ctl: rgba(241, 236, 226, .16); --crit: #e2725f; --accent: #ebe5d8;
    --c1: #b1913c; --c2: #4c8bc5; --c3: #598240; --c4: #9a6ba9; --c5: #45a786; --c6: #675ca7; --c7: #ba616e; --c0: #5c5954;
    --t1: #54524e; --t2: #797670; --t3: #a8a49d; --t4: #f1ece2;
    --h0: rgba(241, 236, 226, .06); --h1: rgba(241, 236, 226, .2); --h2: rgba(241, 236, 226, .4); --h3: rgba(241, 236, 226, .66); --h4: #f1ece2;
  }
  .u-uv.u-ios { --fs: 15px; --fs-row: 16px; --r-card: 18px; --card-ring: none; }
  .u-uv.u-ios.u-dark { --panel: #1a1917; } .u-uv.u-ios:not(.u-dark) { --panel: #fcfbf8; }

  button { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; }
  .u-blk { margin-top: 30px; }
  .u-blk.u-first { margin-top: 0; margin-bottom: 24px; }
  .u-lab { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 24px; margin: 0 2px 8px; font-size: 12px; font-weight: 500; color: var(--ink-3); }
  .u-ios .u-lab { font-size: 13px; margin: 0 4px 8px; }
  .u-card { border-radius: var(--r-card); background: var(--panel); box-shadow: var(--card-ring); overflow: hidden; }
  .u-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 28px; padding: 0 12px; border-radius: 9px; font-size: 13px; font-weight: 500; white-space: nowrap; transition: background .11s ease, color .11s ease; }
  .u-btn.u-sm { height: 24px; padding: 0 8px; font-size: 12px; border-radius: 6px; }
  .u-btn.u-sec { background: var(--panel); box-shadow: 0 0 0 1px var(--line-2); }
  .u-btn.u-ghost { color: var(--ink-2); } .u-btn.u-ghost:hover { background: var(--hover); color: var(--ink); }
  .u-btn svg { width: 14px; height: 14px; }
  .u-spin { width: 14px; height: 14px; border-radius: 50%; border: 1.8px solid var(--ctl); border-top-color: var(--ink-2); animation: u-rot .8s linear infinite; }
  @keyframes u-rot { to { transform: rotate(360deg); } }

  /* 分段控件：同桌面 DSegmented 的样子（等宽格 + 滑块） */
  .u-seg { position: relative; display: inline-grid; grid-auto-flow: column; grid-auto-columns: 1fr; height: 28px; padding: 2px; border-radius: 9px; background: var(--ctl); user-select: none; flex: none; }
  .u-seg .u-thumb { position: absolute; top: 2px; bottom: 2px; left: 2px; width: calc((100% - 4px) / var(--n)); transform: translateX(calc(var(--i) * 100%)); border-radius: 7px;
    background: var(--raised); box-shadow: 0 1px 3px rgba(0, 0, 0, .25), 0 0 0 .5px var(--line); transition: transform .19s cubic-bezier(.2, .8, .2, 1), opacity .15s ease; }
  .u-seg.u-none .u-thumb { opacity: 0; }
  .u-seg button { position: relative; z-index: 1; padding: 0 12px; font-size: 12px; font-weight: 500; line-height: 1; color: var(--ink-2); border-radius: 7px; white-space: nowrap; transition: color .11s ease; }
  .u-seg button:hover { color: var(--ink); } .u-seg button.u-on { color: var(--ink); font-weight: 600; }
  .u-seg button:focus-visible, .u-lg button:focus-visible, .u-btn:focus-visible, .u-tr.u-rw:focus-visible, .u-sb-p:focus-visible, .u-ib:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--line-2); }
  .u-ios .u-seg { height: 32px; border-radius: 10px; } .u-ios .u-seg .u-thumb { border-radius: 8px; } .u-ios .u-seg button { font-size: 13px; }

  .u-fbar { display: flex; align-items: center; gap: 10px; margin-bottom: 14px; }
  .u-fbar.u-wrap { flex-wrap: wrap; } .u-fbar.u-wrap .u-seg + .u-ib { order: 1; }
  .u-ib { width: 28px; height: 28px; border-radius: 8px; display: inline-flex; align-items: center; justify-content: center; color: var(--ink-3); margin-left: auto; transition: background .11s ease, color .11s ease; }
  .u-ib:hover { background: var(--hover); color: var(--ink); }
  .u-ib svg { width: 15px; height: 15px; } .u-ib.u-busy svg { animation: u-rot .9s linear infinite; }

  .u-calw { position: relative; min-height: 40px; }
  /* 选区轮廓画在格子外半个间距处，首末列会越出 viewBox：放行溢出，别把轮廓左右两边裁掉 */
  .u-calw :global(.u-cal) { display: block; overflow: visible; touch-action: pan-y; cursor: crosshair; user-select: none; -webkit-user-select: none; }
  .u-calw :global(.u-cal.u-quiet) { cursor: default; }
  .u-calw :global(.u-cal-c) { transition: opacity .18s ease; }
  .u-calw :global(.u-cal-c.u-out) { opacity: .32; }
  .u-calw :global(.u-cal-ring) { fill: none; stroke: var(--ink); stroke-width: 1.25; opacity: .9; pointer-events: none; }
  .u-uv :global(.u-l0) { fill: var(--h0); } .u-uv :global(.u-l1) { fill: var(--h1); } .u-uv :global(.u-l2) { fill: var(--h2); } .u-uv :global(.u-l3) { fill: var(--h3); } .u-uv :global(.u-l4) { fill: var(--h4); }
  .u-uv :global(.u-tick) { font-size: 10.5px; fill: var(--ink-3); font-variant-numeric: tabular-nums; }

  .u-sum { display: flex; align-items: flex-end; justify-content: space-between; gap: 28px; margin-top: 26px; }
  .u-cap { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--ink-3); white-space: nowrap; }
  .u-cap b { font-weight: 500; color: var(--ink-2); }
  .u-fig { display: flex; align-items: baseline; gap: 8px; margin-top: 2px; white-space: nowrap; }
  .u-fig strong { font-size: 52px; line-height: 58px; font-weight: 600; letter-spacing: -.035em; }
  .u-fig span { font-size: 14px; color: var(--ink-3); }
  .u-delta { display: inline-flex; align-items: center; gap: 5px; margin-top: 2px; font-size: 12px; color: var(--ink-2); white-space: nowrap; min-height: 17px; }
  .u-delta svg { width: 8px; height: 8px; } .u-delta i { font-style: normal; color: var(--ink-3); }
  .u-from { display: flex; flex-wrap: wrap; gap: 2px 14px; margin-top: 6px; font-size: 12px; color: var(--ink-3); } .u-from b { font-weight: 500; color: var(--ink-2); font-variant-numeric: tabular-nums; }
  .u-lab .u-aside { font-weight: 400; }
  .u-kpis { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(70px, auto); padding-bottom: 5px; }
  .u-kpi { padding: 0 14px; border-left: 1px solid var(--line); }
  .u-kpi:first-child { border-left: 0; padding-left: 0; } .u-kpi:last-child { padding-right: 0; }
  .u-kpi b { display: block; font-size: 19px; line-height: 25px; font-weight: 600; letter-spacing: -.015em; white-space: nowrap; }
  .u-kpi b small { font-size: 12px; font-weight: 400; color: var(--ink-3); letter-spacing: 0; }
  .u-kpi span { display: block; margin-top: 1px; font-size: 11.5px; color: var(--ink-3); white-space: nowrap; }

  .u-split { display: flex; margin-top: 26px; }
  .u-sb { display: flex; gap: 2px; height: 28px; margin-top: 12px; }
  .u-sb-p { min-width: 3px; flex-basis: 0; border-radius: 4px; display: flex; align-items: center; padding: 0 8px; overflow: hidden; font-size: 11.5px; font-weight: 600; font-variant-numeric: tabular-nums; transition: opacity .18s ease, filter .18s ease; }
  .u-sb-p.u-dim { opacity: .3; filter: grayscale(1); } .u-sb-p:hover { filter: brightness(1.08); }
  .u-lg { display: flex; flex-wrap: wrap; gap: 4px; margin: 10px -7px 0; }
  .u-lg button { display: inline-flex; align-items: center; gap: 7px; height: 24px; padding: 0 7px; border-radius: 6px; font-size: 12px; color: var(--ink-2); transition: background .11s ease, color .11s ease, opacity .18s ease; }
  .u-lg button:hover { background: var(--hover); color: var(--ink); }
  .u-lg button.u-on { background: var(--sel); color: var(--ink); } .u-lg.u-has button:not(.u-on) { opacity: .55; }
  .u-ios .u-lg button { height: 30px; font-size: 13px; }
  .u-sw { width: 9px; height: 9px; border-radius: 2.5px; flex: none; }
  .u-mk { width: 14px; height: 14px; flex: none; object-fit: contain; }

  .u-chart { position: relative; margin-top: 18px; min-height: 180px; }
  .u-chart > :global(svg) { display: block; }
  .u-chart > :global(svg.u-old) { position: absolute; inset: 0; animation: u-out .24s ease both; pointer-events: none; }
  .u-chart > :global(svg.u-new) { animation: u-in .24s ease both; }
  @keyframes u-out { to { opacity: 0; } } @keyframes u-in { from { opacity: 0; } }
  .u-uv :global(.u-grid) { stroke: var(--line); } .u-uv :global(.u-base) { stroke: var(--line-2); }
  .u-chart :global(.u-tl) { touch-action: pan-y; }
  .u-chart :global(.u-tl .u-bar) { transition: opacity .15s ease; } .u-chart :global(.u-tl .u-bar.u-dim) { opacity: .55; }
  .u-chart :global(.u-tl.u-probing .u-col:not(.u-on) .u-bar) { opacity: .42; }
  .u-chart :global(.u-tl.u-grow .u-col) { transform-box: fill-box; transform-origin: center bottom; animation: u-grow .46s cubic-bezier(.2, .8, .2, 1) both; animation-delay: calc(var(--i) * var(--stg)); }
  @keyframes u-grow { from { transform: scaleY(0); } }

  /* 明细表 */
  .u-tbl { font-variant-numeric: tabular-nums; }
  .u-tr { display: grid; grid-template-columns: minmax(150px, 1.7fr) repeat(5, minmax(56px, 1fr)) 48px 54px; align-items: center; column-gap: 6px; padding: 0 14px; position: relative; width: 100%; text-align: left; }
  .u-tr > :global(*) { min-width: 0; }
  .u-tr.u-hd { height: 34px; font-size: 11.5px; color: var(--ink-3); }
  .u-tr .u-n { text-align: right; white-space: nowrap; }
  .u-tr.u-hd .u-n { display: inline-flex; align-items: center; justify-content: flex-end; gap: 6px; }
  .u-tr.u-hd .u-n i { width: 8px; height: 8px; border-radius: 2px; flex: none; }
  .u-tr.u-rw { min-height: 50px; transition: background .11s ease; }
  .u-tr.u-rw:hover { background: var(--hover); }
  .u-tr.u-rw::before, .u-tr.u-sub::before, .u-tr.u-ft::before { content: ''; position: absolute; left: 14px; right: 14px; top: 0; height: 1px; background: var(--line); }
  .u-tr.u-ft::before { background: var(--line-2); }
  .u-tr.u-dimmed { opacity: .45; }
  .u-nm { display: flex; align-items: center; gap: 8px; min-width: 0; padding: 8px 0; }
  .u-nm .u-chev { width: 10px; flex: none; color: var(--ink-3); display: inline-flex; justify-content: center; transition: transform .2s cubic-bezier(.2, .8, .2, 1); }
  .u-tr.u-open .u-nm .u-chev { transform: rotate(90deg); }
  .u-nm .u-tx { min-width: 0; flex: 1; }
  .u-nm .u-tx b { display: flex; align-items: center; gap: 7px; font-size: var(--fs-row); font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .u-mix { display: flex; gap: 1.5px; height: 4px; margin-top: 6px; max-width: 150px; border-radius: 2px; overflow: hidden; }
  .u-mix i { min-width: 1px; flex-basis: 0; }
  .u-tr.u-rw .u-n { font-size: 13px; color: var(--ink-2); } .u-tr.u-rw .u-n.u-all { color: var(--ink); font-weight: 600; }
  .u-n.u-all small { display: none; }
  .u-tr.u-sub { min-height: 32px; font-size: 12.5px; color: var(--ink-2); background: var(--hover); }
  .u-tr.u-sub .u-nm { padding: 0 0 0 39px; gap: 7px; } .u-tr.u-sub .u-n { color: var(--ink-3); } .u-tr.u-sub .u-n.u-all { color: var(--ink-2); }
  .u-tr.u-sub::before { left: 53px; }
  .u-tr.u-ft { height: 40px; font-size: 13px; font-weight: 600; } .u-tr.u-ft .u-nm { padding-left: 18px; }
  .u-subs { display: grid; grid-template-rows: 0fr; transition: grid-template-rows .26s cubic-bezier(.2, .8, .2, 1); }
  .u-subs.u-open { grid-template-rows: 1fr; } .u-subs > div { overflow: hidden; min-height: 0; }
  .u-cells { display: none; }

  .u-flow :global(.u-al) { display: block; }
  .u-flow :global(.u-al-h) { font-size: 10.5px; fill: var(--ink-3); }
  .u-flow :global(.u-al-t) { font-size: 12px; fill: var(--ink); } .u-flow :global(.u-al-v) { font-size: 11px; fill: var(--ink-3); font-variant-numeric: tabular-nums; }
  .u-flow :global(.u-al-l) { opacity: .5; transition: opacity .16s ease; } .u-flow :global(.u-al-l.u-dim) { opacity: .16; }
  .u-flow :global(.u-al.u-lit .u-al-l) { opacity: .1; } .u-flow :global(.u-al.u-lit .u-al-l.u-on) { opacity: .78; }
  .u-flow :global(.u-al-n) { cursor: default; outline: none; } .u-flow :global(.u-al-n.u-pick) { cursor: pointer; }
  .u-two { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr); gap: 28px; margin-top: 30px; align-items: start; }
  .u-two .u-blk { margin-top: 0; }
  .u-two :global(.u-hm) { display: block; } .u-two :global(.u-hm-c:hover) { stroke: var(--ink); stroke-width: 1; }
  .u-scale { display: inline-flex; align-items: center; gap: 3px; font-weight: 400; } .u-scale i { width: 9px; height: 9px; border-radius: 2px; }
  .u-scale .u-s0 { background: var(--h0); } .u-scale .u-s1 { background: var(--h1); } .u-scale .u-s2 { background: var(--h2); } .u-scale .u-s3 { background: var(--h3); } .u-scale .u-s4 { background: var(--h4); }
  .u-scale span { margin: 0 3px; }

  .u-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 42px; padding: 8px 14px; position: relative; }
  .u-row + .u-row::before, .u-meter + .u-meter::before { content: ''; position: absolute; top: 0; left: 14px; right: 14px; height: 1px; background: var(--line); }
  .u-row .u-t { font-size: var(--fs-row); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .u-row .u-v { color: var(--ink); font-weight: 500; font-variant-numeric: tabular-nums; white-space: nowrap; } .u-row .u-v small { font-size: 12px; font-weight: 400; color: var(--ink-3); margin-left: 6px; }
  .u-meter { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1.4fr) auto; align-items: center; gap: 14px; min-height: 42px; padding: 8px 14px; position: relative; }
  .u-meter .u-mt { font-size: var(--fs-row); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .u-meter .u-tk { height: 4px; border-radius: 2px; background: var(--ctl); overflow: hidden; }
  .u-meter .u-tk i { display: block; height: 100%; border-radius: 2px; background: var(--accent); min-width: 2px; } .u-meter .u-tk i.u-hot { background: var(--crit); }
  .u-meter .u-fg { font-size: 13px; color: var(--ink-2); font-variant-numeric: tabular-nums; white-space: nowrap; text-align: right; } .u-meter .u-fg.u-hot { color: var(--crit); }

  .u-studio { display: inline-flex; align-items: center; gap: 7px; }
  .u-gen { display: grid; grid-template-columns: repeat(4, 1fr); }
  .u-gen > div { padding: 12px 14px 13px; border-left: 1px solid var(--line); } .u-gen > div:first-child { border-left: 0; }
  .u-gen b { display: block; font-size: 19px; line-height: 25px; font-weight: 600; letter-spacing: -.015em; }
  .u-gen b small { font-size: 12px; font-weight: 400; color: var(--ink-3); margin-left: 3px; letter-spacing: 0; }
  .u-gen span { font-size: 11.5px; color: var(--ink-3); }

  .u-empty { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 48px 0 28px; text-align: center; color: var(--ink-3); }
  .u-empty b { font-family: var(--font-brand-serif), Georgia, "Songti SC", serif; font-size: 19px; font-weight: 500; color: var(--ink); }
  .u-empty .u-btn { margin-top: 8px; }

  .u-mid .u-sum { flex-direction: column; align-items: stretch; gap: 18px; }
  .u-mid .u-kpis { grid-auto-columns: 1fr; }
  /* —— 窄（手机设置、桌面窄窗）—— */
  .u-narrow .u-fbar .u-seg { flex: 1; height: 34px; border-radius: 10px; } .u-narrow .u-fbar .u-seg button { font-size: 13px; padding: 0 4px; } .u-narrow .u-fbar .u-seg .u-thumb { border-radius: 8px; }
  .u-narrow .u-fbar.u-wrap .u-seg + .u-ib { order: 0; } .u-narrow .u-fbar.u-wrap .u-ib + .u-seg { flex: 1 0 100%; }
  .u-narrow .u-sum { flex-direction: column; align-items: stretch; gap: 16px; margin-top: 22px; }
  .u-narrow .u-fig strong { font-size: 48px; line-height: 54px; }
  .u-narrow .u-kpis { grid-auto-flow: row; grid-template-columns: repeat(3, 1fr); gap: 14px 0; padding: 0; }
  .u-narrow .u-kpi { padding: 0 12px; } .u-narrow .u-kpi:nth-child(3n + 1) { border-left: 0; padding-left: 0; }
  .u-narrow .u-kpi b { font-size: 18px; } .u-narrow .u-kpi span { font-size: 12px; }
  .u-narrow .u-two { grid-template-columns: 1fr; gap: 30px; }
  .u-narrow .u-row { min-height: 50px; padding: 9px 16px; } .u-narrow .u-row .u-v { font-size: 15px; }
  .u-narrow .u-row + .u-row::before, .u-narrow .u-meter + .u-meter::before { left: 16px; right: 0; }
  .u-narrow .u-meter { grid-template-columns: 1fr auto; row-gap: 7px; padding: 12px 16px; } .u-narrow .u-meter .u-tk { grid-column: 1 / -1; grid-row: 2; } .u-narrow .u-meter .u-fg { font-size: 15px; }
  .u-narrow .u-gen { grid-template-columns: repeat(2, 1fr); } .u-narrow .u-gen > div { padding: 13px 16px; } .u-narrow .u-gen > div:nth-child(odd) { border-left: 0; } .u-narrow .u-gen > div:nth-child(n + 3) { border-top: 1px solid var(--line); }
  .u-narrow .u-tr.u-hd, .u-narrow .u-tr.u-ft { display: none; }
  .u-narrow .u-tr.u-rw { grid-template-columns: 1fr auto; padding: 0 16px; min-height: 60px; }
  .u-narrow .u-tr.u-rw > .u-n { display: none; } .u-narrow .u-tr.u-rw > .u-n.u-all { display: block; font-size: 16px; line-height: 20px; }
  .u-narrow .u-tr.u-rw > .u-n.u-all small { display: block; margin-top: 2px; font-size: 12px; line-height: 15px; font-weight: 400; color: var(--ink-3); }
  .u-narrow .u-nm .u-tx b { font-size: 16px; } .u-narrow .u-mix { max-width: none; height: 5px; margin-top: 8px; } .u-narrow .u-nm { padding: 11px 0; gap: 10px; }
  .u-narrow .u-tr.u-rw::before, .u-narrow .u-tr.u-sub::before { left: 16px; right: 0; }
  .u-narrow .u-cells { display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px 14px; padding: 4px 16px 14px 36px; }
  .u-narrow .u-cells div { display: flex; align-items: center; gap: 7px; font-size: 13px; color: var(--ink-2); } .u-narrow .u-cells i { width: 8px; height: 8px; border-radius: 2px; flex: none; }
  .u-narrow .u-cells b { margin-left: auto; font-weight: 500; color: var(--ink); font-variant-numeric: tabular-nums; }
  .u-narrow .u-tr.u-sub { grid-template-columns: 1fr auto; padding: 0 16px; min-height: 38px; font-size: 14px; }
  .u-narrow .u-tr.u-sub > .u-n { display: none; } .u-narrow .u-tr.u-sub > .u-n.u-all { display: block; } .u-narrow .u-tr.u-sub .u-nm { padding-left: 20px; } .u-narrow .u-tr.u-sub::before { left: 36px; }
  .u-narrow .u-empty { padding: 40px 0 20px; }

  /* —— look：放进新设置外壳（多孔桥，令牌见 look/tokens.css）。没有卡片，行与行之间一道线，节名是宋体 —— */
  .u-uv.u-look {
    --panel: transparent; --raised: var(--lk-seg); --ink: var(--lk-ink); --ink-2: var(--lk-ink2); --ink-3: var(--lk-ink3); --line: var(--lk-line); --line-2: var(--lk-line);
    --hover: var(--lk-fill); --sel: var(--lk-press); --ctl: var(--lk-fill); --crit: var(--lk-red); --accent: var(--lk-ink); --r-card: 0; --card-ring: none; font-family: var(--lk-sans);
  }
  .u-look .u-blk { margin-top: 28px; }
  .u-look .u-lab { height: 44px; margin: 0; font: 600 17px/24px var(--lk-serif); color: var(--ink); }
  .u-look .u-scale, .u-look .u-lab .u-aside { font: 400 12px/16px var(--lk-sans); color: var(--ink-3); }
  .u-look .u-studio { gap: 10px; } .u-look .u-studio .u-mk { width: 18px; height: 18px; }
  .u-look .u-card { overflow: visible; border-top: 1px solid var(--line); }
  .u-look .u-btn.u-ghost { height: 24px; padding: 0; border-radius: 0; font: 400 13px/18px var(--lk-sans); color: var(--ink); box-shadow: inset 0 -1px 0 0 color-mix(in srgb, var(--lk-ink) 30%, transparent); }
  .u-look .u-btn.u-ghost:hover { background: none; box-shadow: inset 0 -1px 0 0 var(--lk-ink); } .u-look .u-btn.u-ghost svg { display: none; }
  .u-look .u-btn.u-sec { height: var(--lk-act); padding: 0 16px; border-radius: 99px; background: var(--lk-fill); box-shadow: none; }
  .u-look .u-seg { height: 30px; border-radius: 19px; } .u-look .u-seg .u-thumb { border-radius: 16px; box-shadow: var(--lk-segsh); }
  .u-look .u-seg button { font-size: 13px; font-weight: 400; } .u-look .u-seg button.u-on { font-weight: 500; }
  .u-look .u-ib { border-radius: 50%; color: var(--ink-2); }
  .u-look .u-fig strong { font: 300 52px/58px var(--lk-num); letter-spacing: -.02em; }
  .u-look .u-kpis { gap: 0 28px; } .u-look .u-kpi { padding: 0; border-left: 0; } .u-look .u-kpi b { font-size: 15px; line-height: 22px; font-weight: 500; letter-spacing: 0; } .u-look .u-kpi span { font-size: 12px; }
  .u-look .u-lg button { border-radius: 99px; } .u-look .u-mix { border-radius: 0; }
  .u-look .u-tr { width: calc(100% + 24px); margin: 0 -12px; padding: 0 12px; border-radius: 10px; }
  .u-look .u-tr.u-hd { font-size: 12px; } .u-look .u-tr.u-sub { background: none; }
  .u-look .u-tr.u-rw::before, .u-look .u-tr.u-ft::before { left: 12px; right: 12px; } .u-look .u-tr.u-sub::before { left: 51px; right: 12px; }
  .u-look .u-hd + .u-rw::before { display: none; } .u-look .u-hd { border-radius: 0; }
  .u-look .u-tr.u-hd::after { content: ''; position: absolute; left: 12px; right: 12px; bottom: 0; height: 1px; background: var(--line); }
  .u-look .u-row { padding: 8px 0; } .u-look .u-row + .u-row::before { left: 0; right: 0; }
  .u-look .u-gen > div { border-left: 0; padding: 14px 0 0; } .u-look .u-gen b { font-size: 15px; line-height: 22px; font-weight: 500; letter-spacing: 0; }
  .u-look .u-empty b { font: 600 20px/28px var(--lk-serif); }
  .u-look.u-narrow .u-fbar .u-seg { height: 38px; border-radius: 19px; } .u-look.u-narrow .u-fbar .u-seg .u-thumb { border-radius: 16px; } .u-look.u-narrow .u-fbar .u-seg button { font-size: 14px; }
  .u-look.u-narrow .u-split .u-seg { height: 38px; } .u-look.u-narrow .u-split .u-seg button { font-size: 14px; } .u-look.u-narrow .u-ib { width: 38px; height: 38px; }
  .u-look.u-narrow .u-kpis { gap: 14px 16px; } .u-look.u-narrow .u-kpi { padding: 0; } .u-look.u-narrow .u-kpi b { font-size: 16px; }
  .u-look.u-narrow .u-tr.u-rw, .u-look.u-narrow .u-tr.u-sub { padding: 0 12px; } .u-look.u-narrow .u-cells { padding: 4px 0 14px 32px; } .u-look.u-narrow .u-tr.u-rw::before { left: 12px; right: 12px; } .u-look.u-narrow .u-hd + .u-rw::before { display: none; }
  .u-look.u-narrow .u-row { padding: 9px 0; } .u-look.u-narrow .u-gen { gap: 0 16px; } .u-look.u-narrow .u-gen > div { padding: 14px 0; } .u-look.u-narrow .u-gen > div:nth-child(n + 3) { border-top: 1px solid var(--line); }

  /* 提示卡挂在 body 上：颜色自带一套 */
  :global(.u-tip) {
    position: fixed; z-index: 1000; left: 0; top: 0; pointer-events: none; min-width: 132px; max-width: 260px; padding: 9px 11px; border-radius: 10px;
    background: #ffffff; color: #1d1b18; box-shadow: 0 0 0 1px rgba(29, 27, 24, .16), 0 10px 28px rgba(0, 0, 0, .18);
    font-family: var(--font-brand-sans), system-ui, "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif; font-size: 12px; line-height: 1.4;
    opacity: 0; visibility: hidden; transition: opacity .1s ease, visibility 0s .1s; font-variant-numeric: tabular-nums;
  }
  :global(.u-tip.u-dark) { background: #262420; color: #f1ece2; box-shadow: 0 0 0 1px rgba(241, 236, 226, .14), 0 10px 28px rgba(0, 0, 0, .4); }
  :global(.u-tip.u-ios) { font-size: 13px; }
  :global(.u-tip.u-on) { opacity: 1; visibility: visible; transition: opacity .1s ease; }
  :global(.u-tip .u-th) { display: flex; justify-content: space-between; gap: 14px; margin-bottom: 6px; opacity: .72; white-space: nowrap; }
  :global(.u-tip .u-th b) { opacity: 1; font-weight: 600; }
  :global(.u-tip .u-tr2) { display: flex; align-items: center; gap: 8px; height: 19px; white-space: nowrap; }
  :global(.u-tip .u-tr2 i) { width: 10px; height: 2.5px; border-radius: 2px; flex: none; }
  :global(.u-tip .u-tr2 b) { font-weight: 600; min-width: 46px; }
  :global(.u-tip .u-tr2 span) { opacity: .72; overflow: hidden; text-overflow: ellipsis; }
  :global(.u-tip .u-tr2 em) { margin-left: auto; padding-left: 10px; font-style: normal; opacity: .5; }
  @media (prefers-reduced-motion: reduce) { .u-uv :global(*) { animation-duration: .01ms !important; transition-duration: .01ms !important; } }
</style>
