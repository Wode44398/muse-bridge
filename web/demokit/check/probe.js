// 检测时注入页面的探针：逐帧记元素位置（查来回跳、跳了又回），记脚本写了哪些内联样式（查和 CSS 过渡抢同一个属性），记画布改尺寸。
// 经典脚本、零依赖：CDP 在文档创建时注入。
(function () {
  if (window.__kitProbe) return;
  const ids = new WeakMap();
  const refs = new Map();               // id → WeakRef(el)
  let seq = 0, frame = 0, mo = null;
  let writes = new Map(), resizes = new Map(), prevStyle = new WeakMap();   // resizes：画布 id → { frames, el }
  const idOf = (el) => {
    let i = ids.get(el);
    if (!i) { i = ++seq; ids.set(el, i); refs.set(i, new WeakRef(el)); }
    return i;
  };
  const styleMap = (el) => { const m = {}, s = el.style; for (let i = 0; i < s.length; i++) m[s[i]] = s.getPropertyValue(s[i]); return m; };
  function onRecords(recs) {
    for (const r of recs) {
      const el = r.target;
      if (r.attributeName === 'style') {
        const now = styleMap(el), before = prevStyle.get(el) || {};
        for (const p of new Set([...Object.keys(now), ...Object.keys(before)])) {
          if (now[p] === before[p]) continue;
          const k = idOf(el) + '|' + p;
          let w = writes.get(k);
          if (!w) writes.set(k, (w = { id: idOf(el), prop: p, frames: new Set() }));
          w.frames.add(frame);
        }
        prevStyle.set(el, now);
      } else if (el.tagName === 'CANVAS' && (r.attributeName === 'width' || r.attributeName === 'height')) {
        // 按帧记（同一帧里宽高各改一次算一次）；描述当场记下，画布之后被卸掉也知道是哪块
        const id = idOf(el);
        let rec = resizes.get(id);
        if (!rec) resizes.set(id, (rec = { frames: new Set(), el: describe(el) }));
        rec.frames.add(frame);
      }
    }
  }
  function describe(el) {
    const parts = [];
    for (let e = el, d = 0; e && e.nodeType === 1 && d < 4; d++, e = e.parentElement) {
      let s = e.tagName.toLowerCase();
      if (e.id) s += '#' + e.id;
      const cls = [...e.classList].filter((c) => !/^svelte-/.test(c)).slice(0, 2);
      if (cls.length) s += '.' + cls.join('.');
      parts.unshift(s);
      if (e.id) break;
    }
    return parts.join(' > ');
  }
  const camel = (p) => p.replace(/-([a-z])/g, (m, c) => c.toUpperCase());
  function transitionOn(el, prop) {
    const cs = getComputedStyle(el);
    const props = cs.transitionProperty.split(',').map((s) => s.trim());
    const durs = cs.transitionDuration.split(',').map((s) => parseFloat(s) * (s.includes('ms') ? 1 : 1000));
    for (let i = 0; i < props.length; i++) {
      const d = durs[i % durs.length] || 0;
      if (d > 0 && (props[i] === 'all' || props[i] === prop)) return d;
    }
    return 0;
  }
  function animatedBy(el, prop) {
    const out = [];
    for (const a of el.getAnimations ? el.getAnimations() : []) {
      try {
        if (typeof CSSTransition !== 'undefined' && a instanceof CSSTransition) { if (a.transitionProperty === prop) out.push('CSS 过渡'); continue; }
        const kf = a.effect.getKeyframes();
        if (kf.some((k) => camel(prop) in k)) out.push(typeof CSSAnimation !== 'undefined' && a instanceof CSSAnimation ? 'CSS 动画' : 'WAAPI 动画');
      } catch {}
    }
    return out;
  }

  window.__kitProbe = {
    start() {
      frame = 0; writes = new Map(); resizes = new Map(); prevStyle = new WeakMap();
      for (const el of document.querySelectorAll('[style]')) prevStyle.set(el, styleMap(el));
      if (mo) mo.disconnect();
      mo = new MutationObserver(onRecords);
      mo.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['style', 'width', 'height'] });
    },
    // 这一帧所有看得见、不算太小的元素的位置（CSS 像素），然后帧号 +1：之后发生的样式写入算下一帧的
    sample() {
      if (mo) onRecords(mo.takeRecords());
      const out = [], vw = innerWidth, vh = innerHeight;
      const all = document.body ? document.body.getElementsByTagName('*') : [];
      for (let i = 0; i < all.length && out.length < 1500; i++) {
        const el = all[i];
        if (el.closest('[data-kit-live]')) continue;
        const r = el.getBoundingClientRect();
        if (r.width * r.height < 64 || r.bottom <= 0 || r.right <= 0 || r.top >= vh || r.left >= vw) continue;
        if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        out.push([idOf(el), Math.round(r.x * 10) / 10, Math.round(r.y * 10) / 10, Math.round(r.width * 10) / 10, Math.round(r.height * 10) / 10]);
      }
      frame++;
      return out;
    },
    // 标了 data-kit-live 的区域（壁纸、转圈这类本来就一直在动的），静止检查时不算
    liveRects() {
      return [...document.querySelectorAll('[data-kit-live]')].map((el) => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; });
    },
    stop() {
      if (mo) { onRecords(mo.takeRecords()); mo.disconnect(); mo = null; }
      const conflicts = [];
      for (const w of writes.values()) {
        if (w.frames.size < 3 || w.prop.startsWith('--')) continue;   // 逐帧写的才算「在驱动」；自定义属性不参与过渡判断
        const el = refs.get(w.id)?.deref();
        if (!el || !el.isConnected) continue;
        const tr = transitionOn(el, w.prop);
        const anims = animatedBy(el, w.prop);
        if (tr > 0 || anims.length) conflicts.push({ id: w.id, prop: w.prop, frames: w.frames.size, transitionMs: tr, anims: [...new Set(anims)], el: describe(el) });
      }
      // 第一次定尺寸（新建的画布从 300×150 撑到实际大小）只占一帧，不算；两帧以上都在改才报
      const canvas = [...resizes].filter(([, r]) => r.frames.size >= 2).map(([id, r]) => ({ id, times: r.frames.size, el: r.el }));
      return { conflicts, canvas };
    },
    describe(list) {
      const out = {};
      for (const id of list) { const el = refs.get(id)?.deref(); out[id] = el ? describe(el) : '（已移除的元素）'; }
      return out;
    },
  };
})();
