<script>
  // 一次线路检查：逐项列出，没查到的写「未检查」；改反向代理就能解决的，附上配置示例。线路页和添加线路共用。
  import { t, tc, tr } from '../../../lib/i18n.js';
  import { copyText } from '../../../lib/clipboard.js';
  import { showToast } from '../../../lib/toast.svelte.js';
  import { checkSteps } from '../../../lib/publicLinesView.js';
  import { Act, Ic, Key, Seg } from '../../ui.js';
  let { check, origin } = $props();
  const steps = $derived(checkSteps(check, origin)), https = $derived(origin.startsWith('https:'));
  const LABEL = $derived({ reach: tc('线路检查', '连接'), secure: https ? t('证书') : t('传输加密'), identity: t('服务器身份'), host: t('Host 请求头'), source: t('访客来源头'), proto: t('协议信息') });
  const WORD = { ok: tc('线路检查', '通过'), warn: t('需注意'), bad: t('未通过'), none: t('未检查') };
  // 浏览器不许 https 页面访问 http 地址，不是线路的问题
  const why = (s) => (s.id === 'reach' && check.blocked === 'mixed' ? t('当前页面使用 https，浏览器禁止访问 http 地址，无法代为检查。请在服务器本机上操作。') : tr(s.text));
  let kind = $state('nginx');
  async function copy() { if (!(await copyText(check.fix[kind]))) showToast(t('复制失败'), 'err'); }
</script>

{#if steps.length}
  <ul>{#each steps as s (s.id)}<li class={s.state}><span class="ic">{#if s.state === 'ok'}<Ic n="check" s={15} w={1.8} />{:else if s.state === 'none'}<Ic n="minus" s={15} />{:else}<Key k={s.state === 'bad' ? 'err' : 'warn'} />{/if}</span><span class="tx">{LABEL[s.id]}{#if s.text}<small>{why(s)}</small>{/if}</span><span class="wd">{WORD[s.state]}</span></li>{/each}</ul>
{:else if check?.text}<p class="lk-hint" role="alert">{tr(check.text)}</p>{/if}
{#if check?.fix}
  <div class="fix"><div class="top"><Seg options={[{ value: 'nginx', label: 'Nginx' }, { value: 'caddy', label: 'Caddy' }]} value={kind} label={t('反向代理配置示例')} onchange={(v) => (kind = v)} /><Act done={t('已复制')} onclick={copy}>{t('复制')}</Act></div>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex 键盘要能横着滚这一块 -->
    <pre tabindex="0" aria-label={t('反向代理配置示例')}>{check.fix[kind]}</pre></div>
{/if}

<style>
  ul { list-style: none; margin: 0; padding: 4px 0 8px; }
  li { display: grid; grid-template-columns: 24px minmax(0, 1fr) auto; column-gap: 12px; align-items: start; padding: 6px 0; line-height: 20px; }
  .ic { display: grid; place-items: center; height: 20px; color: var(--lk-ok); }
  .none { color: var(--lk-ink3); }
  .none .ic { color: var(--lk-ink3); }
  small { display: block; font-size: 13px; line-height: 18px; color: var(--lk-ink2); overflow-wrap: anywhere; text-wrap: pretty; }
  .wd { font-size: 13px; color: var(--lk-ink2); white-space: nowrap; }
  .none .wd { color: var(--lk-ink3); }
  .warn .wd { color: var(--lk-warn); }
  .bad .wd { color: var(--lk-red); }
  .fix { padding: 4px 0 12px; }
  .top { display: flex; align-items: center; justify-content: space-between; }
  pre { margin: 10px 0 0; padding: 12px 14px; border-radius: 12px; background: var(--lk-fill); font: 400 12px/18px var(--lk-mono); overflow-x: auto; user-select: text; -webkit-user-select: text; }
</style>
