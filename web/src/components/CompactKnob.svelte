<script>
  // 自动压缩点滑块：压在上下文占用条上的一颗竖条手柄，三家分页共用。放进占用条外面那层（position:relative、上沿对齐占用条）。
  // 原生 range 管拖动 / 键盘 / 读屏，全透明，看得见的手柄是下面那根竖条。range 只铺在 [最小值, 100%] 那段上，
  // 左右各外扩半个滑块宽（7px），滑块中心才与占用条上的百分比位置对齐。
  // 颜色与条高由所在分页给：--ck-bar 条高、--ck-card 卡片底色、--ck-dim 默认时、--ck-on 调过后。
  import { t } from '../lib/i18n.js';
  import { fmtCompact } from '../lib/ctxUsage.js';

  /** view = lib/compactPoint.js knobView 的返回；ondrag(比例)；oncommit(比例 | null)，null = 回到默认 */
  let { view, dragging = false, ondrag, oncommit } = $props();

  function commit(e) {
    const v = Number(e.currentTarget.value);
    oncommit(v >= view.def - 0.005 ? null : Math.min(1, Math.max(0.01, v)));
  }
</script>

<input class="ck-range" type="range" style="left:calc({view.min * 100}% - 7px)" min={view.min} max="1" step="0.01" value={view.cur}
  aria-label={t('自动压缩点')} aria-valuetext={fmtCompact(view.at)} oninput={(e) => ondrag(Number(e.currentTarget.value))} onchange={commit} />
<span class="ck-knob" class:moved={!view.isDefault} class:drag={dragging} style="left:{view.cur * 100}%" aria-hidden="true"></span>

<style>
  .ck-range { position: absolute; right: -7px; top: calc(var(--ck-bar, 4px) / 2); height: 18px; margin: 0; padding: 0; transform: translateY(-50%); z-index: 1; background: none; -webkit-appearance: none; appearance: none; cursor: ew-resize; touch-action: pan-y; -webkit-tap-highlight-color: transparent; }
  .ck-range:focus { outline: none; }
  .ck-range::-webkit-slider-runnable-track { height: 18px; background: transparent; border: 0; }
  .ck-range::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; width: 14px; height: 18px; background: transparent; border: 0; }
  .ck-range::-moz-range-track { height: 18px; background: transparent; border: 0; }
  .ck-range::-moz-range-thumb { width: 14px; height: 18px; background: transparent; border: 0; }
  .ck-knob { position: absolute; top: calc(var(--ck-bar, 4px) / 2); width: 4px; height: calc(var(--ck-bar, 4px) + 8px); border-radius: 2px; transform: translate(-50%, -50%); pointer-events: none; background: var(--ck-dim); box-shadow: 0 0 0 2px var(--ck-card); transition: height .12s ease-out, background-color .12s ease-out; }
  .ck-knob.moved { background: var(--ck-on); }
  .ck-knob.drag, .ck-range:focus-visible + .ck-knob { height: calc(var(--ck-bar, 4px) + 12px); background: var(--ck-on); }
  @media (hover: hover) { .ck-range:hover + .ck-knob { height: calc(var(--ck-bar, 4px) + 12px); } }
  @media (pointer: coarse) { .ck-range { height: 32px; } .ck-range::-webkit-slider-runnable-track, .ck-range::-webkit-slider-thumb { height: 32px; } }
</style>
