<script>
  // i18n-ignore-file（开发专用页，不翻译）
  // 多孔桥控件陈列：所有控件、所有状态。开发服里打开 /?look，看某一页用 /?look=<页>；只在 import.meta.env.DEV 下载入，不进产物。
  // 参数：light / dark 钉明暗；touch 当触屏；n=9|24|60|small|states|tight|one|empty；read=stale|load；m=mem|cpu|sto；open=river；range=7d|30d；peek=0.4；pop=menu|ask|form|link；enter 播进场；bare 手机上不出目录按钮（截图用）；zero 概况里处理器是 0、存储读不到；layer 当成外壳给了返回层，开着几层写在 <html data-layers>
  import { untrack } from 'svelte';
  import { Act, ActionRow, Agents, Alert, Amount, Arch, Back, Brand, Bridge, Btn, Cards, Check, ChoiceRow, Empty, Fab, FabPair, Field, Fan, Float, Foot, Glyph, Key, LineForm, Lines, LinkCard, Look, Mark, Meter, NAMES, Name, NavRow, Notice, NumberRow, Order, Page, Pick, PickList, Pill, Pop, Quota, Rings, Roll, Row, Said, STATE, SaveBar, Scales, Search, Section, Seg, Slider, Stepper, Strip, Switch, TableRow, TextRow, Toc, Todo, ToggleRow, UsageRow, along, circles, conflictAsk, drawn, reading, stateText } from '../index.js';
  import Members from './Members.svelte';
  const q = new URLSearchParams(location.search), PAGES = [['rows', '行'], ['controls', '控件'], ['layers', '弹层与提示'], ['shapes', '图形'], ['members', '成员桥'], ['accounts', '账号桥'], ['overview', '概况'], ['root', '分页扇'], ['lines', '线路圈']];
  let nav = $state(false);
  let page = $state(PAGES.some((p) => p[0] === q.get('look')) ? q.get('look') : 'rows'), W = $state(0), theme = $state(document.documentElement.dataset.theme), pick = $state(null);
  if (q.has('light') || q.has('dark')) untrack(() => { document.documentElement.dataset.theme = theme = q.has('light') ? 'light' : 'dark'; });
  const go = (id) => { page = id; pick = null; history.replaceState(null, '', '?look=' + id); }, flip = () => { document.documentElement.dataset.theme = theme = theme === 'light' ? 'dark' : 'light'; };
  const phone = $derived(W > 0 && W < 700), side = $derived(phone || page === 'members' ? 0 : 264), IW = $derived(W - side), pad = $derived(phone ? 20 : Math.max(40, (IW - 800) / 2)), Y = $derived(phone ? 292 : 318);

  // 行
  const MODES = ['手动', '接受编辑', '计划', '自动', '绕过权限'].map((label, value) => ({ value, label })), LV = ['关闭', '仅查看', '可操作'], MANY = Array.from({ length: 30 }, (_, i) => ({ value: i + 1, label: `第 ${i + 1} 项` }));
  let v = $state({ sw: true, mode: 3, lv: '仅查看', keep: 7, vol: 60, branch: 'claude/', port: '8787', note: '回答使用中文。\n先说结论，再说依据。', think: 'mid', ids: ['claude', 'codex', 'studio'], wall: 'a', nap: 30, many: 3 }), ask = $state({}), picked = $state({ b: true }), adv = $state(false), doing = $state(false), wst = $state('');
  const WRITE = [['saving', '保存中（超过 0.4 秒才出字）'], ['waiting', '超过 30 秒没有结果'], ['rejected', '被拒'], ['reverted', '重读后确认没生效'], ['unverified', '结果不明'], ['unsaved', '断线时留着的字'], ['unread', '搜索结果里读取失败'], ['outdated', '搜索结果里只有旧数据'], ['restart', '重启后生效']];
  const RESTART = { q: '重新启动服务器？', t: '所有设备将断开约 20 秒，之后自动重新连接。', opts: [{ t: '对话结束后', d: '等待进行中的 3 轮对话', yes: '重新启动' }, { t: '立即', d: '中断 3 轮对话，重启后自动恢复', yes: '重新启动' }], fn: () => {} };
  const OFF = { q: '停用或移除「备用」？', opts: [{ t: '停用', d: '保留登录，可随时启用', yes: '停用' }, { t: '移除', d: '删除登录信息，需重新登录才能添加', yes: '移除', red: true }], fn: () => {} };
  const port = (s) => (/^\d+$/.test(s) && +s >= 1 && +s <= 65535 ? '' : '端口需在 1 到 65535 之间');
  $effect(() => { if (q.get('pop') === 'ask') untrack(() => (ask = { boot: RESTART })); });

  // 弹层
  let pop = $state(['form', 'link'].includes(q.get('pop')) ? q.get('pop') : null), form = $state({ name: '松间', login: 'river', taken: true, mem: 2 }), copied = $state(false), dirty = $state(q.has('dirty') ? 3 : 0), sst = $state(''), notice = $state(true), fail = $state(q.has('fail')), s = $state('');
  // 图
  const ACC = [{ id: 'spare', name: '备用', st: 'waiting', w: 5, h5: 1, wk: .7 }, { id: 'personal', name: '个人', st: 'running', w: 20, h5: .34, wk: .74 }, { id: 'studio', name: '工作室', st: 'running', w: 20, h5: .78, wk: .57 }, { id: 'team', name: '团队', st: 'asleep', w: 5, h5: .12, wk: .92 }, { id: 'old', name: '旧账号', st: 'error', w: 5, h5: 0, wk: 0 }];
  // 根页 n=states：还没读到、没登录、没装、份数很多、不知道几份
  const FAN_ST = $derived([{ ...FAN[0], loading: true }, { ...FAN[1], long: null, short: null, st: 'stopped', note: '未登录', tone: 'warn' }, { ...FAN[2], long: null, short: null, st: 'invited', note: '未安装' }, { ...FAN[3], long: null, short: null, note: '' }, FAN[4]]);
  // 根页 n=tight：窄屏上最挤的一排字，words=en 看英文
  const FAN_LOW = [{ id: 'claude', name: 'Claude Code', long: .05, short: .18 }, { id: 'codex', name: 'Codex', long: .96, short: .8 }, { id: 'agy', name: 'Antigravity', long: .7, short: 0 }];
  let acc = $state(ACC.map((a) => ({ ...a, st: a.st === 'waiting' ? 'asleep' : a.st }))), runs = $state([{ id: 'r1', agent: 'claude', s: 134, title: '整理十二月发布说明' }, { id: 'r2', agent: 'codex', s: 761, title: '修复返回手势' }, { id: 'r3', agent: 'agy', s: 2318, title: '核对备份恢复流程' }]), br = $state();
  const anote = $derived([acc[0].h5 >= 1 && { id: 'spare', name: '备用', sev: 'warning', short: '16:40 恢复', act: '立即解除' }, acc[4].st === 'error' && { id: 'old', name: '旧账号', sev: 'critical', short: '登录已失效', act: '重新登录' }].filter(Boolean));
  const fixAcc = (id) => { const a = acc.find((x) => x.id === id); a.st = 'asleep'; if (id === 'spare') a.h5 = .96; };
  const RES = [{ id: 'mem', name: '内存', used: 9.1, cap: 24, unit: 'GB', stone: 2 }, { id: 'cpu', name: '处理器', used: 6.2, cap: 20, unit: '核', stone: 2 }, { id: 'sto', name: '存储', used: 472, cap: 640, unit: 'GB', stone: 80 }];
  // 账号页 n=four 两组四项、n=one 只有一项、n=low 快用完、n=odd 不设限与没有数
  const G = (id, label, left, note, more) => ({ id, label, left, note, ...more }), GAUGE = { three: [G('w', '本周', .82, '周四 09:00 重置', { role: 'long' }), G('h', '5 小时', .86, '16:40 重置', { role: 'short' }), G('f', 'Fable', 1, '')], one: [G('w', '本周', .33, '周四 09:00 重置', { role: 'long' })],
    four: [G('a', '本周', .64, '周四 09:00 重置', { group: 'Gemini', role: 'long' }), G('b', '5 小时', .94, '16:40 重置', { group: 'Gemini', role: 'short' }), G('c', '本周', .92, '最早 周五 09:00 重置', { group: 'Claude / GPT' }), G('d', '5 小时', 1, '', { group: 'Claude / GPT' })],
    low: [G('w', '本周', .29, '周四 09:00 重置', { role: 'long' }), G('h', '5 小时', .04, '12 分钟后重置', { role: 'short', low: true }), G('f', 'Fable', 0, '周四 09:00 重置', { low: true })], odd: [G('w', '本周', .54, '周四 09:00 重置', { role: 'long' }), G('h', '5 小时', 1, '', { role: 'short', word: '不限' }), G('f', 'Fable', null, 'Pro 无此额度')] };
  const FAN = [{ id: 'claude', name: 'Claude Code', long: .95, short: 1 }, { id: 'codex', name: 'Codex', long: .33, short: 1 }, { id: 'agy', name: 'Antigravity', long: .82, short: .6 }, { id: 'dimensio', name: 'dimensio', long: 1, short: 1, note: '58 个模型' }, { id: 'studio', name: 'Media Studio', long: 1, short: 1, note: '42 个模型' }];
  const gap = (...a) => new Set(a);
  let lines = $state.raw([{ id: 'home', host: 'home.example.com:28443', ms: 22, gaps: gap(7, 8, 36) }, { id: 'hk', host: 'hk.example.com', ms: 392, gaps: gap(4) }, { id: 'cf', host: 'bridge.example.com', ms: 851, gaps: gap(15, 16, 31) }, { id: 'lan', host: '192.168.1.20:8787', ms: 3, lan: true, gaps: gap() }]), active = $state('home'), lhot = $state(null), rhot = $state(null), aopen = $state(null);
  const cut = () => { lines = lines.map((l) => (l.id === 'home' ? { ...l, down: !l.down } : l)); active = active === 'home' ? 'hk' : 'home'; };
  const fresh = () => { lines = lines.map((l) => ({ ...l, gaps: new Set(), blank: l.lan ? undefined : new Set(Array.from({ length: 39 }, (_, i) => i)) })); };
  const read = q.get('read'), hms = (s) => (s < 3600 ? Math.floor(s / 60) + ' 分钟' : (s / 3600).toFixed(1) + ' 小时');
  // 假的外壳：记着开了几层
  let depth = 0; const mark = (d) => { depth += d; document.documentElement.dataset.layers = depth; }, shell = q.has('layer') ? () => { mark(1); let on = true; return () => { if (on) mark(-1); on = false; }; } : null;
</script>

{#snippet rows()}
  <Page title="行" subs={['每一种行', '每一种状态']} {pad} docked={phone}><div class="lk-flow">
    {#if notice}<Notice text="2 项更改在重启后生效" act="重新启动" onact={() => (ask = { boot: ask.boot ? null : RESTART })} ask={ask.boot} onask={() => (ask = {})} />{/if}
    <Section title="行的种类">
      <ToggleRow label="开关" on={v.sw} onchange={(x) => (v.sw = x)} />
      <ChoiceRow label="选择" options={MODES} value={v.mode} onchange={(x) => (v.mode = x)} onpick={() => (pick = 'mode')} />
      <ChoiceRow label="选项很多" as="menu" options={MANY} value={v.many} onchange={(x) => (v.many = x)} />
      <ChoiceRow label="选择，三个以内的短选项" options={LV} value={v.lv} onchange={(x) => (v.lv = x)} />
      <NumberRow label="数值" value={v.keep} min={1} max={30} unit="份" onchange={(x) => (v.keep = x)} />
      <NumberRow label="数值，0 有意义" value={v.nap} min={0} max={120} step={10} unit="分钟" empty="关闭" onchange={(x) => (v.nap = x)} />
      <NumberRow label="数值，范围较大" slider value={v.vol} min={0} max={100} unit="%" onchange={(x) => (v.vol = x)} />
      <TextRow label="输入" value={v.branch} width={120} onchange={(x) => (v.branch = x)} />
      <TextRow label="端口" value={v.port} width={80} mode="numeric" check={port} onchange={(x) => (v.port = x)} />
      <TextRow label="多行输入" value={v.note} lines={3} onchange={(x) => (v.note = x)} />
      <ActionRow label="动作" value="今天 05:30" acts={[{ text: '立即备份', busy: doing, busyText: '正在备份…', done: '已备份', onclick: () => { doing = true; setTimeout(() => (doing = false), 900); } }]} />
      <Row label="跳转" value="已设 9 项" chev="go" onclick={() => {}} />
      <Row label="状态" value="运行中" tone="ok" /><Row label="状态，附路径" value="7.1.2" tone="ok" sub="C:\Tools\ffmpeg\bin\ffmpeg.exe" /><Row label="状态，需要处理" value="未找到" tone="warn" />
      <Row icon="phone" label="书房的手机" tag="此设备" sub="Android 16　App 12.7.1" value="在线" chev="go" onclick={() => {}} />
      <Row icon="laptop" label="办公室电脑" sub="Windows 11　客户端 12.6.0" value="12-19 18:22" chev="go" off onclick={() => {}} />
      <Row label="由环境变量接管" value="0.0.0.0" lock="由环境变量 BRIDGE_HOST 设定" />
      <ChoiceRow label="带说明的单选" as="list" value={v.think} onchange={(x) => (v.think = x)} options={[{ value: 'low', label: '低', desc: '响应快，额度消耗少' }, { value: 'mid', label: '中', desc: '适合多数任务' }, { value: 'high', label: '高', desc: '用时长，适合疑难问题' }]} />
    </Section>
    <Section title="写入">
      <div class="gl">{#each ['waiting', 'rejected', 'unverified'] as st (st)}<Said state={st} error={st === 'rejected' ? '没有权限' : ''} onretry={() => {}} onrecheck={() => {}} />{/each}</div>
      {#each WRITE as [st, label] (st)}<ToggleRow {label} on state={st} onretry={() => {}} onrecheck={() => {}} />{/each}
      <ChoiceRow label="选择，保存中" options={MODES} value={1} state="saving" /><ChoiceRow label="分段，保存中" options={LV} value="仅查看" state="saving" />
      <ChoiceRow label="被拒，平台给了原因" options={MODES} value={3} state="rejected" error="整机内存不足" onretry={() => {}} />
      <TextRow label="输入不合格" value="99999" width={80} bad="端口需在 1 到 65535 之间" /><TextRow label="整表里改过的一格" value="150" was="100" width={76} unit="轮" form />
      <ChoiceRow label="与默认值不同" options={MODES.slice(0, 3)} as="menu" value={2} onreset={() => {}} />
      <Row label="两边都改了" value="4 GB" onclick={() => (ask = { cf: ask.cf ? null : conflictAsk({ label: '内存配额', mine: '6 GB', theirs: '4 GB' }) })} ask={ask.cf} onask={() => (ask = {})} />
    </Section>
    <Section title="读取">
      <ChoiceRow label="正在加载" options={MODES} value={1} loading /><ToggleRow label="读取失败，保留旧数据" on stale /><ChoiceRow label="读取失败，保留旧数据" options={MODES} value={3} stale />
      <Row label="绕过权限模式" path="Claude Code › 新对话的默认值" onpath={() => {}} find="权限" value="自动" chev="pick" onclick={() => {}} /><Row label="直达高亮的一行" value="—" flash /><Empty text="暂无端口转发" />
    </Section>
    <Section title="高级" fold bind:open={adv}><NumberRow label="进程数上限" value={256} min={64} max={2048} next={(x, d) => (d > 0 ? x * 2 : x / 2)} /><ChoiceRow label="折起来的里面也能展开" options={MODES} value={0} as="menu" /></Section>
    <Section><Row label="停用或移除" danger onclick={() => (ask = { off: ask.off ? null : OFF })} ask={ask.off} onask={() => (ask = {})} /></Section>
  </div></Page>
{/snippet}

{#snippet controls()}
  <Page title="控件" {pad}><div class="lk-flow nosub">
    <Section title="按钮"><div class="gl"><Act>行内动作</Act><Act busy>正在备份…</Act><Act disabled>不可用</Act><Btn kind="main">保存</Btn><Btn kind="main" busy>正在保存…</Btn><Btn kind="danger">移除</Btn><Btn kind="quiet">取消</Btn><Btn>淡底</Btn><Btn kind="main" disabled>不可用</Btn></div>
      <div class="gl"><Fab icon="search" label="搜索" /><Fab icon="qr" text="添加设备" /><Fab icon="plus" text="邀请成员" primary /><FabPair items={[{ id: 'a', icon: 'server', label: '整机' }, { id: 'b', icon: 'log', label: '操作记录' }]} /><Back title="服务器" /><Back title="服务器" show /></div></Section>
    <Section title="选择"><div class="gl"><Switch on /><Switch /><Switch on state="saving" /><Switch on state="unverified" /><Seg options={LV} value={v.lv} label="权限" onchange={(x) => (v.lv = x)} /><Seg options={LV} value="仅查看" state="saving" /><Stepper value={v.keep} min={1} max={30} unit="份" onchange={(x) => (v.keep = x)} /><Slider value={v.vol} unit="%" label="音量" onchange={(x) => (v.vol = x)} /></div>
      <div class="gl"><Meter p={.3} on /><Meter p={.93} hot on /></div></Section>
    <Section title="可用分页"><Agents value={v.ids} onchange={(x) => (v.ids = x)} label="可用分页" /></Section>
    <Section title="带图的选择"><Cards label="壁纸" value={v.wall} onchange={(x) => (v.wall = x)} options={[{ value: 'a', label: '月尘' }, { value: 'b', label: '山脊' }, { value: 'c', label: '流体' }]} /><Row label="换次序">{#snippet trail()}<Order label="换次序" first />{/snippet}</Row>
      {#each [['a', '没选'], ['b', '选了'], ['c', '其中几样']] as [k, name] (k)}<Row label={name} role="checkbox" checked={picked[k]} onclick={() => (picked[k] = !picked[k])}>{#snippet lead()}<Check plain on={picked[k]} mixed={k === 'c'} />{/snippet}</Row>{/each}</Section>
    <Section title="不在行里的选择"><div class="gl"><Pick start label="权限模式" options={MODES} value={v.mode} onchange={(x) => (v.mode = x)} /><Pick label="权限模式，保存中" options={MODES} value={1} state="saving" /><Pick label="权限模式，不可用" options={MODES} value={2} disabled /></div></Section>
    <Section title="选择页（触屏）"><PickList label="权限模式" options={MODES} value={v.mode} onchange={(x) => (v.mode = x)} onreset={() => (v.mode = 0)} /></Section>
    <Section title="展开的一行"><LineForm label="线路地址" placeholder="例如：net.example.com" yes="检测并添加" check={(x) => (x.includes('.') ? '' : '地址格式有误，应为域名或 IP，可带端口')}><Seg options={['直连', '隧道', '中转']} value="直连" /></LineForm></Section>
    <Section title="表">
      <TableRow head cols="minmax(0,1fr) 90px 90px"><span>成员</span><span>今日轮次</span><span>权限</span></TableRow>
      <TableRow cols="minmax(0,1fr) 90px 90px" open={ask.tr} onclick={() => (ask = { tr: !ask.tr })}><Name name="溪流" sub="river" /><Amount used={34} all={100} /><span class="lk-qy">普通</span>{#snippet detail()}<Act>编辑</Act><Act>停用</Act>{/snippet}</TableRow>
      <TableRow cols="minmax(0,1fr) 90px 90px" off onclick={() => {}}><Name name="晚风" sub="dusk" /><Amount /><span class="lk-qy">已停用</span></TableRow></Section>
    <Section title="目录与搜索"><div class="gl"><Toc items={[{ id: 'a', label: '服务器' }, { id: 'b', label: '备份' }, { id: 'c', label: '高级' }]} value="b" /><Search bind:value={s} placeholder="搜索成员" /></div></Section>
  </div></Page>
{/snippet}

{#snippet layers()}
  <Page title="弹层与提示" {pad} docked={phone}><div class="lk-flow nosub">
    <Section title="弹层"><Row label="表单，用户名重复" chev="go" onclick={() => (pop = 'form')} /><Row label="一次性链接" chev="go" onclick={() => (pop = 'link')} /><Row label="确认，单选做法" chev="go" onclick={() => (ask = { off: ask.off ? null : OFF })} ask={ask.off} onask={() => (ask = {})} /></Section>
    <Section title="提示"><ToggleRow label="读取失败" on={fail} onchange={(x) => (fail = x)} /><ToggleRow label="未保存的更改" on={dirty > 0} onchange={(x) => (dirty = x ? 3 : 0)} /><ToggleRow label="横条" on={notice} onchange={(x) => (notice = x)} />{#if notice}<Notice text="3 项更改在重启后生效" act="重新启动" busy={doing} busyText="等待 3 轮对话结束…" onact={() => (doing = true)} />{/if}</Section>
    <Section title="待处理（手机）"><Todo items={[...anote, { id: 'x', name: '远山', sev: 'info', short: '已到期', act: '续期一年' }, { id: 'y', name: '青山', sev: 'warning', short: '内存 93%', act: '提高配额', busy: true }, { id: 'z', name: '浅滩', sev: 'warning', short: '反复重启', act: '查看' }]} /></Section>
    <Section title="整页是空的"><Empty title="暂无成员" text="可分配 24 GB 内存、20 核处理器" act="邀请成员" /></Section>
  </div></Page>
  <Float at={phone ? 'tl' : 'tr'}>{#if fail}<Alert at="13:52" onretry={() => (fail = false)} />{/if}</Float>
  <Float at="save"><SaveBar n={dirty} state={sst} onsave={() => { sst = 'saving'; setTimeout(() => { sst = ''; dirty = 0; }, 900); }} onrevert={() => (dirty = 0)} /></Float>
  <Pop what={pop} label={pop === 'form' ? '邀请成员' : '邀请链接'} onclose={() => (pop = null)}>{#snippet children(k)}
    {#if k === 'form'}<form class="lk-sheet" onsubmit={(e) => { e.preventDefault(); form.taken = form.login === 'river'; if (!form.taken) pop = 'link'; }}><h2 class="lk-h2">邀请成员</h2><Field label="显示名" bind:value={form.name} placeholder="例如：松间" focus /><Field label="用户名" bind:value={form.login} bad={form.taken ? '用户名已被使用' : ''} oninput={() => (form.taken = false)} /><div class="lk-fr"><span>内存配额</span><Stepper value={form.mem} min={1} max={10} unit="GB" onchange={(x) => (form.mem = x)} /></div>
      <Foot why={form.taken ? '用户名已被使用' : ''}><Btn kind="quiet" onclick={() => (pop = null)}>取消</Btn><Btn kind="main" type="submit" disabled={!form.name}>创建邀请</Btn></Foot></form>
    {:else}<LinkCard title="松间的邀请链接" url="portal.example.com/#activate=7f3kQ2wZ9xLm4tVb" until="12-24 14:02" {copied} oncopy={() => (copied = true)} onclose={() => (pop = null)} />{/if}{/snippet}</Pop>
{/snippet}

{#snippet shapes()}
  {@const k = phone ? 1 : 0}{@const c = phone ? 3 : 6}{@const cell = (IW - pad * 2) / c}{@const r = phone ? 42 : 52}
  <Page title="图形" {pad}><div class="lk-flow nosub wide">
    <Section title="十二种状态"><svg class="lk-draw" style="position:static" width={IW - pad * 2} height={Math.ceil(12 / c) * (r * 2 + 62)} role="img" aria-label="十二种状态">{#each Object.keys(STATE) as st, i (st)}{@const x = cell * (i % c + .5)}{@const y = r + 26 + Math.floor(i / c) * (r * 2 + 62)}<Arch cx={x} {y} R={r} T={[8, 6][k]} n={7} u={st === 'running' ? .72 : 0} {...drawn(st, { phone })} />{#if st === 'running'}<text {x} y={y - reading(r, phone).up} class="lk-pc" text-anchor="middle" font-size={reading(r, phone).size}>72%</text>{/if}<path d="M{x - cell / 2} {y}H{x + cell / 2}" class="lk-wl" class:nul={STATE[st].lost} /><text {x} y={y + r + 20} text-anchor="middle">{stateText(st)}</text>{/each}</svg></Section>
    <Section title="同一孔，占用从 0 到满"><svg class="lk-draw" style="position:static" width={IW - pad * 2} height={r * 2 + 20} role="img" aria-label="占用">{#each [0, .15, .5, .9, 1, .4].slice(0, c === 3 ? 3 : 6) as u, i (u)}<Arch cx={cell * (i + .5)} y={r + 8} R={i === 5 ? cell / 2 - 6 : r} rise={i === 5 ? r : undefined} T={8} n={i === 5 ? 9.5 : 7} {u} hot={u >= .9} keep />{/each}<path d="M0 {r + 8}H{IW}" class="lk-wl" /></svg></Section>
    <Section title="名单里的小拱"><div class="gl">{#each [...Object.keys(STATE), 'rest'] as st (st)}<Glyph {st} u={.64} />{/each}</div><div class="gl">{#each [...Object.keys(STATE), 'rest'] as st (st)}<Glyph {st} chip s={20} />{/each}</div></Section>
    <Section title="记号与品牌标"><div class="gl"><Key /><Key k="err" /><Key k="ink" />{#each Object.keys(NAMES) as id (id)}<Mark {id} s={30} />{/each}{#each Object.keys(NAMES) as id (id)}<Mark {id} s={20} mono />{/each}<Brand text="平台管理台" /></div></Section>
    <Section title="通断与月门"><Strip bad={{ 7: 'err', 8: 'err', 36: 'warn' }} label="近 24 小时可用 93.8%" /><div class="gl">{#each [0, 1, 2] as i (i)}<Rings radii={[.41, .86, .97]} at={i} on={i === 0} down={i === 2} />{/each}<Roll v={v.vol} /><Act onclick={() => (v.vol = v.vol === 60 ? 1024 : 60)}>换一个数</Act></div></Section>
    <Section title="水里的主动作"><div style="height:70px;display:grid;place-items:center;background:var(--lk-water)"><div style="position:relative"><Pill on={v.sw} label="启动实例" onclick={() => (v.sw = false)} /></div></div><ToggleRow label="有动作可做" on={v.sw} onchange={(x) => (v.sw = x)} /></Section>
  </div></Page>
{/snippet}

<Look bind:width={W} layer={shell} touch={q.has('touch') ? true : undefined}>
  {#if side}<nav class="lk-side"><div class="lk-scroll"><section><h2 class="lk-h2">陈列</h2>{#each PAGES as [id, label] (id)}<NavRow side {label} icon="orb" on={page === id} tone={id === 'layers' ? 'warn' : ''} onclick={() => go(id)} />{/each}</section></div><div class="lk-sh"><button type="button" class="lk-shome" onclick={flip}>控件陈列</button><Search side bind:value={s} /></div></nav>{/if}
  <main style="position:absolute;top:0;right:0;bottom:0;left:{side}px;overflow:clip">
    {#if W}{#key page}
      {#if pick}<Page title="选择" {pad}><div class="lk-flow nosub"><PickList label="选择" options={MODES} value={v.mode} onchange={(x) => (v.mode = x)} /></div></Page><Float at="tl"><Back onclick={() => (pick = null)} /></Float>
      {:else if page === 'rows'}{@render rows()}{:else if page === 'controls'}{@render controls()}{:else if page === 'layers'}{@render layers()}{:else if page === 'shapes'}{@render shapes()}
      {:else if page === 'members'}<Members W={IW} {q} />
      {:else if page === 'accounts'}<Page title="Claude Code" mark="claude" subs={['3 项进行中', '2.1.319']} y={Y} fit={800}>{#snippet trail()}<Switch on label="启用 Claude Code" onchange={() => {}} />{/snippet}
        <Quota cols={GAUGE[q.get('n')] ?? GAUGE.three} stale={read === 'stale'} />{#if anote.length}<div style="padding:0 {phone ? 20 : pad}px 20px"><Todo items={anote} onact={fixAcc} /></div>{/if}
        <div class="lk-flow after wide"><Section title="账号明细"><UsageRow head name="账号" status="状态" uses={[{ id: 'h5', label: '5 小时' }, { id: 'wk', label: '本周' }]} />
          {#each acc as a (a.id)}{@const bad = a.st === 'error'}{@const n = anote.find((x) => x.id === a.id)}<UsageRow name={a.name} plan={a.w > 5 ? 'Max 20x' : 'Pro 5x'} rest status={n?.short ?? (a.st === 'running' ? '使用中' : '可用')} tone={bad ? 'err' : n ? 'warn' : ''} uses={[{ id: 'h5', label: '5 小时', p: bad ? null : 1 - a.h5, note: '16:40 重置' }, { id: 'wk', label: '本周', p: bad ? null : 1 - a.wk, note: '周四 09:00 重置' }]} open={aopen === a.id} onclick={() => { aopen = aopen === a.id ? null : a.id; ask = {}; }} ask={ask[a.id]} onask={() => (ask = {})}>{#snippet detail()}{#if n}<Act onclick={() => fixAcc(a.id)}>{n.act}</Act>{/if}<Act onclick={() => (ask = { [a.id]: ask[a.id] ? null : OFF })}>停用或移除</Act>{/snippet}</UsageRow>{/each}</Section></div></Page>
      {:else if page === 'overview'}<Page title="概况" subs={['运行中', '6 天 4 小时', '12.7.1']} y={Y} fit={800}><Bridge bind:this={br} names="under" cap={null} items={RES.map((r) => ({ id: r.id, name: r.name, st: 'running', w: 1, n: r.cap / r.stone, u: q.has('zero') && r.id !== 'mem' ? (r.id === 'cpu' ? 0 : null) : r.used / r.cap, foot: `${r.used} / ${r.cap} ${r.unit}` }))} riders={runs.map((r) => ({ ...r, at: along(r.s) }))} bind:hotRider={rhot} stale={read === 'stale'} loading={read === 'load'} label="服务器资源" />
        <div class="lk-flow after wide"><Section title="进行中" note="{runs.length} 项">{#each runs as r (r.id)}<Row mark={r.agent} label={r.title} who="书房的电脑" value={hms(r.s)} hov={rhot === r.id} onhover={(on) => (rhot = on ? r.id : null)} />{/each}</Section><div class="gl"><Act onclick={() => br.enter()}>重播进场</Act><Act onclick={() => (runs = runs.length > 2 ? runs.slice(0, 2) : [...runs, { id: 'n' + Date.now(), agent: 'agy', s: 90, title: '翻译设置页文案' }])}>换一轮对话</Act></div></div></Page>
      {:else if page === 'root'}<Page title="Bridge" subs={['运行中', '6 天 4 小时', '12.7.1']} y={phone ? 372 : Y} fit={800}><Fan bind:this={br} items={q.get('n') === 'states' ? FAN_ST : q.get('n') === 'low' ? FAN_LOW : q.get('n') === 'one' ? FAN.slice(0, 1) : q.get('n') === 'small' ? FAN.slice(0, 2) : FAN} stale={q.get('read') === 'stale'} pad={phone ? 16 : undefined} onopen={(id) => { (window.__fan ??= []).push(id); br.enter(); }} /></Page>
      {:else}<Page title="网络" y={Y} fit={800}><Lines bind:this={br} {lines} {active} bind:hot={lhot} onpick={(id) => (active = id)} /><div class="lk-flow after wide"><div class="gl"><Act onclick={cut}>{active === 'home' ? '断开当前线路' : '恢复'}</Act><Act onclick={fresh}>服务器刚启动</Act><Act onclick={() => br.enter()}>重播进场</Act></div>{#each lines as l, i (l.id)}<TableRow two cols="30px minmax(0,1fr) 192px 62px" narrow="32px minmax(0,1fr) 62px" hov={lhot === l.id} onhover={(x) => (lhot = x ? l.id : null)} onclick={() => (active = l.id)}><Rings radii={lines.map((x) => circles(lines, phone).get(x.id).share)} at={i} on={active === l.id} down={l.down} /><Name name={l.host} /><span class="lk-wide"><Strip bad={Object.fromEntries([...[...l.gaps].map((g) => [g, 'err']), ...[...(l.blank ?? [])].map((g) => [g, 'none'])])} label="近 24 小时" /></span><Amount used={l.down ? '—' : l.ms} unit="ms" /></TableRow>{/each}</div></Page>{/if}
    {/key}{/if}
  </main>
  {#if phone && !pick && !q.has('bare')}<Float at="tr"><FabPair items={[{ id: 'nav', icon: 'log', label: '陈列目录', onclick: () => (nav = true) }, { id: 'th', icon: 'appearance', label: '明暗', onclick: flip }]} /></Float>{/if}
  <Pop what={nav || null} label="陈列目录" onclose={() => (nav = false)}>{#snippet children()}<div class="lk-sheet"><h2 class="lk-h2">陈列</h2>{#each PAGES as [id, label] (id)}<button type="button" class="lk-mrow" onclick={() => { nav = false; go(id); }}>{label}</button>{/each}</div>{/snippet}</Pop>
</Look>

<style>
  .gl { display: flex; flex-wrap: wrap; align-items: center; gap: 14px 22px; padding: 12px 0; }
</style>
