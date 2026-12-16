<script>
  // 额度与注册（三端拆分 P4；开源路线 S2-6 扩充）：注册开不开、注册用户的默认额度（轮数 / 花费 / 媒体 / 视频）、
  // 全服与每人同时最多几轮、每人最多几条定时任务、成员能不能用高消耗功能、「每天」按哪个时区换日。
  // 数据面 /api/admin/policy（存 config.json 的 policy 键，即时生效）。个人额度在「用户」页按人覆盖。
  // 管理员不受限；服务账号（QQ 机器人这类）不吃默认额度、不受成员功能开关管。
  import { api } from '../../lib/api.js';
  import { sa, saToast, saConfirm, loadUsers } from '../../lib/serverAdmin.svelte.js';
  import { costNote } from '../../lib/me.js';
  import { t, tc, tr } from '../../lib/i18n.js';

  let p = $state(null);               // { register, quota:{...}, maxUserTurns, maxParallelPerUser, maxRoutinesPerUser, member:{...}, timezone }
  let regOpen = $state(false);
  let form = $state({ dayTurns: '', weekTurns: '', dayCostUsd: '', weekCostUsd: '', dayMedia: '', dayVideo: '', maxUserTurns: '', maxParallelPerUser: '', maxRoutinesPerUser: '', timezone: '' });
  let busy = $state(false);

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

  function fill(r) {
    p = r.policy; regOpen = !!r.registrationOpen;
    const q = p.quota || {};
    form = {
      ...Object.fromEntries(FIELDS.map((f) => [f.k, q[f.k] ?? ''])),
      maxUserTurns: p.maxUserTurns || '', maxParallelPerUser: p.maxParallelPerUser || '', maxRoutinesPerUser: p.maxRoutinesPerUser || '',
      timezone: p.timezone || '',
    };
  }
  async function load() { try { fill(await api.get('/api/admin/policy')); } catch (e) { saToast(t('读取失败：{reason}', { reason: tr(String(e?.message || e)) }), true); } }
  $effect(() => { sa.tick; load(); });

  async function save(patch, okMsg = t('已保存')) {
    if (busy) return; busy = true;
    try {
      const r = await api.post('/api/admin/policy', patch);
      if (r?.error) throw new Error(r.error);
      fill({ policy: r.policy, registrationOpen: r.registrationOpen });
      saToast(okMsg);
    } catch (e) { saToast(tr(e?.body?.error || e?.message) || t('保存失败'), true); }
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
    });
  }
  const toggleMember = (k) => save({ member: { [k]: !p.member?.[k] } }, p.member?.[k] ? t('已对成员关闭') : t('已对成员开放'));
  async function useRecommended() {
    // 给程序用的号（QQ 机器人这类）没标服务账号的话，它和它铸的聊天快照也会按成员限额：手上有快照的点名，没有也提一句
    await loadUsers();   // 用户列表可能还没拉过（没进过「用户」页）
    const bots = (sa.users || []).filter((u) => u.snapMinter && !u.service).map((u) => u.name);
    const warn = bots.length
      ? t('以下账号已创建聊天快照，但尚未设为服务账号：{names}。应用推荐值后，这些账号及其快照将受成员额度限制。供程序使用的账号请先在「用户」页面设为服务账号。', { names: bots.join(', ') })
      : t('供程序使用的账号（例如 QQ 机器人）请先在「用户」页面设为服务账号，否则这些账号及其创建的聊天快照将受成员额度限制。');
    if (!(await saConfirm(t('应用推荐额度？'), t('默认额度、全局与单人并发上限、单人定时任务上限及成员高消耗功能将改为推荐值。已单独为用户设置的额度不受影响。') + ' ' + warn, { yes: t('应用推荐值') }))) return;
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
{/if}

<style>
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 14px 16px; padding: 14px 18px 4px; }
  .fld { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .fl { font-size: 12.5px; color: var(--sa-tx2); }
  .fi { display: flex; align-items: center; gap: 8px; }
  .fi em { font-style: normal; font-size: 12.5px; color: var(--sa-tx3); flex: none; }
  .fi .sa-in { height: 40px; }
  .acts { display: flex; justify-content: flex-end; gap: 8px; padding: 10px 18px 16px; }
  .sa-sw:disabled { opacity: .4; cursor: default; }
</style>
