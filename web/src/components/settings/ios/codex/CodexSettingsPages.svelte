<script module>
  import { loadCodexAll as loadAllForWarm } from '../../../../lib/codex/settings.svelte.js';
  // 设置页一挂上（lib/settings/warm 空闲预取到这块代码后）就把这页要的数据发出去，点进来时多半已经回来；
  // 页面挂上时再调同一组读会接上还在路上的那份（settings.svelte.js 的 once）。核心不能静态 import 扩展的控制器，入口只能放这里
  export function warmCodexSettings() { loadAllForWarm(); }
</script>

<script>
  // 手机 / 网页设置（iOS 外壳）› Codex 主页与子页路由入口（懒加载模块边界，归 codex 扩展）。
  //   'ag-codex'          主页正文（头图与待办外壳已画）：分页骨架的后半——用量 → 启用与账号（外壳经 lead 给启用开关）→ 常用 → 更多；
  //                       成员 = 自己的默认档 + 外观 + 已归档的对话（外观存在这台设备上，见 lib/codex/prefs.svelte.js）
  //   'cx:pool' / 'cx:g:*' 「更多」里的子页：号池与撞线换号、新对话默认、成员的默认档、外观、高级（实验 / 运行 / 归档 / 扩展）
  //   'cx:acct:<id>' 等   号池子页 → CodexAccountSubpages；'cx:add' / 'cx:login:<id>' → CodexLoginSubpages；其余单选 / 编辑页 → CodexSubpages
  // 数据层：lib/codex/settings.svelte.js（状态 cx 与动作）、lib/codex/settings-logic.js（选项与文案）。
  import { untrack } from 'svelte';
  import Sym from '../../../ios27/Sym.svelte';
  import Toggle from '../../../ios27/Toggle.svelte';
  import { t, tc } from '../../../../lib/i18n.js';
  import { swap } from '../../../../lib/arrive.js';
  import { ags } from '../../../../lib/agentSettings.svelte.js';
  import {
    cx,
    loadCodexAll,
    saveCodexSettings,
    setBehavior,
    approvalOf,
    behavior,
  } from '../../../../lib/codex/settings.svelte.js';
  import {
    approvalOptions,
    sandboxOptions,
    approvalLabel,
    sandboxLabel,
    webSearchOptions,
    verbosityOptions,
    summaryOptions,
    summaryValue,
    optionLabel,
    idleOptions,
    maxRunsOptions,
  } from '../../../../lib/codex/settings-logic.js';
  import { styleFields, customized, styleDefaults, styleScope } from '../../../../lib/codex/personalization.js';
  import CodexMemory from './CodexMemory.svelte';
  import CodexDesktop from './CodexDesktop.svelte';
  import CodexPoolSection from './CodexPoolSection.svelte';
  import CodexAccountSubpages from './CodexAccountSubpages.svelte';
  import CodexLoginSubpages from './CodexLoginSubpages.svelte';
  import CodexSubpages from './CodexSubpages.svelte';
  import { codexPrefs, setCodexPref } from '../../../../lib/codex/prefs.svelte.js';
  import { chime } from '../../../../lib/codex/feedback.js';
  import { pets, loadPets, petLabel } from './codex-pets.svelte.js';
  import Meters from '../Meters.svelte';
  import { usageRows, usageTone, resetText, visibleCodexAccounts } from '../../../../lib/codex/settings-logic.js';

  let { pid = 'ag-codex', enabled = true, lead = null, push, pop, openExt, onModal } = $props();

  // 进分区拉一次（设置 + 号池带额度 + 已归档的对话）；直达子页（外壳恢复了深层页栈）且还没读过时补一次
  $effect(() => {
    const p = pid;
    const on = enabled;
    untrack(() => {
      if (!on) return;
      if (p === 'ag-codex' || p === 'cx:pool') loadCodexAll();
      else if (!cx.loaded && !cx.loading) loadCodexAll();
    });
  });

  // 同一个错误区（behavior / settings）被几组共用：错误只显示在最后动过的那一组下面
  let lastGroup = $state('');
  const errAt = (area, group) => (lastGroup === group ? cx.errors[area] || '' : '');
  function behaviorIn(group, key, value) { lastGroup = group; return setBehavior(key, value); }
  function settingsIn(group, patch) { lastGroup = group; return saveCodexSettings(patch); }

  const adminPol = $derived(approvalOf('admin'));
  const memberPol = $derived(approvalOf('member'));
  const bh = $derived(behavior());
  const styles = $derived(styleFields());
  const instr = $derived(String(bh.instructions ?? ''));
  const instrPreview = $derived(instr.trim() ? (instr.trim().replace(/\s+/g, ' ').slice(0, 14) + (instr.trim().length > 14 ? '…' : '')) : t('未设置'));
  $effect(() => { if (enabled && pid === 'ag-codex') untrack(() => loadPets()); });
  const noPets = $derived(pets.loaded && !pets.available.length);
  const archivedCount = $derived(cx.archivedLoaded ? t('{n} 个', { n: cx.archived.length }) : '');
  // 头图下面的用量：在用的那个号的各个额度窗口（成员看共享给他的第一个号）；未登录的本机号不计入
  const accounts = $derived(visibleCodexAccounts(cx.pool?.accounts, cx.pool?.activeId));
  const curAcct = $derived(accounts.find((a) => a.id === cx.pool?.activeId) || accounts[0] || null);
  const meters = $derived(usageRows(curAcct?.limits).slice(0, 3).map((r) => {
    const tone = usageTone(r.usedPercent);
    return { l: r.name, v: String(Math.max(0, Math.round(Number(r.usedPercent) || 0))), u: '%', p: Number(r.usedPercent) || 0, r: resetText(r.resetsAt), tone: tone === 'red' || tone === 'amber' ? tone : '' };
  }));
  const poolLine = $derived(accounts.length ? t('{n} 个账号', { n: accounts.length }) : '');
</script>

{#snippet chev()}<Sym name="chevron.right" weight={600} size={13} class="chev" />{/snippet}

<!-- 推入行：标题 + 行尾当前值 + 箭头 -->
{#snippet pushRow(id, label, value, k = '')}
  <button class="r" type="button" data-k={k || undefined} onclick={() => push?.(id, label)}>
    <span class="r-main">
      <span class="r-tx">{label}</span>
      {#if value}<span class="r-d">{value}</span>{/if}
      {@render chev()}
    </span>
  </button>
{/snippet}

{#snippet err(text)}{#if text}<p class="gfoot err">{text}</p>{/if}{/snippet}

{#snippet ultraRow()}
  <div class="r" data-k="splitUltra">
    <span class="r-main">
      <span class="r-tx"><span class="r-lbl">{t('独立显示 Ultra 开关')}<span class="pill dev">{t('仅此设备')}</span></span></span>
      <Toggle checked={codexPrefs.splitUltra} onchange={() => setCodexPref('splitUltra', !codexPrefs.splitUltra)} label={t('独立显示 Ultra 开关')} />
    </span>
  </div>
{/snippet}

{#snippet soundRow()}
  <div class="r" data-k="sound">
    <span class="r-main">
      <span class="r-tx">
        <span class="r-lbl">{t('完成提示音')}<span class="pill dev">{t('仅此设备')}</span></span>
      </span>
      <span class="dv-minis"><button type="button" onclick={() => chime({ force: true })}>{t('试听')}</button></span>
      <Toggle checked={codexPrefs.sound} onchange={() => setCodexPref('sound', !codexPrefs.sound)} label={t('完成提示音')} />
    </span>
  </div>
{/snippet}

{#snippet appearanceGroup()}
  <div class="ig">
    <div class="r" data-k="pet">
      <span class="r-main" class:dim={noPets}>
        <span class="r-tx">
          <span>{t('吉祥物')}</span>
        </span>
        <Toggle
          checked={codexPrefs.pet && !noPets}
          disabled={noPets || !pets.loaded}
          onchange={() => setCodexPref('pet', !codexPrefs.pet)}
          label={t('吉祥物')}
        />
      </span>
    </div>
    {#if codexPrefs.pet && pets.available.length}
      {@render pushRow('cx:pet', t('角色'), petLabel(codexPrefs.petName))}
    {/if}
    <div class="r" data-k="haptics">
      <span class="r-main">
        <span class="r-tx">
          <span>{t('输出时触感反馈')}</span>
        </span>
        <Toggle checked={codexPrefs.haptics} onchange={() => setCodexPref('haptics', !codexPrefs.haptics)} label={t('输出时触感反馈')} />
      </span>
    </div>
    {#each [['promptSuggestions', t('输入建议')], ['brief', t('简略信息流')], ['tokenUsage', t('本轮 Token 消耗')], ['tokenSpeed', t('Token 平均输出速度')]] as [key, label] (key)}
      <div class="r" data-k={key}>
        <span class="r-main">
          <span class="r-tx"><span>{label}</span></span>
          <Toggle checked={codexPrefs[key]} onchange={() => setCodexPref(key, !codexPrefs[key])} {label} />
        </span>
      </div>
    {/each}
  </div>
{/snippet}

{#snippet archivedGroup()}
  <div class="ig">
    {@render pushRow('cx:archived', t('已归档的对话'), archivedCount, 'archived')}
  </div>
  {@render err(cx.errors.archived)}
{/snippet}

{#if pid === 'ag-codex'}
  {#if !enabled}
    <!-- 关着 / 跑不了：只剩启用开关（原因在头图下） -->
    {#if lead}<div class="ig">{@render lead()}</div>{/if}
  {:else if !cx.loaded && !cx.snap}
    <!-- 第一次用、还什么都不知道：先只摆启用开关，到了整页原地淡入 -->
    {#if lead}<div class="ig">{@render lead()}</div>{/if}
  {:else if cx.admin}
    <div in:swap>
    <Meters items={meters} />
    <!-- 启用与账号 -->
    <div class="ig">
      {#if lead}{@render lead()}{/if}
      <button class="r" type="button" data-k="pool" onclick={() => push?.('cx:pool', t('ChatGPT 账号'))}>
        <span class="r-main"><span class="r-tx">{t('ChatGPT 账号')}</span><span class="r-d">{poolLine}</span>{@render chev()}</span>
      </button>
    </div>
    {@render err(cx.errors.pool)}

    <!-- 常用 -->
    <h2 class="ghead">{t('常用')}</h2>
    <div class="ig">
      {@render pushRow('cx:approval', t('批准策略'), approvalLabel(adminPol.approvalPolicy), 'approval')}
      {@render pushRow('cx:sandbox', t('沙盒设置'), sandboxLabel(adminPol.sandbox), 'sandbox')}
      {@render pushRow('cx:websearch', t('网页搜索'), optionLabel(webSearchOptions(), bh.webSearch ?? ''), 'websearch')}
      {@render pushRow('cx:summary', t('推理摘要'), optionLabel(summaryOptions(), summaryValue(bh.reasoningSummary)), 'summary')}
      {@render ultraRow()}
      {@render soundRow()}
    </div>
    {@render err(cx.errors.approval)}
    {@render err(errAt('behavior', 'defaults'))}

    <!-- 更多 -->
    <h2 class="ghead">{t('更多')}</h2>
    <div class="ig">
      {@render pushRow('cx:g:personal', t('个性化'), optionLabel(styles[0].opts, bh.baseStyle))}
      {@render pushRow('cx:g:memory', t('Codex 记忆'), '')}
      {@render pushRow('cx:g:desktop', t('桌面端导入与同步'), '')}
      {@render pushRow('cx:g:defaults', t('新对话默认设置'), optionLabel(verbosityOptions(), bh.verbosity ?? ''))}
      {#if ags.multiUser}{@render pushRow('cx:g:member', t('成员默认设置'), approvalLabel(memberPol.approvalPolicy))}{/if}
      {@render pushRow('cx:g:look', t('外观'), codexPrefs.pet && !noPets ? petLabel(codexPrefs.petName) : '')}
      {@render pushRow('cx:g:adv', t('高级'), '')}
    </div>
    </div>
  {:else if cx.effective}
    <div in:swap>
    <!-- 成员视图：自己的账号（外壳经 lead 给，服务器允许时才有）+ 只读的有效档 + 外观 + 自己的已归档对话 -->
    <Meters items={meters} />
    {#if lead}<div class="ig">{@render lead()}</div>{/if}
    <h2 class="ghead">{t('你的默认设置')}</h2>
    <div class="ig">
      <div class="r">
        <span class="r-main"><span class="r-tx">{t('批准策略')}</span><span class="r-d">{approvalLabel(cx.effective.approvalPolicy)}</span></span>
      </div>
      <div class="r">
        <span class="r-main"><span class="r-tx">{t('沙盒设置')}</span><span class="r-d">{sandboxLabel(cx.effective.sandbox)}</span></span>
      </div>
      {#if cx.effective.maxRuns}
        <div class="r">
          <span class="r-main"><span class="r-tx">{t('并发轮次上限')}</span><span class="r-d num">{t('{n} 轮', { n: cx.effective.maxRuns })}</span></span>
        </div>
      {/if}
    </div>
    <div class="ig">{@render ultraRow()}{@render soundRow()}</div>
    <h2 class="ghead">{t('更多')}</h2>
    <div class="ig">
      {@render pushRow('cx:g:look', t('外观'), '')}
      {@render pushRow('cx:archived', t('已归档的对话'), archivedCount)}
    </div>
    {@render err(cx.errors.archived)}
    </div>
  {:else}
    {@render err(cx.errors.settings)}
  {/if}

<!-- 「更多」里的子页：号池、新对话默认、成员的默认档、外观、高级 -->
{:else if pid === 'cx:pool'}
  <CodexPoolSection {push} />
{:else if pid === 'cx:g:defaults'}
  <div class="ig">
    {@render pushRow('cx:verbosity', t('输出详细程度'), optionLabel(verbosityOptions(), bh.verbosity ?? ''), 'verbosity')}
    <div class="r" data-k="network">
      <span class="r-main">
        <span class="r-tx">{t('允许网络访问')}</span>
        <Toggle checked={bh.networkAccess === true} onchange={() => behaviorIn('defaults', 'networkAccess', bh.networkAccess !== true)} label={t('允许网络访问')} />
      </span>
    </div>
  </div>
  {@render err(errAt('behavior', 'defaults'))}
{:else if pid === 'cx:g:personal' && cx.admin}
  <div class="ig">
    {@render pushRow('cx:style:baseStyle', styles[0].title, optionLabel(styles[0].opts, bh.baseStyle), 'baseStyle')}
  </div>
  <h2 class="ghead">{t('特征')}</h2>
  <div class="ig">
    {#each styles.slice(1) as field (field.key)}
      {@render pushRow('cx:style:' + field.key, field.title, optionLabel(field.opts, bh[field.key]), field.key)}
    {/each}
    {#if customized(bh)}
      <button class="r" type="button" onclick={() => settingsIn('style', { behavior: styleDefaults() })}>
        <span class="r-main"><span class="r-tx accent">{t('恢复默认风格')}</span></span>
      </button>
    {/if}
  </div>
  <p class="gfoot">{styleScope()}</p>
  {@render err(errAt('settings', 'style'))}
  {@render err(cx.errors.behavior)}
  <div class="ig">
    {@render pushRow('cx:instructions', t('自定义指令'), instrPreview, 'instructions')}
  </div>
{:else if pid === 'cx:g:memory' && cx.admin}
  <CodexMemory {onModal} />
{:else if pid === 'cx:g:desktop' && cx.admin}
  <CodexDesktop />
{:else if pid === 'cx:g:member'}
  <div class="ig">
    {@render pushRow('cx:member-approval', t('批准策略'), approvalLabel(memberPol.approvalPolicy))}
    {@render pushRow('cx:member-sandbox', t('沙盒设置'), sandboxLabel(memberPol.sandbox))}
    {@render pushRow('cx:maxruns', t('并发轮次上限'), optionLabel(maxRunsOptions(), cx.settings?.memberMaxRuns ?? 1), 'maxruns')}
  </div>
  {@render err(cx.errors.approval)}
{:else if pid === 'cx:g:look'}
  {@render appearanceGroup()}
{:else if pid === 'cx:g:adv'}
  <h2 class="ghead">{t('实验功能')}</h2>
  <div class="ig">
    <div class="r" data-k="askuser">
      <span class="r-main">
        <span class="r-tx">{t('请求用户输入')}</span>
        <Toggle checked={bh.askUser !== false} onchange={() => behaviorIn('exp', 'askUser', bh.askUser === false)} label={t('请求用户输入')} />
      </span>
    </div>
    <div class="r" data-k="askwait">
      <span class="r-main">
        <span class="r-tx">{t('提问后等待回答')}</span>
        <Toggle checked={bh.askWait !== false} onchange={() => behaviorIn('exp', 'askWait', bh.askWait === false)} label={t('提问后等待回答')} />
      </span>
    </div>
    <div class="r" data-k="goals">
      <span class="r-main">
        <span class="r-tx">{t('目标')}</span>
        <Toggle checked={!!cx.settings?.goalsEnabled} onchange={() => settingsIn('exp', { goalsEnabled: !cx.settings?.goalsEnabled })} label={t('目标')} />
      </span>
    </div>
  </div>
  {@render err(errAt('behavior', 'exp'))}
  {@render err(errAt('settings', 'exp'))}

  <h2 class="ghead">{tc('settings', '运行')}</h2>
  <div class="ig">
    {@render pushRow('cx:idle', t('进程空闲超时'), optionLabel(idleOptions(), cx.settings?.idleStopMinutes ?? 60), 'idle')}
  </div>

  {@render archivedGroup()}

  <h2 class="ghead">{t('扩展')}</h2>
  <div class="ig">
    <button class="r" type="button" onclick={() => openExt?.('skill')}>
      <span class="r-main"><span class="r-tx">{t('技能')}</span>{@render chev()}</span>
    </button>
    <button class="r" type="button" onclick={() => openExt?.('connector')}>
      <span class="r-main"><span class="r-tx">{t('连接器')}</span>{@render chev()}</span>
    </button>
  </div>

{:else if pid.startsWith('cx:acct:') || pid.startsWith('cx:rename:')}
  <CodexAccountSubpages {pid} {push} {pop} {onModal} />
{:else if pid === 'cx:add' || pid.startsWith('cx:login:')}
  <CodexLoginSubpages {pid} {pop} />
{:else}
  <CodexSubpages {pid} {onModal} />
{/if}

<style>
  @import '../kit.css';
</style>
