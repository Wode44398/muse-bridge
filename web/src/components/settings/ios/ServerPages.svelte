<script>
  // 设置 › 服务器 的两页（iOS 外壳，只给管理员）：成员与额度（原「额度与注册」页 + 控制台里跟成员有关的几页的入口）、
  // 默认文件夹（config.json 的 vaultPath）。状态在 server.svelte.js / agents.svelte.js 的控制器里，这里只画。
  import { useSettings, svgOf } from './ctx.js';
  import Sym from '../../ios27/Sym.svelte';
  import Toggle from '../../ios27/Toggle.svelte';
  import { ags, savePolicy } from '../../../lib/agentSettings.svelte.js';
  import { sa } from '../../../lib/serverAdmin.svelte.js';
  import { t } from '../../../lib/i18n.js';
  import { swap, grow } from '../../../lib/arrive.js';

  let { pid } = $props();
  const S = useSettings();
  const { srv, pol, acc } = S;
  // Media Studio 装着才有「生成的文件存这里」那一行
  const studioHere = $derived(S.ag.agentRows.some((a) => a.id === 'studio'));
</script>
{#snippet chev()}<Sym name="chevron.right" weight={600} size={13} class="chev" />{/snippet}
{#snippet ghead(text)}<h2 class="ghead">{text}</h2>{/snippet}
{#snippet gfoot(text)}<p class="gfoot">{text}</p>{/snippet}
<!-- 路径只在分隔符后面断行（<wbr> 不进复制的文字），一段本身比一行还长时才在段里断 -->
{#snippet pathTx(p)}{#each String(p || '').split(/(?<=[\\/])/) as seg}{seg}<wbr />{/each}{/snippet}
{#snippet ico(name)}<span class="ri" aria-hidden="true">{@html svgOf(name)}</span>{/snippet}

{#snippet pMembers()}
  {#if S.srvAdmin.ok}
    {@render ghead(sa.users.length ? t('{n} 人', { n: sa.users.length }) : t('成员'))}
    <div class="ig">
      <button class="r" type="button" data-k="users" onclick={() => srv.open('users')}>
        <span class="r-main"><span class="r-tx">{sa.multiUser ? t('管理成员') : t('服务账号')}</span><span class="r-d">{t('邀请、停用、授权')}</span>{@render chev()}</span>
      </button>
      <button class="r" type="button" onclick={() => srv.open('sessions')}>
        <span class="r-main"><span class="r-tx">{t('会话 / 续聊')}</span>{@render chev()}</span>
      </button>
      <button class="r" type="button" onclick={() => srv.open('routines')}>
        <span class="r-main"><span class="r-tx">{t('定时任务')}</span>{@render chev()}</span>
      </button>
      <button class="r" type="button" onclick={() => srv.open('media')}>
        <span class="r-main"><span class="r-tx">{t('媒体')}</span>{@render chev()}</span>
      </button>
      <button class="r" type="button" onclick={() => srv.open('devices')}>
        <span class="r-main"><span class="r-tx">{t('所有人的设备')}</span>{@render chev()}</span>
      </button>
    </div>
  {/if}
  {#if ags.policyOk && ags.multiUser && ags.policy}
    {@render ghead(t('注册'))}
    <div class="ig">
      <div class="r" data-k="register">
        <span class="r-main"><span class="r-tx">{t('凭邀请码注册')}</span>
          <Toggle checked={ags.policy.register} onchange={() => savePolicy({ register: !ags.policy.register })} label={t('凭邀请码注册')} /></span>
      </div>
    </div>
    {@render ghead(t('注册用户的默认额度'))}
    <div class="ig">
      {#each pol.POLICY_FIELDS as f (f.k)}
        <button class="r" type="button" data-k={'quota:' + f.k} onclick={() => pol.openNum(f)}>
          <span class="r-main"><span class="r-tx">{f.label()}</span><span class="r-d num">{pol.policyVal(f.k) ? pol.policyVal(f.k) + ' ' + f.unit() : t('不限')}</span>{@render chev()}</span>
        </button>
      {/each}
      <button class="r" type="button" onclick={pol.openTz}>
        <span class="r-main"><span class="r-tx">{t('「每天」按哪个时区换日')}</span><span class="r-d">{ags.policy.timezone}</span>{@render chev()}</span>
      </button>
    </div>
    {#if ags.err}<p class="gfoot err">{ags.err}</p>{/if}
  {/if}
{/snippet}

{#snippet pFolder()}
  {@const v = srv.vault}
  {#if v}
    <div class="ig">
      <div class="r" data-k="folder">
        {@render ico('folder')}
        <span class="r-main">
          {#key v.saved}<span class="r-tx mono path" in:swap>{@render pathTx(v.saved)}
            <span class="r-sub" class:warn={v.pending || !v.exists}>{v.envLocked ? t('由环境变量 VAULT_PATH 指定') : !v.exists ? t('这个文件夹不在了') : v.pending ? t('重启服务端后生效') : t('正在用')}</span></span>{/key}
          {#if !v.envLocked}<button class="pbtn" type="button" onclick={srv.openFolderEdit}>{t('换一个…')}</button>{/if}
        </span>
      </div>
    </div>
    {#if srv.vaultErr}<p class="gfoot err">{srv.vaultErr}</p>{/if}
    {#if v.pending}
      <!-- 换了还没生效：就地重启（等没有在跑的对话再重启，服务端自己回来） -->
      <div class="todo" transition:grow>
        <span class="todo-t"><b>{srv.restart === 'queued' ? t('等对话跑完就重启') : t('重启服务端后换过去')}</b><span>{t('现在用的还是')} <span class="mono path">{@render pathTx(v.active)}</span></span></span>
        {#if S.srvAdmin.ok && srv.restart !== 'queued'}<button class="pbtn pri" type="button" disabled={srv.restart === 'busy'} onclick={() => (srv.restart = 'ask')}>{t('重启')}</button>{/if}
      </div>
    {/if}

    {@render ghead(t('用在这几处'))}
    <div class="ig">
      <button class="r" type="button" onclick={acc.openWorkspaceFromAcct}>
        <span class="r-main"><span class="r-tx">{t('文件面板')}</span><span class="r-d">{t('从这里打开')}</span>{@render chev()}</span>
      </button>
      <div class="r"><span class="r-main"><span class="r-tx">{t('新对话没选项目时')}</span><span class="r-d">{t('落在这里')}</span></span></div>
      {#if studioHere}<div class="r"><span class="r-main"><span class="r-tx">{t('Media Studio 生成的文件')}</span><span class="r-d">{t('存在这里')}</span></span></div>{/if}
    </div>

    {#if v.membersRoot}
      {@render ghead(t('成员'))}
      <div class="ig">
        <div class="r"><span class="r-main"><span class="r-tx">{t('成员的个人空间')}<span class="r-sub mono path">{@render pathTx(v.membersRoot)}</span></span></span></div>
      </div>
    {/if}
  {:else}
    {@render gfoot(t('读取中…'))}
  {/if}
{/snippet}

{#if pid === 'srv-members'}{@render pMembers()}
{:else if pid === 'srv-folder'}{@render pFolder()}
{/if}

<style>
  @import './kit.css';
  .r-sub.warn { color: var(--i-warn); }
  .r-tx.mono .r-sub { font-family: inherit; }
  .path { word-break: normal; overflow-wrap: anywhere; }
</style>
