<script>
  // 添加一条权限规则。写法不对由 dimensio 报回来（哪一条、错在哪），写的字留着；粘一段多行的，一行算一条
  import { t } from '../../../../lib/i18n.js';
  import { rulesOf } from '../../../../lib/dimensioSettings.svelte.js';
  import { LineForm } from '../../../ui.js';
  import { blocked, viewCell, write } from '../../../write.svelte.js';
  /** kind：allow、ask、deny */
  let { kind } = $props();
  // 服务器只留前 100 条、丢掉长过 200 字的，都不说一声：在这里先拦下
  const MOST = 100, LONG = 200, EXAMPLE = { allow: t('添加规则，例如：Bash(npm test:*)'), ask: t('添加规则，例如：Bash(git push:*)'), deny: t('添加规则，例如：Bash(rm -rf:*)') };
  const ref = $derived(`dimensio.rules.${kind}`), full = $derived(rulesOf(kind).length >= MOST);
  let text = $state(''), why = $state(''), busy = $state(false);
  const withNew = (s) => [...new Set([...rulesOf(kind), ...s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean)])];
  const check = (s) => { const all = withNew(s); return blocked(ref) ? t('当前无法保存，请稍后重试') : all.length > MOST ? t('最多添加 {n} 条规则', { n: MOST }) : all.some((x) => x.length > LONG) ? t('每条规则最多 {n} 个字符', { n: LONG }) : ''; };
  async function add(s) {
    if (busy) return;
    busy = true; why = '';
    const ok = await write(ref, withNew(s));
    busy = false;
    if (ok) { text = ''; return; }
    const c = viewCell(ref);
    why = c?.state === 'unverified' ? t('无法确认更改是否生效，请重新读取后核对') : c?.error || t('保存失败');
  }
</script>

<div class="f" data-row="dimensio.{kind}Add">
  {#if full}<p class="lk-hint">{t('最多添加 {n} 条规则', { n: MOST })}</p>
  {:else}<LineForm bind:value={text} label={t('添加规则')} placeholder={EXAMPLE[kind]} yes={t('添加')} {busy} busyText={t('正在添加…')} {check} onsubmit={add} />{/if}
  {#if why}<p class="lk-hint bad" role="alert">{why}</p>{/if}
</div>

<style>
  .f { border-top: 1px solid var(--lk-line); }
  .bad { color: var(--lk-red); padding: 0 0 10px !important; }
</style>
