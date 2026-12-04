<script>
  // 首启 / 登录页的按钮。忙的时候字往下退、原地转圈，成了就地画一个勾；宽度不变（字还在，只是透明），按钮不会跳。
  // kind：pri（墨底）| ghost（无底）| soft（浅底）；size：xl（主操作 54）| lg（44）| sm（30）。
  let { kind = 'pri', size = 'xl', block = false, busy = false, done = false, disabled = false, type = 'button', onclick, label = '', children, ...rest } = $props();
</script>

<button {type} class="ob-btn k-{kind} z-{size}" class:block class:busy={busy || done} class:done aria-busy={busy || undefined}
  disabled={disabled || busy || done} {onclick} {...rest}>
  <span class="lb">{#if children}{@render children()}{:else}{label}{/if}</span>
  <svg class="bz" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="9" r="7" /><path d="M5.2 9.4l2.6 2.6 5-5.4" /></svg>
</button>

<style>
  .ob-btn { position: relative; display: inline-flex; align-items: center; justify-content: center; gap: 7px; height: 38px; padding: 0 18px; border-radius: 999px;
    background: var(--ob-fill); font-size: 14px; font-weight: 550; white-space: nowrap; user-select: none; flex: none; color: var(--ob-tx);
    transition: background-color 140ms var(--ea-std), color 140ms var(--ea-std), transform 460ms var(--ea-settle), opacity 200ms var(--ea-fade); }
  .ob-btn:active:not(:disabled) { transform: scale(.965); transition-duration: 140ms, 140ms, 90ms, 200ms; transition-timing-function: var(--ea-std), var(--ea-std), var(--ea-out), var(--ea-fade); }
  .ob-btn.k-pri { background: var(--ob-accent); color: var(--ob-on-accent); }
  .ob-btn.k-ghost { background: transparent; color: var(--ob-tx2); }
  .ob-btn.k-ghost:active:not(:disabled) { background: var(--ob-fill); color: var(--ob-tx); }
  .ob-btn.z-xl { height: 54px; padding: 0 26px; font-size: 16.5px; font-weight: 600; border-radius: 27px; }
  .ob-btn.z-lg { height: 44px; padding: 0 22px; font-size: 15px; }
  .ob-btn.z-sm { height: 30px; padding: 0 13px; font-size: 13px; }
  .ob-btn.block { display: flex; width: 100%; }
  .ob-btn:disabled:not(.busy) { opacity: .4; cursor: default; }
  .lb { display: inline-flex; align-items: center; gap: 7px; transition: opacity 140ms var(--ea-fade), transform 200ms var(--ea-std); }
  .lb :global(svg) { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
  .bz { position: absolute; left: 50%; top: 50%; width: 18px; height: 18px; margin: -9px 0 0 -9px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; opacity: 0; pointer-events: none; }
  .bz circle { stroke-dasharray: 30 14; transform-origin: 9px 9px; }
  .bz path { stroke-dasharray: 12; stroke-dashoffset: 12; opacity: 0; }
  .busy .lb { opacity: 0; transform: translateY(5px); }
  .busy .bz { opacity: 1; transition: opacity 140ms var(--ea-fade) 90ms; }
  .busy .bz circle { animation: ob-spin .8s linear infinite; }
  .done .bz circle { animation: none; opacity: 0; transition: opacity 200ms var(--ea-fade); }
  .done .bz path { opacity: 1; stroke-dashoffset: 0; transition: stroke-dashoffset 280ms var(--ea-decel) 90ms, opacity 140ms var(--ea-fade); }
  @keyframes ob-spin { to { transform: rotate(360deg); } }
</style>
