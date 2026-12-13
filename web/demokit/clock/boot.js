// 舞台页最先跑的一小段：不透明源（bridge 的 HTML 预览是不带 allow-same-origin 的沙箱，嵌在里面的舞台 iframe 也一样）里
// localStorage / sessionStorage 一碰就抛错，正式版组件读写设置时会整个挂掉。换成内存版，行为照旧、只是不落盘。
(function () {
  function mem() {
    const d = Object.create(null);
    return {
      getItem: (k) => (String(k) in d ? d[String(k)] : null),
      setItem: (k, v) => { d[String(k)] = String(v); },
      removeItem: (k) => { delete d[String(k)]; },
      clear: () => { for (const k in d) delete d[k]; },
      key: (i) => Object.keys(d)[i] ?? null,
      get length() { return Object.keys(d).length; },
    };
  }
  for (const n of ['localStorage', 'sessionStorage']) {
    try { void window[n].length; } catch { try { Object.defineProperty(window, n, { value: mem(), configurable: true }); } catch {} }
  }
})();
