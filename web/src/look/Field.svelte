<script>
  // 弹层里的一格输入：标签在左，字在右，只有一道线。不合格时这一格的下线转红，原因由 Foot 写在按钮那一行
  let { label = '', value = $bindable(''), bad = '', type = 'text', placeholder = '', mode = undefined, auto = 'off', focus = false, disabled = false, oninput = undefined, trail = null } = $props();
  // 自己点开的才把光标放进第一格：由调用方决定给不给 focus，不用浏览器的 autofocus（弹层还没到位就会滚动页面）
  const first = (node) => { if (focus) requestAnimationFrame(() => node.focus({ preventScroll: true })); };
</script>
<label class="lk-fld" class:bad><span>{label}</span><input use:first {type} bind:value {placeholder} {disabled} inputmode={mode} autocomplete={auto} autocapitalize="none" spellcheck="false" aria-invalid={!!bad} {oninput} />{@render trail?.()}</label>
