<script>
  // 一次线路检查的结果：逐项列出（没查到的标「未检查」），改反向代理能解决时附配置示例。
  import { t, tc, tr } from '../../lib/i18n.js';
  import { saToast } from '../../lib/serverAdmin.svelte.js';
  import { copyText } from '../../lib/clipboard.js';
  import { checkSteps } from '../../lib/publicLinesView.js';

  let { check, origin } = $props();
  const steps = $derived(checkSteps(check, origin));
  const https = $derived(origin.startsWith('https:'));
  const LABEL = $derived({
    reach: tc('线路检查', '连接'), secure: https ? t('证书') : t('传输加密'), identity: t('服务器身份'),
    host: t('Host 请求头'), source: t('访客来源头'), proto: t('协议信息'),
  });
  const WORD = { ok: tc('线路检查', '通过'), warn: t('需注意'), bad: t('未通过'), none: t('未检查') };
  // 浏览器不许 https 页面访问 http 地址：不是线路的问题
  const textOf = (s) => (s.id === 'reach' && check.blocked === 'mixed' ? t('当前页面使用 https，浏览器禁止访问 http 地址，无法代为检查。请在服务器本机上操作。') : tr(s.text));

  let kind = $state('nginx');
  const copyFix = () => copyText(check.fix[kind]).then((ok) => saToast(ok ? t('已复制') : t('复制失败'), !ok));
</script>

{#if steps.length}
  <ul class="steps">
    {#each steps as s (s.id)}
      <li class={s.state}>
        <span class="ic" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
            {#if s.state === 'ok'}<path d="M19 7 10 17l-5-5" />
            {:else if s.state === 'bad'}<path d="M7 7l10 10M17 7 7 17" />
            {:else if s.state === 'warn'}<path d="M12 5.5v8M12 18h.01" />
            {:else}<path d="M7 12h10" />{/if}
          </svg>
        </span>
        <span class="tx">{LABEL[s.id]}{#if s.text}<small>{textOf(s)}</small>{/if}</span>
        <span class="wd">{WORD[s.state]}</span>
      </li>
    {/each}
  </ul>
{:else if check?.text}
  <div class="sa-err" role="alert">{tr(check.text)}</div>
{/if}

{#if check?.fix}
  <div class="fix">
    <div class="fix-h">
      <button type="button" class="sa-chip-btn" class:on={kind === 'nginx'} aria-pressed={kind === 'nginx'} onclick={() => { kind = 'nginx'; }}>Nginx</button>
      <button type="button" class="sa-chip-btn" class:on={kind === 'caddy'} aria-pressed={kind === 'caddy'} onclick={() => { kind = 'caddy'; }}>Caddy</button>
      <span class="sa-sp"></span>
      <button type="button" class="sa-btn sm" onclick={copyFix}>{t('复制')}</button>
    </div>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <pre class="sel-text" tabindex="0" aria-label={t('反向代理配置示例')}>{check.fix[kind]}</pre>
  </div>
{/if}

<style>
  .steps { list-style: none; margin: 0; padding: 0; }
  .steps li { display: flex; align-items: flex-start; gap: 10px; padding: 7px 0; font-size: 14px; line-height: 20px; }
  .ic { width: 18px; height: 20px; flex: none; display: flex; align-items: center; justify-content: center; color: var(--sa-tx3); }
  .ic svg { width: 16px; height: 16px; }
  .ok .ic { color: var(--sa-ok); }
  .warn .ic, .warn .wd { color: var(--sa-warn); }
  .bad .ic, .bad .wd { color: var(--sa-red); }
  .tx { flex: 1; min-width: 0; }
  .tx small { display: block; margin-top: 1px; font-size: 12.5px; line-height: 1.5; color: var(--sa-tx2); overflow-wrap: anywhere; }
  .wd { flex: none; font-size: 12.5px; color: var(--sa-tx2); }
  .none .tx, .none .wd { color: var(--sa-tx3); }
  .fix { margin-top: 6px; border-radius: 12px; background: var(--sa-code); overflow: hidden; }
  .fix-h { display: flex; align-items: center; gap: 6px; padding: 8px 8px 0; }
  .fix pre { margin: 0; padding: 10px 12px 12px; overflow-x: auto; font-family: var(--sa-mono); font-size: 12px; line-height: 1.6; color: var(--sa-tx);
    -webkit-user-select: text; user-select: text; }
</style>
