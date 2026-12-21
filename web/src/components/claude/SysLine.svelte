<script>
  // 系统提示行：CLI 的 system/informational（终端里那行灰字），notice 及以上才进对话流（服务端 runtime/info-line.mjs 过滤）。
  // 吃 sys 段：{ level: notice | suggestion | warning, tag, text, toolUseId? }。直播 sys_line 事件与历史重建同一形状。
  // 形态与工具行同一套：14/20 次级字色、无描边无底色；只多一枚字形区分级别。多行的（首行是标题、其余是说明）
  // 只露首行，点开看全文——同压缩行的展开手势。warning 的字形用 --crit（同模型切换卡），其余黑白灰。
  import { glyph } from '../../lib/claudeIcons.js';
  import { tr } from '../../lib/i18n.js';
  import { onMdClick } from '../../lib/linkNav.js';
  import { foldable, armToggle } from '../../lib/transitions.js';

  let { seg } = $props();

  // CLI 的原话不在字典里，tr() 原样返回；bridge 自己发的提示行（如中间轮兜底）经它翻译
  const lines = $derived(String(tr(seg.text || '')).split('\n'));
  const head = $derived(lines[0].trim());
  const rest = $derived(lines.slice(1).join('\n').trim());
  const level = $derived(seg.level === 'warning' || seg.level === 'suggestion' ? seg.level : 'notice');

  // 正文里的地址：只把 claude.com / claude.ai / anthropic.com 下的 https 链接做成链接（同 ModelNotice），其余原样
  const URL_RE = /https:\/\/[^\s<>()"']+/g;
  const LINK_OK = /^https:\/\/([a-z0-9-]+\.)*(claude\.com|claude\.ai|anthropic\.com)(\/|$)/i;
  function parts(s) {
    const out = [];
    let last = 0, m;
    URL_RE.lastIndex = 0;
    while ((m = URL_RE.exec(s))) {
      let url = m[0];
      const trail = url.match(/[.,;:!?)]+$/);
      if (trail) url = url.slice(0, -trail[0].length);
      if (!LINK_OK.test(url)) continue;
      if (m.index > last) out.push({ text: s.slice(last, m.index) });
      out.push({ url });
      last = m.index + url.length;
    }
    if (last < s.length) out.push({ text: s.slice(last) });
    return out;
  }

  // 展开态记在段对象上：消息列表按下标复用组件，裸布尔会把上一条的展开带到下一条
  let openFor = $state(null);
  const open = $derived(openFor !== null && openFor === seg);
  let mounted = $state(false);
  function toggle() { if (!rest) return; armToggle(); openFor = open ? null : seg; if (openFor) mounted = true; }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
<div class="sys sel-text {level}" data-tag={seg.tag || undefined} onclick={onMdClick}>
  {#if rest}
    <button type="button" class="row" aria-expanded={open} onclick={toggle}>
      <span class="ic lv" aria-hidden="true">{glyph(level === 'warning' ? 'Warning' : 'Info')}</span>
      <span class="tx">{head}</span>
      <span class="ic caret" class:open aria-hidden="true">{glyph('CaretRight')}</span>
    </button>
    {#if mounted}
      <div class="more" use:foldable={open}>{#each parts(rest) as p, i (i)}{#if p.url}<a href={p.url} target="_blank" rel="noopener noreferrer">{p.url}</a>{:else}{p.text}{/if}{/each}</div>
    {/if}
  {:else}
    <div class="row">
      <span class="ic lv" aria-hidden="true">{glyph(level === 'warning' ? 'Warning' : 'Info')}</span>
      <span class="tx">{#each parts(head) as p, i (i)}{#if p.url}<a href={p.url} target="_blank" rel="noopener noreferrer">{p.url}</a>{:else}{p.text}{/if}{/each}</span>
    </div>
  {/if}
</div>

<style>
  .sys { display: flex; flex-direction: column; width: 100%; min-width: 0; margin: 4px 0; }
  .row {
    display: flex; align-self: flex-start; align-items: flex-start; gap: 6px; max-width: 100%; min-width: 0;
    padding: 0; border: 0; background: none; text-align: left; font: inherit;
    font-size: 13px; line-height: 18px; color: var(--serif); -webkit-tap-highlight-color: transparent;
    transition: color var(--mo-micro, 140ms);
  }
  button.row { cursor: pointer; }
  @media (hover: hover) { button.row:hover { color: var(--text); } }
  .tx { min-width: 0; overflow-wrap: anywhere; }
  .ic {
    flex: none; width: 14px; height: 18px; display: inline-flex; align-items: center; justify-content: center;
    font-family: var(--icons); font-style: normal; font-feature-settings: "liga" 0; font-variation-settings: "opsz" 16, "wght" 533;
    font-size: 13px; line-height: 1;
  }
  .lv { opacity: .8; }
  .warning .lv { color: var(--crit); opacity: 1; }
  /* suggestion / warning 比 notice 醒目一档：字色提到正文色 */
  .suggestion .row, .warning .row { color: var(--text); }
  .caret { transition: transform 200ms cubic-bezier(.165, .84, .44, 1); }
  .caret.open { transform: rotate(90deg); }
  .more {
    padding: 4px 0 2px 20px; font-size: 13px; line-height: 19px; color: var(--serif);
    white-space: pre-line; overflow-wrap: anywhere;
  }
  .more:global([hidden]) { display: none; }
  a { color: inherit; text-decoration: underline; text-underline-offset: 3px; word-break: break-all; }
</style>
