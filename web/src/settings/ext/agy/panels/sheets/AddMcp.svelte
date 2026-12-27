<script>
  // 添加 MCP 服务器：命令，或 http(s) 地址。填的是地址时没有参数和环境变量
  import { t, tr } from '../../../../../lib/i18n.js';
  import { api } from '../../../../../lib/api.js';
  import { errorText } from '../../../../../lib/adminUserChange.js';
  import { parseEnvLines, splitCommandArgs } from '../../../../../lib/agy/settings-logic.js';
  import { Btn, Field, Foot } from '../../../../ui.js';
  import { cx } from '../../../../context.svelte.js';
  import { mcp } from '../../cli.svelte.js';
  let { onclose } = $props();
  let name = $state(''), command = $state(''), args = $state(''), env = $state(''), busy = $state(false), why = $state('');
  const http = $derived(/^https?:\/\//i.test(command.trim())), full = $derived(!!name.trim() && !!command.trim());
  async function add(e) {
    e.preventDefault();
    if (busy || !full) return;
    why = '';
    let vars = {};
    if (!http) { try { vars = parseEnvLines(env); } catch (x) { why = /** @type {Error} */ (x).message; return; } }
    busy = true;
    try { mcp.take(await api.post('/api/agy/mcp/add', { name: name.trim(), type: http ? 'http' : 'stdio', command: command.trim(), args: http ? [] : splitCommandArgs(args), env: vars })); onclose?.(); }
    catch (x) { why = tr(errorText(x)) || t('添加失败'); }
    finally { busy = false; }
  }
</script>
<form onsubmit={add}>
  <Field label={t('名称')} bind:value={name} placeholder="filesystem" focus={!cx.touch} oninput={() => (why = '')} />
  <Field label={t('命令或地址')} bind:value={command} placeholder="npx" oninput={() => (why = '')} />
  {#if !http}
    <Field label={t('参数')} bind:value={args} placeholder="-y @modelcontextprotocol/server-filesystem" />
    <div class="env"><label for="agy-mcp-env">{t('环境变量')}</label><textarea id="agy-mcp-env" class="lk-area" rows="3" bind:value={env} placeholder="API_KEY=…" autocapitalize="none" spellcheck="false" oninput={() => (why = '')}></textarea></div>
  {/if}
  <Foot {why}><Btn kind="quiet" onclick={() => onclose?.()}>{t('取消')}</Btn><Btn type="submit" kind="main" {busy} busyText={t('正在添加…')} disabled={!full}>{t('添加')}</Btn></Foot>
</form>

<style>
  .env { border-top: 1px solid var(--lk-line); padding: 12px 0 0; }
  .env label { display: block; color: var(--lk-ink2); padding-bottom: 6px; }
  .env textarea { font-family: var(--lk-mono); }
</style>
