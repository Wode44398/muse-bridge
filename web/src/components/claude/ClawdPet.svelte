<!-- Claude 分页的桌宠 Clawd：站在输入框（或者用量卡、芯片行）上的一只像素小螃蟹。Claude 在想、在读、在跑命令、在等你批准，
     他跟着演相应的动作；没事时自己找节目；能点、能摸、能拎起来换地方，长按或右键出节目单。
     放在舞台（.stage）里任何位置都行。引擎在 lib/clawdPet/（不依赖 Svelte），这里只管把页面上发生的事告诉他。 -->
<script>
  import { onMount, untrack } from 'svelte';
  import { chat } from '../../lib/chat/store.svelte.js';
  import { session, settings, ui, status, prefs, savePrefs, compose } from '../../lib/state.svelte.js';
  import { pendingCards } from '../../lib/permissions.svelte.js';
  import { sceneOf, toolErrors, endReaction } from '../../lib/clawdPet/detect.js';
  import { t } from '../../lib/i18n.js';
  import ClawdMenu from './ClawdMenu.svelte';

  // atBottom：对话是不是滚在最底下（等着你的那张卡在最后，滚在底下就是已经在眼前）
  // onReveal：他头顶「等你回答」那句话被点了——把那张卡带到眼前
  let { atBottom = true, onReveal } = $props();

  let anchorEl = $state();           // 只用来认出自己挂在哪个舞台里
  let pet = $state.raw(null);        // 引擎和素材是懒加载的，到了才有
  let menuAt = $state.raw(null);     // 节目单开着时 = 他的身子在视口里的矩形

  onMount(() => {
    const scope = anchorEl.parentElement, layer = document.createElement('div');
    layer.className = 'cp-layer';
    let dead = false, p = null, typingT = 0;

    // 他那一层挂进当前的输入区容器（带 data-pet-host）里、排在最后：输入框自己的弹层（模型、加号、斜杠菜单、权限……）
    // 都困在这个容器的层叠上下文里，他待在同一个上下文的低处，弹层自然盖过他——放到舞台上反而会压住它们。
    // 大小仍然铺满整个舞台，拎着他哪儿都能去。落地页和对话页各有一个容器，换页那一下新旧两块同时在，新的排在后面。
    const fit = () => {
      const host = layer.parentElement; if (!host) return;
      const s = scope.getBoundingClientRect(), h = host.getBoundingClientRect();
      Object.assign(layer.style, { left: s.left - h.left + 'px', bottom: h.bottom - s.bottom + 'px', width: s.width + 'px', height: s.height + 'px' });
    };
    const rehost = () => {
      const hosts = scope.querySelectorAll('[data-pet-host]'), host = hosts[hosts.length - 1];
      if (!host) return;
      if (layer.parentElement !== host) host.appendChild(layer);
      fit();
    };
    const ro = new ResizeObserver(fit); ro.observe(scope);
    const mo = new MutationObserver(() => { rehost(); if (p) { p.layoutChanged(); p.track(700); } });
    mo.observe(scope, { childList: true });
    rehost();

    // 你在输入框里打字：他不乱动，眼睛跟着光标走
    const caret = (field) => {
      const L = layer.getBoundingClientRect(); let r = null;
      try { const sel = getSelection(); if (sel && sel.rangeCount && field.contains(sel.anchorNode)) { const rs = sel.getRangeAt(0).getClientRects(); r = rs[rs.length - 1] || null; } } catch {}
      if (!r) r = field.getBoundingClientRect();                       // 空行上拿不到光标的矩形：看输入框开头
      return { x: r.left - L.left, y: r.top - L.top + 8 };
    };
    const onInput = (e) => {
      const f = p && e.target && e.target.closest && e.target.closest('[data-sel-composer]');
      if (!f) return;
      p.typing(true, caret(f));
      clearTimeout(typingT); typingT = setTimeout(() => p.typing(false), 2600);
    };
    scope.addEventListener('input', onInput);

    const mq = matchMedia('(prefers-reduced-motion: reduce)'), onMq = () => { if (p) p.setReduced(mq.matches); };
    mq.addEventListener('change', onMq);

    Promise.all([import('../../lib/clawdPet/engine.js'), import('../../visuals/modules/clawd-sprites.js')]).then(([E, S]) => {
      if (dead) return;
      p = new E.ClawdPet({
        layer, scope, sprites: S.CLAWD_SPRITES, label: t('Clawd。点一下打招呼，长按或右键打开节目单，也可以把他拎走'),
        quiet: prefs.clawd.quiet, home: prefs.clawd.home, reduced: mq.matches,
        onMenu: () => { menuAt = p.bodyRect(); p.setMenuOpen(true); },
        onHome: (id) => { prefs.clawd.home = id; savePrefs(); },
        onAway: (v) => { if (prefs.clawd.away !== v) { prefs.clawd.away = v; savePrefs(); } },
      });
      p.pause(ui.screen !== 'claude');
      p.mount({ away: prefs.clawd.away });
      p.track(900);                       // 页面刚摆上来，问候和输入框还在飞进来：这一会儿每一帧都跟着台面走
      pet = p;
    }).catch(() => {});

    return () => {
      dead = true; clearTimeout(typingT);
      ro.disconnect(); mo.disconnect(); scope.removeEventListener('input', onInput); mq.removeEventListener('change', onMq);
      if (p) p.destroy();
      layer.remove();
    };
  });

  // 离开 Claude 分页（页面保活、只是休眠）：整个停住，回来接着演
  $effect(() => { if (pet) pet.pause(ui.screen !== 'claude'); });

  /* ---------- Claude 在做什么 → 他演什么 ---------- */
  const last = $derived(chat.messages.length ? chat.messages[chat.messages.length - 1] : null);
  let limitOver = $state(0);         // 额度恢复的时刻到了：只为了让下面这条重新判一次
  const sc = $derived.by(() => { limitOver; return sceneOf(last, { approvals: pendingCards(session.id).length, uploading: compose.attachments.some((a) => a.pending) }); });
  $effect(() => {
    if (sc.scene !== 'limit') return;
    const id = setTimeout(() => limitOver++, Math.min(2 ** 31 - 1, Math.max(1000, sc.until - Date.now() + 500)));
    return () => clearTimeout(id);
  });
  const pad = (n) => String(n).padStart(2, '0');
  function when(ms) {
    const d = new Date(ms), hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
    return d.toDateString() === new Date().toDateString() ? hm : d.getMonth() + 1 + '/' + d.getDate() + ' ' + hm;
  }
  let shown = '';
  $effect(() => {
    const p = pet, { scene, why, until } = sc, inView = atBottom;
    if (!p) return;
    untrack(() => {
      if (scene === 'blocked') {
        // 工具审批卡、安全栅门那张卡就停在他脚下，不用再说一遍；提问和计划的卡在对话里：
        // 你把对话翻上去、看不到它的时候，他头顶挂一句话，点了带回去
        const say = why === 'perm' || why === 'paused' || inView ? '' : why === 'plan' ? t('等你批准') : t('等你回答');
        p.setScene('blocked', say ? { say, go: t('去看看'), onTap: () => onReveal?.() } : null);
      } else {
        p.setScene(scene);
        if (scene === 'limit' && shown !== 'limit') p.say(t('额度用完了，{time} 恢复', { time: when(until) }), { ms: 5000 });
      }
      shown = scene;
    });
  });

  /* ---------- 一轮的开头和结尾、工具出错 ---------- */
  let seen = { m: null, live: false, errs: 0 }, errAt = 0;
  $effect(() => {
    const p = pet, m = last && last.role === 'assistant' ? last : null;
    const live = !!m && m.status === 'streaming', errs = live ? toolErrors(m) : 0;
    const mine = !!m && !!m.__sentHere && m.wait === 'sending', stopped = !!m && !!m.__stopped, unsure = chat.unverified;
    untrack(() => {
      const was = seen; seen = { m, live, errs };
      if (!p) return;
      if (m !== was.m) {
        // 你刚发出去一条：先回应一下（消息里有他听得懂的词就按那个词来）
        if (live && mine) { const u = chat.messages[chat.messages.length - 2]; p.typing(false); p.react((u && u.role === 'user' && p.heard(u.text || '')) || 'sent'); }
      } else if (was.live && !live) {
        // 切去别的会话时这条也会被本地收成「完成」，那不算答完（内核此时标着「未确认」）
        const r = unsure ? '' : endReaction(m, stopped);
        if (r) p.react(r);
      } else if (live && errs > was.errs && Date.now() - errAt > 90000) { errAt = Date.now(); p.react('toolError'); }   // 扶额要放下手上的东西：快手活里命令失败是常事，一分半最多一回
    });
  });

  /* ---------- 别的小事 ---------- */
  // 上下文快满了（同一个会话里从没满涨到八成五以上的那一下）
  let ctxSeen = { sid: null, high: false };
  $effect(() => {
    const p = pet, sid = session.id;
    const c = sid ? status.contexts[sid] || (status.context && status.context.sessionId === sid ? status.context : null) : null;
    const high = !!c && c.total > 0 && c.used / c.total >= 0.85;
    untrack(() => { if (p && high && !ctxSeen.high && ctxSeen.sid === sid) p.react('contextHigh'); ctxSeen = { sid, high }; });
  });
  // 切到浅色：戴上墨镜。强度拉到 Max、勾上 Ultracode：活动活动筋骨。这两样都是闲着才演
  let themeSeen = ui.theme;
  $effect(() => { const p = pet, th = ui.theme; untrack(() => { if (p && th !== themeSeen && th === 'light') p.react('sunglasses'); themeSeen = th; }); });
  let gearSeen = { sid: session.id, effort: settings.effort, ultra: !!settings.ultracode };
  $effect(() => {
    const p = pet, now = { sid: session.id, effort: settings.effort, ultra: !!settings.ultracode };
    untrack(() => {
      if (p && now.sid === gearSeen.sid && ((now.effort === 'max' && gearSeen.effort !== 'max') || (now.ultra && !gearSeen.ultra))) p.react('warmup');
      gearSeen = now;
    });
  });

  /* ---------- 这台设备上的偏好 ---------- */
  $effect(() => { if (pet) pet.setQuiet(prefs.clawd.quiet); });
  $effect(() => {
    const p = pet, on = prefs.clawd.sound;
    if (!p) return;
    if (!on) { p.setSound(false); return; }
    let gone = false;
    import('../../visuals/modules/clawd-sfx.js').then((m) => { if (!gone) p.setSound(true, m.CLAWD_SFX); }).catch(() => {});
    return () => { gone = true; };
  });
  // 回屋 / 出来在别的窗口里改了：这边跟上
  $effect(() => {
    const p = pet, away = prefs.clawd.away;
    if (!p) return;
    untrack(() => { if (away && p.mode === 'live') p.hide(); else if (!away && p.mode === 'hidden') p.show(); });
  });

  /* ---------- 节目单 ---------- */
  function closeMenu() { menuAt = null; if (pet) pet.setMenuOpen(false); }
  function pick(id) { closeMenu(); pet.perform(id); }
  function setQuiet(v) { prefs.clawd.quiet = v; savePrefs(); }
  function setSound(v) { prefs.clawd.sound = v; savePrefs(); }
  function goAway() { closeMenu(); pet.hide(); }
</script>

<span bind:this={anchorEl} hidden></span>
{#if menuAt && pet}
  <ClawdMenu anchor={menuAt} sprites={pet.S} dpr={pet.dpr} scene={sc.scene} quiet={prefs.clawd.quiet} sound={prefs.clawd.sound}
    onPick={pick} onQuiet={setQuiet} onSound={setSound} onAway={goAway} onClose={closeMenu} />
{/if}

<style>
  /* 引擎自己建的节点（不经 Svelte），所以都是 :global。位置和大小由上面的 fit() 写。 */
  :global(.cp-layer) { position: absolute; z-index: 1; overflow: hidden; pointer-events: none; contain: layout style; }
  :global(.cp-pet) { position: absolute; left: 0; top: 0; will-change: transform; pointer-events: none; }
  :global(.cp-cv) { display: block; image-rendering: pixelated; }
  /* 他驾的云：单独一块画布，叠在他前面（云顶的绒毛盖住一截腿），位置和淡出由引擎写 */
  :global(.cp-cloud) { position: absolute; left: 0; top: 0; display: block; image-rendering: pixelated; pointer-events: none; will-change: transform, opacity; }
  :global(.cp-hit) { position: absolute; border: 0; padding: 0; margin: 0; background: none; border-radius: 8px; pointer-events: auto; cursor: grab; touch-action: none;
    -webkit-tap-highlight-color: transparent; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
  :global(.cp-hit:focus-visible) { outline: 2px solid var(--coral); outline-offset: 1px; }
  :global(.cp-held .cp-hit) { cursor: grabbing; }
  /* 气泡：只在需要你的时候出现。从他头顶长出来，走得比来得快（与全站菜单同一组曲线） */
  :global(.cp-bubble) { position: absolute; left: 0; top: 0; max-width: 220px; padding: 6px 10px; border: 0; border-radius: 10px; background: var(--q-card); color: var(--text);
    font: 13px/18px var(--sans); box-shadow: var(--q-shadow); pointer-events: auto; white-space: nowrap; text-align: left;
    opacity: 0; transform: translateY(4px) scale(.94); transform-origin: var(--cp-ox, 50%) 100%;
    transition: opacity 80ms var(--ea-mm-in), transform 80ms var(--ea-mm-in); }
  :global(.cp-bubble.on) { opacity: 1; transform: none; transition: opacity 100ms linear, transform 180ms var(--ea-mm-out); }
  :global(.cp-bubble::after) { content: ''; position: absolute; left: var(--cp-ox, 50%); bottom: -4px; width: 9px; height: 9px; margin-left: -4.5px; background: inherit; transform: rotate(45deg); border-radius: 0 0 2px 0; }
  :global(.cp-bubble.below) { transform-origin: var(--cp-ox, 50%) 0; }
  :global(.cp-bubble.below::after) { bottom: auto; top: -4px; border-radius: 2px 0 0 0; }
  :global(button.cp-bubble) { cursor: pointer; }
  :global(.cp-bubble .cp-go) { margin-left: 6px; color: var(--muted); }
  @media (prefers-reduced-motion: reduce) { :global(.cp-bubble) { transition: none; } }
</style>
