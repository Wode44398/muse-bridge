<script>
  // 拨进 Ultra 的那一下：16 粒紫点从滑块中心先鼓一下再四散（0.62 秒）。落点与错开照官方。
</script>

<span class="burst" aria-hidden="true">
  {#each { length: 16 } as _, i (i)}<span></span>{/each}
</span>

<style>
  .burst { position: absolute; z-index: 2; left: 50%; top: 50%; width: 76px; height: 76px; transform: translate(-50%, -50%); pointer-events: none; }
  .burst > span {
    --c: var(--cxs-purple);
    --end: -50%, calc(-50% - 36px);
    position: absolute; left: 50%; top: 50%; width: 5px; height: 5px; border-radius: 999px; background: var(--c);
    transform: translate(-50%, -50%) scale(.2);
    animation: cx-burst calc(var(--k, 1) * .62s) cubic-bezier(.25, 1, .5, 1) both;
  }
  .burst > span:nth-child(4n + 3) { --c: color-mix(in srgb, var(--cxs-purple) 82%, var(--cxs-blue)); }
  .burst > span:nth-child(4n + 1):not(:first-child) { --c: color-mix(in srgb, var(--cxs-purple) 68%, var(--cxs-blue)); }
  .burst > span:nth-child(1) { --end: calc(-50% - 3px), calc(-50% - 34px); }
  .burst > span:nth-child(2) { --end: calc(-50% + 15px), calc(-50% - 29px); animation-delay: 8ms; }
  .burst > span:nth-child(3) { --end: calc(-50% + 30px), calc(-50% - 19px); }
  .burst > span:nth-child(4) { --end: calc(-50% + 34px), calc(-50% - 2px); animation-delay: 12ms; }
  .burst > span:nth-child(5) { --end: calc(-50% + 26px), calc(-50% + 20px); }
  .burst > span:nth-child(6) { --end: calc(-50% + 12px), calc(-50% + 31px); animation-delay: 10ms; }
  .burst > span:nth-child(7) { --end: calc(-50% - 6px), calc(-50% + 34px); }
  .burst > span:nth-child(8) { --end: calc(-50% - 22px), calc(-50% + 26px); animation-delay: 14ms; }
  .burst > span:nth-child(9) { --end: calc(-50% - 32px), calc(-50% + 9px); }
  .burst > span:nth-child(10) { --end: calc(-50% - 32px), calc(-50% - 10px); animation-delay: 8ms; }
  .burst > span:nth-child(11) { --end: calc(-50% - 21px), calc(-50% - 26px); }
  .burst > span:nth-child(12) { --end: calc(-50% + 7px), calc(-50% - 24px); animation-delay: 6ms; }
  .burst > span:nth-child(13) { --end: calc(-50% + 24px), calc(-50% - 9px); }
  .burst > span:nth-child(14) { --end: calc(-50% + 20px), calc(-50% + 10px); animation-delay: 10ms; }
  .burst > span:nth-child(15) { --end: calc(-50% - 9px), calc(-50% + 21px); }
  .burst > span:nth-child(16) { --end: calc(-50% - 25px), calc(-50% - 5px); animation-delay: 12ms; }
  @keyframes cx-burst {
    0% { opacity: 0; transform: translate(-50%, -50%) scale(.25); }
    22% { opacity: 1; transform: translate(-50%, -50%) scale(1.28); }
    100% { opacity: 0; transform: translate(var(--end)) scale(.55); }
  }
</style>
