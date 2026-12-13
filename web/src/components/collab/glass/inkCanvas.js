// 详情卡的墨层（盖在玻璃上面的那张竖向黑色渐变，材质见 materials.js 的 inkTop / inkKneeL / inkKneeAL / inkBot）：
// 玻璃画上之后由这张画布画，DOM 里的 .ink 只给玻璃画不出来时用。
// 为什么是画布：DOM 的 .ink 铺满外壳，尺寸每帧在变，手机上每帧整块重新光栅化、新建一批瓦片（12-11 Z Fold 实测，
// 和正文、投影几层加起来让展开只剩二三十帧）。画布尺寸一次定好（按卡最大会长到多大，只长不缩），每帧只按此刻的高度重填一次渐变。
// 形状不在这里画、画布自己也不裁：外壳那一层平滑圆角把玻璃和墨一起裁一次。墨层与玻璃若各裁各的，圆角上半覆盖的那圈像素里
// 墨盖不满，玻璃的高光环一点亮一点暗地漏出来，看着像一圈锯齿虚线（维护者 12-11：「白色细弧锯齿感很严重，原来就有」）。

/** canvas：墨层画布（绝对定位在外壳左上角）。返回 { draw(geo) } */
export function inkCanvas(canvas) {
  let vars = null, g = null, key = '', dpr = 1, tag0;
  const read = () => {
    const cs = getComputedStyle(canvas);
    const num = (k, d) => { const v = parseFloat(cs.getPropertyValue(k)); return Number.isFinite(v) ? v : d; };
    // 同 .ink 的 CSS：顶 --ink-top、拐点 --ink-knee-l 处 --ink-knee-al、底 --ink-bot（拐点位置是百分数）
    return { top: num('--ink-top', 0), knee: num('--ink-knee-l', 85) / 100, kneeA: num('--ink-knee-al', 0), bot: num('--ink-bot', 0) };
  };
  return {
    /** w, h：卡此刻的尺寸（CSS 像素）；cap：{ w, h } 卡最大会长到多大（画布按它定尺寸）；tag：明暗（变了就重读材质的数） */
    draw({ w, h, cap = null, tag }) {
      if (!(w > 0 && h > 0)) return;
      if (tag !== tag0) { tag0 = tag; vars = null; }
      vars ||= read();
      const d = Math.min(4, window.devicePixelRatio || 1);
      const PW = Math.ceil(Math.max(cap?.w || 0, w) * d), PH = Math.ceil(Math.max(cap?.h || 0, h) * d);
      if (d !== dpr || PW > canvas.width || PH > canvas.height) {
        if (d !== dpr) { canvas.width = 0; canvas.height = 0; dpr = d; }
        canvas.width = Math.max(canvas.width, PW);
        canvas.height = Math.max(canvas.height, PH);
        canvas.style.width = canvas.width / d + 'px';
        canvas.style.height = canvas.height / d + 'px';
        g = null; key = '';
      }
      g ||= canvas.getContext('2d');
      const kk = `${w}|${h}|${vars.top}|${vars.knee}|${vars.kneeA}|${vars.bot}`;
      if (kk === key) return;
      key = kk;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, canvas.width, canvas.height);
      g.setTransform(d, 0, 0, d, 0, 0);
      const gr = g.createLinearGradient(0, 0, 0, h);
      gr.addColorStop(0, `rgba(0,0,0,${vars.top})`);
      gr.addColorStop(Math.min(1, Math.max(0, vars.knee)), `rgba(0,0,0,${vars.kneeA})`);
      gr.addColorStop(1, `rgba(0,0,0,${vars.bot})`);
      g.fillStyle = gr;
      g.fillRect(0, 0, w, h);
    },
  };
}
