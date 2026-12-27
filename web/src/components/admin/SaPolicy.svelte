<script>
  // 额度与注册（三端拆分 P4；开源路线 S2-6 扩充）：注册开不开、注册用户的默认额度（轮数 / 花费 / 媒体 / 视频）、
  // 全服与每人同时最多几轮、每人最多几条定时任务、成员能不能用高消耗功能、「每天」按哪个时区换日。
  // 数据面 /api/admin/policy（存 config.json 的 policy 键，即时生效）。个人额度在「用户」页按人覆盖。
  // 管理员不受限；服务账号（QQ 机器人这类）不吃默认额度、不受成员功能开关管。
  import { api } from '../../lib/api.js';
  import { sa, saToast, saConfirm } from '../../lib/serverAdmin.svelte.js';
  import { adoptPolicy } from '../../lib/agentSettings.svelte.js';
  import { askLend, costNote } from '../../lib/me.js';
  import { t, tc, tr } from '../../lib/i18n.js';
  import { formOf, isDirty, mergeForm } from './policyForm.js';

  let p = $state(null);               // { register, quota:{...}, maxUserTurns, maxParallelPerUser, maxRoutinesPerUser, member:{...}, timezone }
  let regOpen = $state(false);
  let base = $state(formOf(null));     // 上次服务端给的表单值，与 form 比较得出未保存的改动
  let form = $state(formOf(null));
  const dirty = $derived(isDirty(form, base));
  let saves = 0;                      // 保存过几次：读取途中有过保存，读到的就是旧值，丢弃
  let busy = $state(false);
  let boxOn = $state(false);           // 开着成员沙箱：成员只能用自己的 Antigravity 账号，那一项不起作用
  api.get('/api/admin/access').then((r) => { boxOn = !['off', 'unsupported', undefined].includes(r?.box?.state); }, () => {});

  const FIELDS = [
    { k: 'dayTurns', label: t('单日轮次上限'), unit: tc('admin', '轮'), step: 1 },
    { k: 'weekTurns', label: t('近 7 日轮次上限'), unit: tc('admin', '轮'), step: 1 },
    { k: 'dayCostUsd', label: t('单日费用上限'), unit: t('美元'), step: 0.5 },
    { k: 'weekCostUsd', label: t('近 7 日费用上限'), unit: t('美元'), step: 1 },
    { k: 'dayMedia', label: t('单日图片、语音与音乐生成上限'), unit: t('次'), step: 1 },
    { k: 'dayVideo', label: t('单日视频生成上限'), unit: t('条'), step: 1 },
  ];
  // 成员（注册用户，服务账号除外）能不能用这些高消耗功能。
  const MEMBER_FEATS = [
    { k: 'fast', label: t('快速模式'), sub: t('回答质量不变，响应更快，用量按更高价格计算。') },
    { k: 'ultracode', label: 'Ultracode', sub: t('常驻动态工作流，每轮派发多个子 agent，用量成倍增加。关闭时仅停用 Ultracode，思考强度不变。') },
    { k: 'ctx1m', label: t('1M 上下文'), sub: t('对话超过 20 万 token 后，用量按长上下文价格计算。关闭时，达到 20 万 token 自动压缩。') },
    { k: 'media', label: t('生成图片、语音、音乐'), sub: t('包括媒体页面与 Claude 的媒体工具，按次计入服务器的 Google Cloud 账单。') },
    { k: 'video', label: t('生成视频'), sub: t('Veo 视频，单次费用最高') },
  ];

  function fill(r, sent = null) {
    p = r.policy; regOpen = !!r.registrationOpen;
    adoptPolicy(r);
    const next = formOf(p);
    form = mergeForm(form, base, next, sent);
    base = next;
  }
  async function load({ quiet = false } = {}) {
    const at = saves;
    try {
      const r = await api.get('/api/admin/policy');
      if (at === saves) fill(r);
    } catch (e) { if (!quiet) saToast(t('读取失败：{reason}', { reason: tr(String(e?.message || e)) }), true); }
  }
  $effect(() => { sa.tick; load(); });

  async function save(patch, okMsg = t('已保存'), sent = null) {
    if (busy) return; busy = true; saves++;
    try {
      const r = await api.post('/api/admin/policy', patch);
      if (r?.error) throw new Error(r.error);
      fill({ policy: r.policy, registrationOpen: r.registrationOpen }, sent);
      saToast(okMsg);
    } catch (e) {
      saToast(tr(e?.body?.error || e?.message) || t('保存失败'), true);
      await load({ quiet: true });   // 回应丢在半路时可能已经写进去了，开关要回到服务器上的值
    }
    busy = false;
  }
  const toggleRegister = () => save({ register: !p.register }, p.register ? t('已关闭注册') : t('已开放邀请码注册'));
  const num = (v) => (v === '' || v == null ? 0 : v);
  function saveQuota() {
    save({
      quota: Object.fromEntries(FIELDS.map((f) => [f.k, form[f.k]])),
      maxUserTurns: num(form.maxUserTurns),
      maxParallelPerUser: num(form.maxParallelPerUser),
      maxRoutinesPerUser: num(form.maxRoutinesPerUser),
      timezone: String(form.timezone || '').trim() || 'Asia/Shanghai',
    }, t('已保存'), { ...form });
  }
  const toggleMember = (k) => save({ member: { [k]: !p.member?.[k] } }, p.member?.[k] ? t('已对成员关闭') : t('已对成员开放'));
  // 向成员提供的几样：键、行上的字、条款限制
  const LEND = [
    ['hostSubscription', 'claude', t('允许成员使用服务器的 Claude 订阅'), t('根据 Anthropic 服务条款，个人订阅仅限本人使用，不得提供给他人')],
    ['hostChatgpt', 'chatgpt', t('允许成员使用服务器的 ChatGPT 订阅'), t('用于 Codex；根据 OpenAI 服务条款，ChatGPT 登录不得用于商业或托管服务')],
    ['hostAgy', 'agy', t('允许成员使用服务器的 Antigravity 账号'), t('根据 Google 服务条款，个人额度仅限本人使用，不得分给多个用户')],
  ];
  async function toggleLend(key, which) {
    const next = !p.member[key], q = askLend(next, which);   // 问的是哪个就存哪个：确认框开着时别的设备可能刚改过
    if (await saConfirm(q.title, q.body, { yes: q.yes })) save({ member: { [key]: next } }, next ? t('已对成员开放') : t('已对成员关闭'));
  }
  async function useRecommended() {
    // 给程序用的号（QQ 机器人这类）没标服务账号的话，也会按成员限额
    const warn = t('供程序使用的账号（例如 QQ 机器人）请先在「用户」页面设为服务账号，否则将受成员额度限制。');
    if (!(await saConfirm(t('应用推荐额度？'), t('默认额度、全局与单人并发上限、单人定时任务上限及成员高消耗功能将改为推荐值。已单独为用户设置的额度不受影响。') + (dirty ? ' ' + t('表单中未保存的更改将保留，不会自动提交。') : '') + ' ' + warn, { yes: t('应用推荐值') }))) return;
    save({ preset: 'recommended' }, t('已应用推荐值'));
  }
</script>

{#if p}
  <div class="sa-card">
    <div class="sa-card-h">{tc('admin', '注册')}</div>
    <div class="sa-rows">
      <div class="sa-row">
        <span class="sa-row-tx">
          <span>{t('邀请码注册')}</span>
          {#if !sa.multiUser}<small>{t('此服务器未启用多用户模式，注册始终关闭；如需开放，请在「用户」页顶部启用「多用户模式」。')}</small>{/if}
        </span>
        <button class="sa-sw" class:on={p.register && sa.multiUser} disabled={!sa.multiUser || busy} onclick={toggleRegister} aria-label={t('邀请码注册')}><span class="sa-sw-knob"></span></button>
      </div>
    </div>
  </div>

  <div class="sa-card" style="margin-top:14px">
    <div class="sa-card-h">{t('注册用户默认额度')}</div>
    <div class="grid">
      {#each FIELDS as f (f.k)}
        <label class="fld">
          <span class="fl">{f.label}</span>
          <span class="fi"><input class="sa-in" type="number" min="0" step={f.step} placeholder={t('不限')} bind:value={form[f.k]} /><em>{f.unit}</em></span>
        </label>
      {/each}
      <label class="fld">
        <span class="fl">{t('注册用户总并发上限')}</span>
        <span class="fi"><input class="sa-in" type="number" min="0" step="1" placeholder={t('不限')} bind:value={form.maxUserTurns} /><em>{tc('admin', '轮')}</em></span>
      </label>
      <label class="fld">
        <span class="fl">{t('单人并发轮次上限')}</span>
        <span class="fi"><input class="sa-in" type="number" min="0" step="1" placeholder={t('不限')} bind:value={form.maxParallelPerUser} /><em>{tc('admin', '轮')}</em></span>
      </label>
      <label class="fld">
        <span class="fl">{t('单人定时任务上限')}</span>
        <span class="fi"><input class="sa-in" type="number" min="0" step="1" placeholder={t('不限')} bind:value={form.maxRoutinesPerUser} /><em>{t('条')}</em></span>
      </label>
      <label class="fld">
        <span class="fl">{t('每日重置时区')}</span>
        <span class="fi"><input class="sa-in" type="text" placeholder="Asia/Shanghai" bind:value={form.timezone} spellcheck="false" /></span>
      </label>
    </div>
    <div class="acts">
      {#if dirty}<span class="unsaved" role="status">{t('有未保存的更改')}</span>{/if}
      <button class="sa-btn" onclick={useRecommended} disabled={busy}>{t('应用推荐值')}</button>
      <button class="sa-btn pri" onclick={saveQuota} disabled={busy}>{t('保存')}</button>
    </div>
  </div>
  <div class="sa-foot">
    {costNote()}
  </div>

  <div class="sa-card" style="margin-top:14px">
    <div class="sa-card-h">{t('成员可用的高消耗功能')}</div>
    <div class="sa-rows">
      {#each MEMBER_FEATS as f (f.k)}
        <div class="sa-row">
          <span class="sa-row-tx"><span>{f.label}</span><small>{f.sub}</small></span>
          <button class="sa-sw" class:on={!!p.member?.[f.k]} disabled={busy} onclick={() => toggleMember(f.k)} aria-label={f.label}><span class="sa-sw-knob"></span></button>
        </div>
      {/each}
    </div>
  </div>

  {#if p.member?.hostSubscription !== undefined}
    <div class="sa-card" style="margin-top:14px">
      <div class="sa-card-h">{t('向成员提供')}</div>
      <div class="sa-rows">
        {#each LEND.filter(([key]) => p.member[key] !== undefined) as [key, which, label, sub] (key)}
          {@const shut = key === 'hostAgy' && boxOn}
          <div class="sa-row">
            <span class="sa-row-tx"><span>{label}</span><small>{shut ? t('成员沙箱已启用，成员只能使用自己的账号') : sub}</small></span>
            <button class="sa-sw" class:on={p.member[key] && !shut} disabled={busy || shut} onclick={() => toggleLend(key, which)} aria-label={label}><span class="sa-sw-knob"></span></button>
          </div>
        {/each}
      </div>
    </div>
  {/if}
{/if}

<style>
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 14px 16px; padding: 14px 18px 4px; }
  .fld { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .fl { font-size: 12.5px; color: var(--sa-tx2); }
  .fi { display: flex; align-items: center; gap: 8px; }
  .fi em { font-style: normal; font-size: 12.5px; color: var(--sa-tx3); flex: none; }
  .fi .sa-in { height: 40px; }
  .acts { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; padding: 10px 18px 16px; }
  .unsaved { font-size: 12.5px; color: var(--sa-tx2); margin-right: 4px; }
  .sa-sw:disabled { opacity: .4; cursor: default; }
</style>
