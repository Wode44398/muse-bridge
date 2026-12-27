<script>
  // 上下文用量环 + 用量弹层——官方 claude.ai/code 同款（2026-09-01 逆向桌面包 shared-10-3
  // ChatContextRing / c2d611398 popover body / ce96f5751 breakdown）：
  // - 环：16px、r=(16-2)/2、描边 2、-90° 起笔、圆头；填充 = 正看会话的上下文占比（没有分布
  //   数据时退到 result 事件给的粗填充，再没有才退到额度桶峰值——官方 uI 同序）；
  //   色按官方阈值 ≥90 critical / ≥75 warning，normal 用本页星芒色（彩色只留星芒）。
  // - 弹层 360px：「Context window」行（摘要 + 展开箭头）→ 收起态 4px 进度条 / 展开态
  //   分段计量条与图例（ContextBreakdown）；分隔线；「Plan usage」各桶（4px 条）。
  //   没会话或没数据：「发一条消息后显示」；分布超过 5 分钟且没在跑：「更新于 …」。
  // 数据源：SSE ctx_usage（每轮 done 后 SDK getContextUsage 精确档）+ /api/status?session=
  //（刷新/换设备恢复）；30s 轮询 + 回前台立刷（后台标签页不空转）。
  // - 一键压缩行（官方 c2d611398 Me / ca80fca8d EW，2026-10-08 逆向）：计量条下方一行，左边
  //   「距自动压缩还有 420k」/「即将自动压缩」，右边 xs secondary 按钮「Compact session」；
  //   本轮在跑或离线时置灰并给原因，压缩进行中不摆。点了 = 关弹层 + 往本会话发 /compact。
  //   官方只在上下文 ≥50% 时出现，这里有数据就摆（维护者要随手一键压）。
  // - 自动压缩点滑块（bridge 自加，2026-10-10）：计量条上一颗竖条手柄，位置 = 压缩点 / 模型窗口
  //  （1M 窗口拖到正中 = 500k 压缩）；拖到默认点及以右 = 默认。全局偏好 prefs.compactFrac，随每条
  //   消息带给服务端换成官方设置项 autoCompactWindow（ctx-usage.mjs compactWindowFor），下条消息起生效。
  // - 12-06 额度贴着「这一条会用的模型」走（维护者：只有用 Fable 时才该看到 Fable 那一行；新对话也要直接显示按所选模型会分到的号）：
  //   model = 输入框所选模型（Composer 递进来），refresh 带上它，服务端按「会话 + 模型家族」认号、新对话预估落位；
  //   各模型独占的周桶（Fable / Opus / Sonnet / model_<名>）只在所选模型是那一家时才摆，共用的 5 小时 / 每周照旧；
  //   自定义 API 模型不占订阅额度，额度小节只留一句说明。
  import { onMount, untrack } from 'svelte';
  import { api } from '../lib/api.js';
  import { status, session, me, ui, prefs, savePrefs } from '../lib/state.svelte.js';
  import { chat, send } from '../lib/chat.svelte.js';
  import { relTime } from '../lib/format.js';
  import { ctxSummary, ctxLevel, fmtResetAt, fmtCompact } from '../lib/ctxUsage.js';
  import { cp } from '../lib/claudeProviders.svelte.js';
  import { busOn } from '../lib/bus.js';
  import ContextBreakdown from './ContextBreakdown.svelte';
  import { t, tr, isEn } from '../lib/i18n.js';
  // 自动压缩点 2026-10-20 起存服务端（设置 › Claude › 对话，按身份多设备同步）：读 cs.values.compactFrac，拖动写回设置
  import { cs as claudeCs, setClaudeSetting } from '../lib/claudeSettings.svelte.js';
  // - 11-11 与权限模式芯片并成一颗：环色 = 当前权限模式（手动灰 / 接受编辑紫 / 计划青 / 自动橙 / 绕过权限红，
  //   紫 / 青与 CLI 的 autoAccept / planMode 同色系），轨道是同色的淡色——新对话填充为 0 时也认得出档位；
  //   填充仍是上下文占比（不再随 75% / 90% 变色，弹层里的条照旧变）。项目对话：环心一颗点；绕过权限待生效：轨道先泛红。
  //   弹层由 PermissionModePicker 出（上半五档），这里的用量小节当片段递进去。
  import PermissionModePicker from './claude/PermissionModePicker.svelte';
  import { perm, currentMode, clampModeLocal, modeView, modeLabel, isProjectView, modeShapeOf, runModeInfo } from '../lib/permissions.svelte.js';

  let { model = '', custom = false } = $props();

  const mode = $derived(currentMode() || clampModeLocal(claudeCs.values.permissionMode));
  const proj = $derived(isProjectView(session.id));
  // 插件运行模式（服务端 src/runtime/claude-modes.mjs）：环心一个空心小圈，悬停标题写模式名
  const runMode = $derived(runModeInfo(modeShapeOf(session.id)));
  const runName = $derived(runMode ? (isEn() && runMode.labelEn ? runMode.labelEn : runMode.label) : '');
  const pending = $derived.by(() => {
    if (!session.id) return null;
    const live = perm.modes[session.id];
    return live ? (live.pendingMode || null) : (modeView()?.pendingMode || null);
  });
  const modeTitle = $derived(proj ? t('项目对话：仅负责规划与分派，由讨论串执行') + ' · ' + t('讨论串权限模式：{mode}', { mode: modeLabel(mode) })
    : runMode ? t('运行模式：{name}', { name: runName }) + ' · ' + t('权限模式：{mode}', { mode: modeLabel(mode) })
    : pending ? t('Claude 完成本轮后将开启绕过权限')
    : t('权限模式：{mode}', { mode: modeLabel(mode) }) + (mode === 'auto' || mode === 'bypassPermissions' ? ' · ' + t('Claude 可以不经询问修改或删除文件') : ''));

  let open = $state(false);
  let expanded = $state(false);
  let ringBtn = $state();
  let dir = $state('up');
  function toggle() {
    if (!open && ringBtn) { const r = ringBtn.getBoundingClientRect(); dir = (window.innerHeight - r.bottom) >= r.top ? 'down' : 'up'; }
    open = !open;
    if (open) refresh();
  }

  // 官方行名（"5-hour limit" / "Weekly · all models" / "Weekly · Fable"…）的中文同构；
  // 按模型分桶的键（seven_day_fable / weekly_xxx）带 label 字段时直接用服务端给的显示名。
  // 桶名语义按 CLI 自己的文案表（claude.exe eF）：seven_day_overage_included = "Fable limit"——就是官方
  // 「Weekly · Fable」那一桶，之前误标成「含超额」；overage = 用量信用（usage credit）额度，官方弹层不摆。
  const LABELS = {
    five_hour: t('5 小时上限'), seven_day: t('每周 · 所有模型'),
    seven_day_overage_included: t('每周 · Fable'), seven_day_opus: t('每周 · Opus'), seven_day_sonnet: t('每周 · Sonnet'),
    seven_day_fable: t('每周 · Fable'), seven_day_oauth_apps: t('每周 · 连接的应用'),
    weekly: t('每周'), opus_weekly: t('每周 · Opus'), sonnet_weekly: t('每周 · Sonnet'),
  };
  const HIDDEN = new Set(['overage']);
  const label = (r) => r.label ? t('每周 · {label}', { label: tr(r.label) }) : (LABELS[r.key] || t('额度 · {key}', { key: String(r.key).replace(/_/g, ' ') }));
  // 桶排序照官方：5 小时 → 每周全模型 → 各模型周桶 → 其余。
  const ORDER = ['five_hour', 'seven_day'];
  const rank = (r) => { const i = ORDER.indexOf(r.key); return i < 0 ? 10 : i; };
  // 同一桶两个来源（SDK usage 的 model_scoped 带 label "Fable" / 事件的 seven_day_overage_included）只留一行：
  // 有服务端标好名的 model_ 桶就藏掉事件桶。
  function dedupe(list) {
    const hasModelFable = list.some((r) => r.key.startsWith('model_') && /fable/i.test(r.label || ''));
    return list.filter((r) => !HIDDEN.has(r.key) && !(hasModelFable && r.key === 'seven_day_overage_included'));
  }
  // 各家族独占的桶（与服务端 account-router/buckets.mjs relevantBucket 同口径）：所选模型不是这一家就不摆。
  // 认不出家族的模型（自动选模型等）全摆；共用桶与不分模型的桶（连接的应用）恒摆。
  const FAMILY_OF_KEY = {
    seven_day_overage_included: 'fable', seven_day_fable: 'fable',
    seven_day_opus: 'opus', opus_weekly: 'opus', seven_day_sonnet: 'sonnet', sonnet_weekly: 'sonnet',
  };
  const modelLc = $derived(String(model || '').toLowerCase());
  const knownFamily = $derived(['fable', 'opus', 'sonnet', 'haiku'].some((f) => modelLc.includes(f)));
  function forModel(r) {
    if (!knownFamily) return true;
    if (r.key.startsWith('model_')) return !r.label || modelLc.includes(String(r.label).toLowerCase());
    const fam = FAMILY_OF_KEY[r.key];
    return !fam || modelLc.includes(fam);
  }
  // 逐桶的取数时刻：比弹层整体的 updatedAt 老 1 小时以上就单独标出来——五小时桶每帧都刷，
  // Fable 周桶只在事件带上它时才刷，两边不同步时别让人以为都是「刚刚」。
  const STALE_MS = 3600_000;
  const rowStale = (r) => (r.at && lim.updatedAt && lim.updatedAt - r.at > STALE_MS ? r.at : null);

  async function refresh() {
    if (me.kind === 'none') return;   // 没登录（单 agent 模式下登录框压在 Claude 页上）：不白撞 401
    try {
      const sid = session.id;
      // 带上正看的会话 → 后端回它自己的 context 填充；带上所选模型 → 额度按这个模型会用的号回（自定义 API 不带，不走号池）
      const d = await api.status(sid, custom ? '' : model);
      status.limits = d.limits || null;
      status.context = d.context || null;
      if (d.context && d.context.sessionId) status.contexts[d.context.sessionId] = d.context;
      // 上下文分布 / 实际生效 effort（/api/status 随会话回）：刷新页面、换设备打开旧会话时恢复。
      if (session.id && d.contextUsage && d.contextUsage.max) status.usages[session.id] = d.contextUsage;
      if (session.id && d.effort && typeof d.effort === 'object') status.efforts[session.id] = { level: d.effort.level || null, at: d.effort.at || Date.now() };
      if ('plan' in d) status.plan = d.plan || null;
      status.updatedAt = d.updatedAt || Date.now();
      // 等回来时已经换了模型：这份是按旧模型认的号，丢掉（换模型那次刷新会补上）
      //（不带 model 字段 = 没按模型认号：自定义 API、或没升级的服务端，照收）
      const fresh = d.session && (!d.session.model || d.session.model === (custom ? '' : model || ''));
      if (fresh && d.session.sessionId) status.sessionLimits[d.session.sessionId] = d.session;
      else if (fresh && !sid) status.draftLimits = d.session;   // 新对话：按所选模型预估的那个号
    } catch {}
  }
  // 换模型 / 换会话当场重取（不等 30 秒轮询）：新对话里从 Opus 换到 Fable，号和行都跟着变。
  let lastKey = '';
  $effect(() => {
    const key = (session.id || '') + '|' + (custom ? '' : model);
    if (key === lastKey) return;
    const first = !lastKey;
    lastKey = key;
    if (!first) untrack(() => refresh());   // 第一次由 onMount 刷
  });
  // 后台标签页不空转轮询（省电省流量），回前台立即刷一次补上。
  onMount(() => {
    refresh();
    const iv = setInterval(() => { if (!document.hidden) refresh(); }, 30000);
    const onVis = () => { if (!document.hidden) refresh(); };
    document.addEventListener('visibilitychange', onVis);
    // 成员登录、换了账号，或服主改了提供哪些：下一条消息用谁的跟着变
    const off = busOn((e) => { if (e?.type === 'own.accounts' && e.agent === 'claude') refresh(); }, { replay: false });
    return () => { clearInterval(iv); document.removeEventListener('visibilitychange', onVis); off(); };
  });

  // 额度看「这个会话实际在用的号」：智能分派下各会话各绑各的号，激活号只是兜底（12-04 维护者：会话在花的号和弹层显示的号不是一个）。
  // 服务端还没给这个会话的那份（新对话还没发消息 / 旧服务端）才退回激活号的。
  // 新对话（以及刚发出第一条、流式帧还没带回会话那份时）看按所选模型预估的号。
  const draft = $derived(status.draftLimits && (!status.draftLimits.model || status.draftLimits.model === (custom ? '' : model || '')) ? status.draftLimits : null);
  const lim = $derived((session.id && status.sessionLimits[session.id]) || draft || { limits: status.limits, updatedAt: status.updatedAt, plan: status.plan, noFiveHour: status.noFiveHour });
  // 重置时刻已过的桶（服务端过 1 小时才清，期间还是重置前那帧的读数，常见「100% · 已拒绝」）：按 0% 显示、标「已重置」——
  // 分派那边也按已重置算，预估出来的号别看着像是满的。
  const rows = $derived(custom ? [] : dedupe(Object.entries(lim.limits || {}).map(([key, v]) => {
    const done = !!v.resetsAt && v.resetsAt <= nowTick;
    return done ? { key, ...v, pct: 0, pctPrecise: undefined, done } : { key, ...v };
  })).filter(forModel).sort((a, b) => rank(a) - rank(b)));
  // 套餐名（"Max (20x)"）：/api/status 的 plan 字段有就摆进标题（官方「Plan usage limits · Max (20x)」）。
  // 号池不止一个号时（只给管理员）再跟上号名，认得出这份额度是哪个号的。
  const planLabel = $derived(lim.plan ? ' · ' + lim.plan : '');
  // 成员：这份额度是谁的（服务端只对他回 side）。自己的写账号名，服务器提供的不说是哪个号
  const whose = $derived(custom ? '' : lim.side === 'own' ? t('自己的账号「{name}」', { name: tr(lim.label) }) : lim.side === 'shared' ? t('服务器账号') : lim.label ? (lim.predicted ? t('预计') + ' ' : '') + lim.label : '');
  const managed = $derived(!!cp.models.find((m) => m.id === model)?.managed);
  // 正看会话自己的上下文数据；旧 status.context 恰好属于本会话时兜底（多对话并发防串台）。
  const usage = $derived(session.id ? (status.usages[session.id] || null) : null);
  const ctxRow = $derived(session.id
    ? (status.contexts[session.id] || (status.context && status.context.sessionId === session.id ? status.context : null))
    : null);
  // 轮中实时填充（每次 API 调用后到）比上一轮的精确分布新 → 环按填充画；轮末 ctx_usage 到了又换回分布。
  const ctx = $derived.by(() => {
    if (usage && !(ctxRow && ctxRow.at && ctxRow.at > (usage.at || 0))) return ctxSummary(usage.total, usage.max);
    if (ctxRow) return ctxSummary(ctxRow.used, ctxRow.total);
    return null;
  });
  // 实时填充比分布新时，计量条与「距自动压缩」也跟着它走（11-20：标题 948k/95% 而条和提示还停在上份分布的
  // 107k、写着「还有 860k」）：差额记到 Messages 类、从 Free 里扣，其余类别照旧。
  const liveUsage = $derived.by(() => {
    if (!usage || !ctxRow || !ctxRow.at || ctxRow.at <= (usage.at || 0)) return usage;
    const used = Number(ctxRow.used) || 0, delta = used - (Number(usage.total) || 0);
    if (!used || !delta) return usage;
    const cats = (usage.categories || []).map((c) => {
      if (/^messages$/i.test(String(c.name || ''))) return { ...c, tokens: Math.max(0, (c.tokens || 0) + delta) };
      if (c.kind === 'free') return { ...c, tokens: Math.max(0, (c.tokens || 0) - delta) };
      return c;
    });
    return { ...usage, categories: cats, total: used, pct: usage.max ? Math.round(used / usage.max * 100) : usage.pct };
  });
  const hasCtx = $derived(!!ctx);
  const tightest = $derived(rows.filter((r) => r.pct != null).sort((a, b) => b.pct - a.pct)[0] || null);
  const planPeak = $derived(tightest ? Math.round(tightest.pct) : null);
  // 官方 uI：有上下文数据 → 环画上下文占比；否则画额度桶峰值；都没有 → 空环。
  const pct = $derived(hasCtx ? (ctx.pct ?? 100) : (planPeak ?? 0));
  const level = $derived(ctxLevel(pct));
  const stale = $derived(usage && !session.busy && Date.now() - (usage.at || 0) > 300_000 ? usage.at : null);

  // 一键压缩。剩余量照官方 bW：阈值 = autoCompactThreshold（0 < 阈值 < 窗口）否则 窗口 − buffer 类别；
  // 剩余 < 30k →「即将自动压缩」，否则向下取到两位有效数字（官方 yW：421,735 → 420k）。
  const compacting = $derived(!!chat.messages.at(-1)?.compacting);
  const showCompact = $derived(!!session.id && hasCtx && !compacting);
  const compactBlock = $derived(ui.offline ? t('重新连接后可用') : session.busy ? t('本轮结束后可用') : '');
  // 默认压缩点 = 原生窗口 − 预留（CLI 的 窗口 − 阈值，实测 33k）。上一轮若带了 autoCompactWindow，
  // threshold 是按那个窗口算的，预留要用它（autocompact.window）去减，别把覆盖值当成默认。
  const defaultAt = $derived.by(() => {
    if (!usage || !usage.max) return 0;
    const ac = usage.autocompact || {};
    const th = Number(ac.threshold) || 0, win = Number(ac.window) || usage.max;
    if (th > 0 && th < win) return usage.max - (win - th);
    const buf = (usage.categories || []).find((c) => c.kind === 'buffer')?.tokens || 0;
    return buf > 0 && buf < usage.max ? usage.max - buf : 0;
  });
  const defaultFrac = $derived(defaultAt ? defaultAt / usage.max : 1);
  // 最低压到 100k（再低系统提示词+工具定义就占满，会反复压缩）；200k 窗口即 50%。
  const minFrac = $derived(usage?.max ? Math.ceil(100_000 / usage.max * 100) / 100 : 1);
  const canTune = $derived(!!defaultAt && usage.autocompact?.enabled !== false && minFrac < defaultFrac);
  const isDefault = (f) => f >= defaultFrac - 0.005;
  let dragFrac = $state(null);   // 拖动中的值，松手（change）才落进 prefs
  const savedFrac = $derived(claudeCs.values.compactFrac);
  const curFrac = $derived(dragFrac ?? (savedFrac && !isDefault(savedFrac) ? Math.max(minFrac, savedFrac) : defaultFrac));
  // 与服务端同口径：压缩点 = round(比例 × 原生窗口)。
  const compactAt = $derived(isDefault(curFrac) ? defaultAt : Math.round(curFrac * usage.max));
  function tuneInput(e) { dragFrac = Number(e.currentTarget.value); }
  function tuneCommit(e) {
    const v = Number(e.currentTarget.value);
    setClaudeSetting('compactFrac', isDefault(v) ? null : Math.min(1, Math.max(0.01, v))).catch(() => {});   // 写失败乐观值自动回滚
    dragFrac = null;
  }

  const compactHint = $derived.by(() => {
    if (!usage || !usage.max || usage.autocompact?.enabled === false) return '';
    if (dragFrac != null) return isDefault(dragFrac) ? t('默认在 {tokens} 时自动压缩', { tokens: fmtCompact(defaultAt) }) : t('达到 {tokens} 时自动压缩', { tokens: fmtCompact(compactAt) });
    const at = canTune ? compactAt : defaultAt;
    if (!at) return '';
    const left = at - (Number(liveUsage.total) || 0);
    if (left <= 0) return t('下一条消息前自动压缩');
    if (left < 30_000) return t('即将自动压缩');
    const n = Math.floor(left), step = 10 ** Math.max(0, String(n).length - 2);
    return t('距自动压缩还有 {tokens}', { tokens: fmtCompact(Math.floor(n / step) * step) });
  });
  function compactNow() {
    if (compactBlock) return;
    open = false;
    send('/compact', []);   // 显式空附件：不吞输入框里暂存的附件
  }

  // 提示缓存冷了（设置 › Claude › 对话 ›「提示缓存快过期时」，11-14）：这个会话空闲过了缓存寿命（服务端随用量记录给
  // usage.cacheTtlMin，按模型算；订阅号 1 小时）→ 环右上角一颗反色小点（暗色主题用亮色、亮色主题用暗色，即前景色），
  // 弹层里写一句为什么。「不提示」不出；「自动压缩」也出（没压成、或对话太短不值得压时，提醒照样有用）。
  // 对话部分（Messages 类别）不到 2 万 token 的不提示：重读的几乎都是系统提示，便宜。
  let nowTick = $state(Date.now());
  onMount(() => { const iv = setInterval(() => { nowTick = Date.now(); }, 30_000); return () => clearInterval(iv); });
  const cacheMode = $derived(claudeCs.values.cacheExpiry || 'hint');
  const msgTok = (u) => Number((u?.categories || []).find((c) => /^messages$/i.test(String(c.name || '')))?.tokens) || 0;
  const coldMin = $derived.by(() => {
    if (cacheMode === 'off' || !session.id || session.busy || compacting || !usage) return null;
    const ttl = Number(usage.cacheTtlMin) || 0;
    if (!ttl || !usage.at || msgTok(usage) < 20_000) return null;
    const idle = Math.floor((nowTick - usage.at) / 60_000);
    return idle >= ttl ? idle : null;
  });

  // 官方 eI：size 16 → r 7、周长 2πr、描边 2。
  const R = 7, C = 2 * Math.PI * R;
</script>

<div class="qr-wrap" data-stage="quota">
  <button class="qr-btn" bind:this={ringBtn} aria-haspopup="menu" aria-expanded={open}
    aria-label={[proj ? t('项目对话 · 讨论串权限模式：{mode}', { mode: modeLabel(mode) }) : runMode ? t('运行模式：{name}', { name: runName }) + ' · ' + t('权限模式：{mode}', { mode: modeLabel(mode) }) : t('权限模式：{mode}', { mode: modeLabel(mode) }), t('用量'), hasCtx ? 'Context ' + ctx.summary : '', planPeak != null ? 'Plan ' + planPeak + '%' : ''].filter(Boolean).join(' · ')}
    title={modeTitle + ' · ' + t('查看用量') + (coldMin != null ? ' · ' + t('提示缓存可能已过期') : '') + ' · Ctrl+Shift+M'} onclick={toggle}>
    <svg viewBox="0 0 16 16" class="qr m-{mode}" class:pend={!!pending} aria-hidden="true">
      <circle cx="8" cy="8" r={R} class="track" />
      <circle cx="8" cy="8" r={R} class="arc" stroke-dasharray={C} stroke-dashoffset={C * (1 - Math.max(0, Math.min(100, pct)) / 100)} />
      {#if proj}<circle cx="8" cy="8" r="2" class="core" />{:else if runMode}<circle cx="8" cy="8" r="2.1" class="core-o" />{/if}
    </svg>
    {#if coldMin != null}<span class="qr-cold" aria-hidden="true"></span>{/if}
  </button>

  <!-- 弹层：上半权限模式（PermissionModePicker 自己的行），下半是这里的用量小节 -->
  <PermissionModePicker {open} {dir} ontoggle={toggle} onclose={() => (open = false)}>
    {#snippet usageSection()}
      <!-- Context window：只认「正看的这个会话」自己的数据；greeting 空态不摆底噪。
           官方：有分布时计量条常显，展开（›）只是多出图例与小节；没分布只有粗填充时是一根 4px 条。 -->
      <div class="qb-sec">
        <button class="qb-h" aria-expanded={usage ? expanded : undefined} disabled={!usage} onclick={() => (expanded = !expanded)}>
          <span class="qb-k">Context window</span>
          {#if hasCtx}<span class="qb-v">{ctx.summary}</span>{/if}
          {#if usage}<span class="qb-car" class:on={expanded}><svg viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 2l3 3-3 3"/></svg></span>{/if}
        </button>
        <div class="qb-body" class:tune={canTune}>
          {#if !hasCtx}
            <div class="qb-note">{t('发送消息后显示上下文用量')}</div>
          {:else if usage}
            <div class="qb-meter">
              <ContextBreakdown usage={liveUsage} compact={true} legend={expanded} />
              {#if canTune}
                <!-- 原生 range 管拖动/键盘/读屏；它只铺在计量条的 [最小值, 100%] 那段上，左右再各外扩半个滑块宽
                    （7px），滑块中心才与计量条上的百分比位置对齐。看得见的手柄是下面那根竖条，range 本身全透明 -->
                <input class="qb-range" type="range" style="left:calc({minFrac * 100}% - 7px)" min={minFrac} max="1" step="0.01" value={curFrac}
                  aria-label={t('自动压缩点')} aria-valuetext={fmtCompact(compactAt)}
                  oninput={tuneInput} onchange={tuneCommit} />
                <span class="qb-knob" class:moved={!isDefault(curFrac)} class:drag={dragFrac != null} style="left:{curFrac * 100}%" aria-hidden="true"></span>
              {/if}
            </div>
          {:else}
            <div class="qb-bar" role="progressbar" aria-valuenow={ctx.pct ?? 0} aria-valuemin="0" aria-valuemax="100"><span class="qb-fill {level}" style="width:{Math.min(100, ctx.pct ?? 100)}%"></span></div>
          {/if}
        </div>
        {#if showCompact}
          <div class="qb-compact">
            <span class="qb-chint" id="qb-chint">{compactHint}</span>
            <!-- 禁用的按钮不吃悬停，原因挂在外层（官方 DisabledReason 包一层同理） -->
            <span class="qb-cwrap" title={compactBlock || undefined}>
              <button class="qb-cbtn" disabled={!!compactBlock} aria-describedby={compactHint ? 'qb-chint' : undefined} onclick={compactNow}>
                <span class="qb-cpaint" aria-hidden="true"></span>
                <span class="qb-clbl">{t('压缩会话')}</span>
              </button>
            </span>
          </div>
        {/if}
        {#if coldMin != null}
          <div class="qb-note">{t('已空闲 {min} 分钟，提示缓存可能已过期。下一条消息将按全价重新读取整段对话。', { min: coldMin })}</div>
        {:else if stale}<div class="qb-note">{t('更新于 {time} · 发送消息后刷新', { time: relTime(stale) })}</div>{/if}
      </div>
      <div class="qb-div"></div>
      <!-- 官方「Plan usage limits · Max (20x)」+ 每桶：名字 / 重置时刻 + 百分比 / 4px 条 -->
      <div class="qb-sec">
        <!-- predicted：这个模型在本会话还没绑号（新对话 / 刚换了模型家族），显示的是按智能分派预估会落到的号 -->
        <div class="qb-h static"><span class="qb-k plan" title={whose || undefined}>Plan usage limits{custom ? '' : planLabel}{whose ? ' · ' + whose : ''}</span>{#if rows.length && lim.updatedAt}<span class="qb-v">{relTime(lim.updatedAt)}</span>{/if}</div>
        <div class="qb-body plan">
          {#if custom}
            <div class="qb-note">{me.kind !== 'user' || !cp.modelsReady ? t('自定义 API 模型由服务商计费，不占用订阅额度。') : managed ? t('此模型由服务器提供，用量计入你的服务器额度。') : t('此模型来自你自己的模型服务，由服务商计费，不计入服务器额度。')}</div>
          {:else if rows.length}
            <!-- 没有 5 小时限额的号（部分 Ultra）：照官方位置摆一行「无限制」，免得以为数据丢了 -->
            {#if lim.noFiveHour && !rows.some((r) => r.key === 'five_hour')}
              <div class="qb-row">
                <span class="qb-lbl">{LABELS.five_hour}</span>
                <span class="qb-v"><span class="qb-pct">{t('无限制')}</span></span>
              </div>
            {/if}
            {#each rows as r (r.key)}
              <div class="qb-row">
                <span class="qb-lbl">{label(r)}{#if rowStale(r)}<span class="qb-old"> · {t('更新于 {time}', { time: relTime(rowStale(r)) })}</span>{/if}</span>
                <span class="qb-v"><span class="qb-rs">{r.resetsAt ? fmtResetAt(r.resetsAt) : ''}</span><span class="qb-pct">{typeof r.pctPrecise === 'number' ? r.pctPrecise.toFixed(1) : Math.round(r.pct || 0)}%</span></span>
                <span class="qb-bar"><span class="qb-fill {ctxLevel(r.pct || 0)}" style="width:{Math.min(100, r.pct || 0)}%"></span></span>
              </div>
            {/each}
          {:else}
            <div class="qb-note">{lim.side === 'none' ? t('当前无可用账号') : t('暂无额度数据')}</div>
          {/if}
        </div>
      </div>
    {/snippet}
  </PermissionModePicker>
</div>

<style>
  /* 档位色板（弹层里各档图标也用，变量顺着 DOM 传给 PermissionModePicker） */
  .qr-wrap { position: relative; display: flex;
    --pm-default: var(--muted); --pm-acceptEdits: #a78bfa; --pm-plan: #4fb3a5; --pm-auto: #e8923a; --pm-bypassPermissions: #e5484d; }
  :global(html[data-theme="light"]) .qr-wrap { --pm-acceptEdits: #7c5ce0; --pm-plan: #0f8a7e; --pm-auto: #d9781f; --pm-bypassPermissions: #d93a3f; }
  .qr-btn { width: 38px; height: 38px; border-radius: 10px; display: flex; align-items: center; justify-content: center; }
  .qr-btn:active { background: var(--hover); }
  @media (hover: hover) { .qr-btn:hover { background: var(--hover); } }
  .qr { width: 16px; height: 16px; transform: rotate(-90deg); }
  .qr { --ring: var(--pm-default); }
  .qr.m-acceptEdits { --ring: var(--pm-acceptEdits); }
  .qr.m-plan { --ring: var(--pm-plan); }
  .qr.m-auto { --ring: var(--pm-auto); }
  .qr.m-bypassPermissions { --ring: var(--pm-bypassPermissions); }
  .qr .track { fill: none; stroke: color-mix(in srgb, var(--ring) 38%, transparent); stroke-width: 2; transition: stroke .2s ease; }
  .qr .arc { fill: none; stroke: var(--ring); stroke-width: 2; stroke-linecap: round; transition: stroke-dashoffset .3s ease, stroke .2s ease; }
  .qr.pend .track { stroke: color-mix(in srgb, var(--pm-bypassPermissions) 50%, transparent); }
  .qr .core { fill: var(--ring); }
  .qr .core-o { fill: none; stroke: var(--ring); stroke-width: 1.2; }
  /* 缓存冷了的小点：前景色（暗色主题是亮色、亮色主题是暗色），外圈一道底色把它从环上「抠」出来；出现时轻轻弹一下 */
  .qr-btn { position: relative; }
  .qr-cold { position: absolute; top: 8.5px; right: 9.5px; width: 6px; height: 6px; border-radius: 50%; background: var(--text);
    box-shadow: 0 0 0 1.5px var(--bg); pointer-events: none; animation: qr-cold-in var(--mo-quick, .2s) var(--ea-decel, ease-out) both; }
  @keyframes qr-cold-in { from { transform: scale(.2); opacity: 0; } }
  @media (prefers-reduced-motion: reduce) { .qr-cold { animation: none; } }

  /* 弹层外壳（定位 / 宽 360 / 圆角 / 遮罩）在 PermissionModePicker 的 .menu */
  .qb-sec { display: flex; flex-direction: column; }
  /* 官方行：px-lg(16) py-xs(4) min-h 20，footnote 12px */
  .qb-h { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 20px; padding: 4px 16px; text-align: left; border-radius: 6px; }
  .qb-h:disabled { cursor: default; }
  .qb-h.static { cursor: default; }
  .qb-k { font-size: 12px; color: var(--muted); }
  /* 额度小节标题：号名长了在末尾省略，别把右边的「x 分钟前」挤下去 */
  .qb-k.plan { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .qb-v { margin-left: auto; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .qb-car { flex: none; width: 10px; height: 10px; display: flex; align-items: center; justify-content: center; color: var(--muted); }
  .qb-car svg { width: 10px; height: 10px; transition: transform var(--mo-micro, .12s) var(--ea-std, ease); }
  .qb-car.on svg { transform: rotate(90deg); }
  .qb-body { padding: 4px 16px 4px; }
  .qb-body.plan { display: flex; flex-direction: column; gap: 8px; }
  /* 自动压缩点滑块：手柄 4×14 竖条压在 4px 计量条上（卡片色描边与色段分开），命中区是透明 range 18px 高 */
  .qb-body.tune { padding-top: 8px; padding-bottom: 6px; }
  .qb-meter { position: relative; }
  .qb-range { position: absolute; right: -7px; top: 2px; height: 18px; margin: 0; padding: 0; transform: translateY(-50%); z-index: 1; background: none; -webkit-appearance: none; appearance: none; cursor: ew-resize; -webkit-tap-highlight-color: transparent; }
  .qb-range:focus { outline: none; }
  .qb-range::-webkit-slider-runnable-track { height: 18px; background: transparent; border: 0; }
  .qb-range::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; width: 14px; height: 18px; background: transparent; border: 0; }
  .qb-range::-moz-range-track { height: 18px; background: transparent; border: 0; }
  .qb-range::-moz-range-thumb { width: 14px; height: 18px; background: transparent; border: 0; }
  .qb-knob { position: absolute; top: 2px; width: 4px; height: 12px; border-radius: 2px; transform: translate(-50%, -50%); pointer-events: none; background: var(--muted); box-shadow: 0 0 0 2px var(--q-card); transition: height var(--mo-micro, .12s) ease-out, background-color var(--mo-micro, .12s) ease-out; }
  .qb-knob.moved { background: var(--text); }
  .qb-knob.drag, .qb-range:focus-visible + .qb-knob { height: 16px; background: var(--text); }
  @media (hover: hover) { .qb-range:hover + .qb-knob { height: 16px; } }
  .qb-note { padding: 2px 16px 4px; font-size: 12px; color: var(--serif); }
  .qb-bar { display: block; height: 4px; border-radius: 999px; background: color-mix(in srgb, var(--muted) 18%, transparent); overflow: hidden; }
  .qb-fill { display: block; height: 100%; background: var(--coral); border-radius: 999px; transition: width .3s ease; }
  .qb-fill.warning { background: var(--warn); } .qb-fill.critical { background: var(--crit); }
  .qb-row { display: grid; grid-template-columns: 1fr auto; align-items: baseline; gap: 4px 8px; }
  .qb-row .qb-bar { grid-column: 1 / -1; }
  .qb-lbl { font-size: 12px; color: var(--text); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .qb-old { color: var(--muted); font-size: 11px; }
  .qb-rs { color: var(--muted); }
  .qb-pct { color: var(--text); margin-left: 6px; }
  .qb-div { height: 1px; background: var(--divider); margin: 4px 16px; }

  /* 一键压缩行：官方 Me——px-lg py-xs、gap-sm(12)、min-h 20；提示 text-secondary 截断 */
  .qb-compact { display: flex; align-items: center; gap: 12px; min-height: 20px; padding: 4px 16px; font-size: 12px; }
  .qb-chint { flex: 1; min-width: 0; color: var(--serif); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .qb-cwrap { display: inline-flex; flex: none; min-width: 0; border-radius: 6px; }
  /* 官方 Button secondary · size xs（实测桌面包 CSS）：高 24、左右 8、圆角 6、常规字重、正文色；
     底漆是独立一层（按下时整层 scale .975 回弹）。暗色 白10% → 悬停 白14%、无描边；
     亮色 白10%（白卡上近乎透明）+ 1px 内描边 #0b0b0b 10% → 悬停底 #0b0b0b 5%；都带 0 1px 2px 5% 投影。 */
  .qb-cbtn { position: relative; isolation: isolate; display: inline-flex; align-items: center; justify-content: center; min-width: 0; height: 24px; padding: 0 8px; border-radius: 6px; font-size: 12px; font-weight: 400; line-height: 1; color: var(--text); white-space: nowrap; }
  .qb-cpaint { position: absolute; inset: 0; z-index: -1; border-radius: inherit; background: rgb(255 255 255 / .10); box-shadow: 0 1px 2px 0 rgb(0 0 0 / .05); transition: background-color var(--mo-micro, .12s) ease-out, transform .3s cubic-bezier(.3, 1.5, .5, 1); transform-origin: 50% center; }
  :global(html[data-theme="light"]) .qb-cpaint { box-shadow: inset 0 0 0 1px rgb(11 11 11 / .10), 0 1px 2px 0 rgb(0 0 0 / .05); }
  @media (hover: hover) {
    .qb-cbtn:enabled:hover .qb-cpaint { background: rgb(255 255 255 / .14); }
    :global(html[data-theme="light"]) .qb-cbtn:enabled:hover .qb-cpaint { background: rgb(11 11 11 / .05); }
  }
  .qb-cbtn:enabled:active .qb-cpaint { transform: scale(.975); transition-duration: var(--mo-micro, .12s); transition-timing-function: ease-out; }
  .qb-cbtn:disabled { opacity: .4; pointer-events: none; }
  .qb-clbl { overflow: hidden; text-overflow: ellipsis; }
</style>
