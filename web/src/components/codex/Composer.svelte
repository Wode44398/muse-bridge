<script>
  // Codex 输入栏（整块 .comp-dock）：托盘、附件、正文、底栏（+、计划药丸、按键提示、模型、发送键），
  // 上沿叠着状态 / 出错 / 稍后发送的消息和吉祥物；轮到你决定时整块原地变成审批 / 提问面板。
  //
  // 语音消息：型号收音频时，空着的发送键那一格是语音键（四根竖条）。
  //   只有按住才录：按满了开始，输入框的位置上铺开波形（VoiceStrip），「+」转成「×」，这颗键变成发送键
  //   松开 = 发出；往左拖过线再松开 = 取消；Esc 也取消
  //   点一下（没按满）不录：键弹回去，上方冒一句「按住说话」。录得不足半秒的也不发，同一个位置提示「录音太短」
  //   发出去的是录音本身：作为一条 kind:'voice' 的附件跟这一轮走（服务端写成 Codex 的 localAudio 输入），不转文字
  //
  // 和页面的约定（CodexPage 负责另一半）：
  //   cx-launch  首页发第一句前，在 .cx 根上发 { detail:{ from: 发送键的矩形 } }：页面让标志本体收成思考小球、落到这一轮的前沿
  //   你的话 / 插的话不从输入框飞过去：对话里那条新消息在自己的位置上原地升起（Turn、LogRow 自己演）
  //   附件       页面级拖放（工作空间文件、整页接住的系统文件）往 lib/codex/composer/atts.svelte.js 里塞
  //   协作       项目在协作空间里时托盘上有协作芯片；它点开的卡（components/collab/inpage/CollabPop）挂在 .comp-wrap 上
  //              （相对定位、不裁切；托盘自成一层、审批时淡掉，不挂在那里）。开合同别的弹层（cxPop 的 'collab'），进审批态时收掉
  import {
    mouseRefOver, mouseRefDrop, quoteRef, endAnyMouseDrag, endCxMouseDrag,
    dtHasCxProj, rawCxProjDrag, canRefCxFolder, refCxFolder,
  } from '../../lib/codex/chrome/sideDnd.svelte.js';
  import { tick, untrack, onMount } from 'svelte';
  import { t } from '../../lib/i18n.js';
  import Icon from './Icon.svelte';
  import Tray from './Tray.svelte';
  import SendKey from './SendKey.svelte';
  import VoiceStrip from './VoiceStrip.svelte';
  import { createRecorder, voiceErrorMessage } from '../../lib/codex/voice/recorder.js';
  import { MIN_MS } from '../../lib/codex/voice/level.js';
  import { haptic } from '../../lib/codex/feedback.js';
  import AskPanel from './AskPanel.svelte';
  import QueueStack from './QueueStack.svelte';
  import ComposerAtts from './ComposerAtts.svelte';
  import MemoryMenu from './MemoryMenu.svelte';
  import SlashMenu from './SlashMenu.svelte';
  import PlusMenu from './PlusMenu.svelte';
  import Pet from './Pet.svelte';
  import CollabPop from '../collab/inpage/CollabPop.svelte';
  import { spaceOf } from '../../lib/collab/pages.svelte.js';
  import { ui } from '../../lib/state.svelte.js';
  import { noAccountView } from '../../lib/noAccount.js';
  import { canOpenSettingsFromChat, openSettingsFromChat } from '../../lib/settingsNav.svelte.js';
  import {
    codex, current, send, sendVoice, stop, steer, enqueue, answerAsk, findModel, effortLabel, speedOf, powerOf, projectOf,
    newThread, forkThread, compactThread, errText, isAdmin, prewarm, openThread, refreshSessions,
  } from '../../lib/codex/store.svelte.js';
  import { codexApi } from '../../lib/codex/api.js';
  import { codexPrefs } from '../../lib/codex/prefs.svelte.js';
  import { createPrediction } from '../../lib/codex/composer/prediction.svelte.js';
  import { cxPop, togglePop, openPop, closePop } from '../../lib/codex/ui.svelte.js';
  import { anim, EASE, reduced, roll } from '../../lib/codex/motion.js';
  import { chipMarquee } from '../../lib/chipMarquee.js';
  import { speedSvg } from '../../lib/speedTier.js';
  import { draft, addFiles, readyAtts, uploading, whenUploaded, clearAtts, removeAtt, addAttachments, sendShape, registerComposer } from '../../lib/codex/composer/atts.svelte.js';
  import { sendState, keyAction, placeholderKind, slashMatches, bangCommand } from '../../lib/codex/composer/logic.js';
  import { riseIn, lineOut } from '../../lib/codex/composer/fx.js';


  /* ---------------- 环境 ---------------- */
  // 主指针是不是手指（软键盘上回车是换行、发送靠键）。跟着媒体查询走：平板接上 / 拔掉键盘鼠标时会变
  const coarseMq = typeof matchMedia !== 'undefined' ? matchMedia('(pointer: coarse)') : null;
  let touch = $state(!!coarseMq?.matches);
  $effect(() => {
    if (!coarseMq) return;
    const on = () => { touch = coarseMq.matches; };
    coarseMq.addEventListener('change', on);
    return () => coarseMq.removeEventListener('change', on);
  });
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');
  const modKey = isMac ? '⌘ ⏎' : 'Ctrl ⏎';
  let narrow = $state(false);

  let dock = $state(null);
  let wrap = $state(null);
  let comp = $state(null);
  let face = $state(null);
  let askEl = $state(null);
  let input = $state(null);
  let mbtn = $state(null);
  let nameEl = $state(null);
  let effEl = $state(null);
  let planEl = $state(null);
  let aboveEl = $state(null);
  let ring = $state(null);
  let sendKey = $state(null);
  let askPanel = $state(null);
  let collabChip = $state(null);

  /* ---------------- 状态 ---------------- */
  let text = $state('');
  let opLine = $state('');          // 斜杠命令 / !命令 正在做什么（锚在输入栏上沿，不弹通知）
  let localErr = $state('');
  let delivery = $state('step');
  let queueStack = $state(null);
  const deliveryLabel = $derived(delivery === 'interrupt' ? t('立即中断并发送') : delivery === 'queue' ? t('完成后发送') : t('择机插入'));
  let pendingSend = $state(false);  // 附件还在传：等传完自己发
  let dropHot = $state(false);
  let mode = $state('input');        // input | ask（.comp 当前显示哪一面）
  let wrapMode = $state('input');    // 托盘跟着收（收回时晚一拍再出来）
  let shownAsk = $state(null);       // 面板上画的那张卡（收起时要留着它演退场）

  const thread = $derived(current());
  const busy = $derived(!!thread.running);
  const inThread = $derived(!!codex.sessionId);
  const proj = $derived(projectOf(inThread ? thread.projectId : codex.projectId));
  const hasDraft = $derived(!!text.trim() || draft.atts.length > 0);
  const baseSt = $derived(sendState({ draft: hasDraft, busy }));

  /* ---------------- 语音 ---------------- */
  const micOk = $derived(!!findModel(codex.model)?.audio);
  let recOn = $state(false);         // 正在录
  let recVia = $state('mouse');      // 这一次是怎么按住的：touch | mouse | key（左端那句提示跟着换）
  let recArmed = $state(false);      // 按住说话时拖过了取消线
  let recPull = $state(0);           // 手往左拖了多少
  let stripOn = $state(false);       // 波形条在不在（退场演完才拿掉）
  let strip = $state(null);
  let recorder = null;
  let recSeq = 0;                    // 开麦是异步的：等权限的工夫里又取消 / 松手了，用它认出过期的那一次
  let holdEnded = null;              // 麦还没开好就松手了（true = 被打断）
  // 发送键：录着时是「发送」（松开就发）；空着、没在跑、型号收音频时是语音键
  const st = $derived(recOn ? 'ready' : baseSt === 'none' && micOk && mode === 'input' ? 'voice' : baseSt);
  const errLine = $derived(localErr || thread.error || '');
  // 没有能用的账号（成员自己没登录、服主也没提供）：引导去登录。选中的是模型中心的模型时用不着账号，不出
  const noAcct = $derived(codex.pool?.blocked && !findModel(codex.model)?.hub ? noAccountView('codex', codex.pool.blocked, canOpenSettingsFromChat ? openSettingsFromChat : null) : null);
  // 这条线程（首页上是选中的项目）所在的协作空间：不是协作空间、没开协作为 null——托盘上没有芯片，这里也不挂卡
  const collabSpace = $derived(proj ? spaceOf('codex', { id: proj.id, path: proj.path }) : null);
  const collabOpen = $derived(cxPop.id === 'collab');
  // 卡开着、这条线程却不在协作空间里了（换了线程 / 项目、空间关了）：弹层复位，免得回到协作项目时卡自己弹出来
  $effect(() => { if (collabOpen && !collabSpace) untrack(() => closePop('collab')); });
  // 卡里点了本页的线程：照常打开（还没进列表的也打得开，顺手刷新列表）
  function openOwn(id) {
    if (!id) return;
    codex.drawer = false;
    openThread(id);
    if (!codex.sessions.some((s) => s.id === id)) refreshSessions();
  }

  const latest = $derived(thread.turns.at(-1));
  let composing = $state(false);
  const prediction = createPrediction(() => {
    if (!codexPrefs.promptSuggestions || !inThread || busy || !latest?.predictable || latest.status !== 'done' ||
        thread.id !== codex.sessionId || thread.queue?.length || thread.ask || thread.error ||
        codex.view !== 'threads' || ui.screen !== 'chatgpt' || ui.settingsOpen || codex.plan ||
        text || composing || draft.atts.length || mode !== 'input' || stripOn || recOn || pendingSend || opLine) return null;
    return { sessionId: thread.id, turnId: latest.id };
  });
  const suggestion = $derived(cxPop.id ? '' : prediction.text);
  function dismissSuggestion() {
    if (latest) latest.predictable = false;
  }
  function acceptSuggestion() {
    if (!suggestion || input?.value || composing) return;
    insertText(suggestion);
    dismissSuggestion();
  }

  const placeholder = $derived.by(() => {
    const k = placeholderKind({ home: !inThread, plan: codex.plan, busy, touch: touch || narrow });
    if (k === 'busy') return t('插话，或按 {key} 稍后发送', { key: modKey });
    if (k === 'busyTouch') return t('插话，或长按发送键稍后发送');
    if (k === 'plan') return t('描述任务，Codex 将先制定计划，经你批准后执行');
    if (k === 'thread') return t('要求后续更改');
    return t('随心输入');
  });

  /* ---------------- 模型按钮：字一个个滚，宽度弹过去 ---------------- */
  const model = $derived(findModel(codex.model));
  const modelName = $derived(model?.name || codex.model || t('模型'));
  const power = $derived(powerOf(model));
  const effortName = $derived(effortLabel(power.effort));
  // 生效的速度档：Standard 不画；Fast 一枚闪电，Ultrafast 两枚错开叠在一起（lib/speedTier.js 的 speedSvg）
  const speedTier = $derived(speedOf(model));
  let lastW = 0;
  let firstRoll = true;
  $effect(() => {
    const name = modelName, eff = effortName;
    void speedTier;
    if (!mbtn || !nameEl || !effEl) return;
    untrack(() => {
      const motion = !firstRoll && !reduced();
      // 正在弹的那一下被打断：从此刻的宽度接着走
      const running = mbtn.getAnimations?.() || [];
      const w0 = running.length ? mbtn.getBoundingClientRect().width : lastW;
      running.forEach((a) => a.cancel());
      roll(nameEl, name, { align: 'left', stagger: 16, instant: !motion });
      roll(effEl, eff, { align: 'left', stagger: 16, instant: !motion });
      const w1 = mbtn.offsetWidth;
      lastW = w1;
      firstRoll = false;
      if (motion && w0 && Math.abs(w0 - w1) > 0.5) anim(mbtn, [{ width: w0 + 'px' }, { width: w1 + 'px' }], { dur: 420, ease: EASE.snap });
    });
  });

  /* ---------------- 输入框 ---------------- */
  function autosize() {
    if (!input) return;
    if (!input.value) { input.style.height = ''; return; }
    input.style.height = 'auto';
    input.style.height = Math.min(220, input.scrollHeight) + 'px';
  }
  $effect(() => { void text; autosize(); });

  function clearText() {
    text = '';
    if (input) input.value = '';
    autosize();
  }

  function insertText(s) {
    if (!input) { text += s; return; }
    const a = input.selectionStart ?? text.length, b = input.selectionEnd ?? text.length;
    text = text.slice(0, a) + s + text.slice(b);
    tick().then(() => { input.focus({ preventScroll: true }); input.selectionStart = input.selectionEnd = a + s.length; });
  }

  function focusInput() {
    if (mode !== 'input') return;
    input?.focus({ preventScroll: true });
  }

  /* ---------------- 计划模式：「+」旁边长出一颗能摘掉的药丸，占位字跟着换 ---------------- */
  let planVis = $state(untrack(() => codex.plan));
  let lastPlan = untrack(() => codex.plan);
  $effect(() => {
    const on = codex.plan;
    if (on === lastPlan) return;
    lastPlan = on;
    untrack(() => planFx(on));
  });
  async function planFx(on) {
    if (on) {
      planVis = true;
      await tick();
      if (planEl && !reduced()) {
        planEl.getAnimations().forEach((a) => a.cancel());
        const w = planEl.offsetWidth;
        anim(planEl, [{ opacity: 0, transform: 'scale(.6)', width: '0px', paddingLeft: '0px', paddingRight: '0px' }, { opacity: 1, transform: 'scale(1)', width: w + 'px' }], { dur: 380, ease: EASE.snap });
      }
    } else if (!planEl || reduced()) {
      planVis = false;
    } else {
      const a = anim(planEl, [{ opacity: 1, transform: 'none', width: planEl.offsetWidth + 'px' }, { opacity: 0, transform: 'scale(.6)', width: '0px', paddingLeft: '0px', paddingRight: '0px' }], { dur: 200, ease: EASE.in });
      a?.finished.then(() => { if (!codex.plan) planVis = false; }, () => {});
    }
    if (input && !reduced()) anim(input, [{ opacity: 0.4 }, { opacity: 1 }], { dur: 260 });
  }
  const togglePlan = () => { codex.plan = !codex.plan; };

  /* ---------------- 斜杠命令 ---------------- */
  const SLASH_TEXT = $derived({
    '/review': [t('审查改动'), t('由 Codex 审查未提交的改动')],
    '/compact': [t('压缩上下文'), t('将此前的对话汇总为摘要，释放上下文空间')],
    '/plan': [t('计划模式'), touch ? t('制定计划后再执行更改') : t('制定计划后再执行更改（Shift+Tab）')],
    '/model': [t('切换模型'), t('选择模型与推理强度')],
    '/memories': [t('此对话的记忆'), t('控制当前对话是否使用或生成记忆')],
    '/status': [t('上下文与额度'), t('上下文用量、5 小时与每周额度、当前账号')],
    '/fork': [t('从此处分叉'), t('复制此线程，并在新线程中继续')],
    '/new': [t('新线程'), t('不在项目中工作')],
  });
  const bang = $derived(isAdmin() && /^!/.test(text) ? bangCommand(text) ?? '' : null);
  const slashItems = $derived.by(() => {
    if (bang !== null) {
      return [{
        cmd: '!', bang: true, disabled: !inThread || !bang,
        name: t('在当前目录中运行命令'),
        desc: !inThread ? t('发送消息创建线程后，才可在其环境中运行命令') : bang || '',
      }];
    }
    const names = Object.fromEntries(Object.entries(SLASH_TEXT).map(([k, v]) => [k, v[0]]));
    return (slashMatches(text, { inThread, names }) || []).filter(s => !s.admin || isAdmin()).map((s) => ({ cmd: s.cmd, name: SLASH_TEXT[s.cmd][0], desc: SLASH_TEXT[s.cmd][1] }));
  });
  let slashIdx = $state(0);
  let slashSig = '';
  $effect(() => {
    const items = slashItems;
    const m = mode;
    untrack(() => {
      // 筛出来的那几条变了：高亮回到第一条
      const sig = items.map((x) => x.cmd).join(' ');
      if (sig !== slashSig) { slashSig = sig; slashIdx = 0; }
      if (items.length && m === 'input') {
        if (cxPop.id !== 'slash' && comp) openPop('slash', comp);
      } else if (cxPop.id === 'slash') closePop('slash');
    });
  });

  async function runOp(label, fn) {
    opLine = label;
    localErr = '';
    try { await fn(); } catch (e) { localErr = errText(e, t('操作失败')); } finally { if (opLine === label) opLine = ''; }
  }

  function runSlash(i) {
    const it = slashItems[i];
    if (!it || it.disabled) return;
    closePop('slash');
    const id = codex.sessionId;
    if (it.bang) { runShell(bang); return; }
    clearText();
    switch (it.cmd) {
      case '/plan': togglePlan(); break;
      case '/model': if (mbtn) openPop('picker', mbtn); break;
      case '/memories': if (comp) openPop('memories', comp); break;
      case '/status': if (ring) openPop('usage', ring); break;
      case '/new': newThread(); break;
      case '/compact': runOp(t('正在压缩上下文'), () => compactThread(id)); break;
      case '/fork': runOp(t('正在分叉'), () => forkThread(id)); break;
      case '/review': runOp(t('正在审查未提交的更改'), () => codexApi.op('review', id, { target: { type: 'uncommittedChanges' } })); break;
    }
  }

  function runShell(command) {
    if (!command || !codex.sessionId) return;
    clearText();
    const id = codex.sessionId;
    runOp(t('正在运行 {cmd}', { cmd: command.length > 48 ? command.slice(0, 47) + '…' : command }), () => codexApi.op('shell', id, { command }));
  }

  /* ---------------- 语音：开始 / 发出 / 取消 ---------------- */
  async function voiceStart(how = 'mouse') {
    if (recOn || busy || mode !== 'input') return;
    if (cxPop.id) closePop();
    localErr = '';
    const seq = ++recSeq;
    holdEnded = null;
    // 录到上限：照「松开」处理，这一条照常发出
    const r = createRecorder({ onAutoStop: () => { if (recorder === r) voiceSend(); } });
    let ok = false;
    try { ok = await r.start(); } catch (e) {
      if (seq === recSeq) localErr = voiceErrorMessage(e, t);
      return;
    }
    if (seq !== recSeq || !ok) { r.cancel(); return; }
    recorder = r;
    recVia = how;
    recArmed = false;
    recPull = 0;
    stripOn = true;
    recOn = true;
    haptic('tick');
    await tick();
    strip?.enter();
    // 麦还没开好手就松了
    if (holdEnded !== null) { const cut = holdEnded; holdEnded = null; cut ? voiceCancel() : voiceSend(); }
  }

  function voiceEnd(kind) {
    recOn = false;
    recArmed = false;
    recPull = 0;
    sendKey?.level(0);
    const s = strip;
    if (!s) { stripOn = false; return; }
    s.exit(kind).then(() => { if (!recOn) stripOn = false; });
  }

  function voiceCancel() {
    recSeq++;
    if (!recOn) return;
    recorder?.cancel();
    recorder = null;
    haptic('click');
    voiceEnd('cancel');
    if (!touch) tick().then(focusInput);
  }

  function voiceSend() {
    if (!recOn || !recorder) return;
    // 太短（刚按满就松了）：不发，在键上方说一声
    if (recorder.ms < MIN_MS) {
      voiceCancel();
      sendKey?.nudge(t('录音时间过短'));
      return;
    }
    const isNew = !codex.sessionId;
    const clip = recorder.finish();
    recorder = null;
    if (isNew) dispatch('cx-launch', { from: sendKey?.rect?.() || null });
    sendKey?.launch();
    voiceEnd('send');
    sendVoice(clip);
    if (!touch) tick().then(focusInput);
  }

  // 发送键报上来的：按满了、手挪了多少、松开
  function onHoldStart(how) { voiceStart(how); }
  function onHoldMove(dx) {
    if (!recOn) return;
    recPull = dx;
    const was = recArmed;
    recArmed = was ? dx < -54 : dx < -72;      // 过线和退回各有一条线，手抖不会来回跳
    if (recArmed !== was) haptic('tick');
  }
  function onHoldEnd(cut) {
    if (!recOn) { holdEnded = !!cut; return; }
    if (cut || recArmed) voiceCancel(); else voiceSend();
  }

  // 录着时的键盘：Esc 取消（抢在输入框自己的按键处理之前）。发出靠松开，不靠回车
  $effect(() => {
    if (!recOn) return;
    const onKeyRec = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); voiceCancel(); }
    };
    window.addEventListener('keydown', onKeyRec, true);
    return () => window.removeEventListener('keydown', onKeyRec, true);
  });

  // 录着时这一轮被别处占了（别的设备发起、审批面板弹出）或换到了不收音频的型号：收掉
  $effect(() => {
    const gone = busy || mode !== 'input' || !micOk;
    if (gone && untrack(() => recOn)) untrack(voiceCancel);
  });

  /* ---------------- 发送 / 插话 / 稍后发送 ---------------- */
  function dispatch(name, detail) {
    comp?.closest('.cx')?.dispatchEvent(new CustomEvent(name, { detail }));
  }

  async function submit(kind) {
    if (cxPop.id === 'slash') closePop('slash');
    if (pendingSend) return;
    localErr = '';
    if (!busy && bang !== null) { runShell(bang); return; }
    const owner = thread;
    const run = busy ? thread.turns.at(-1) : null;
    if (uploading()) {
      pendingSend = true;
      try { await whenUploaded(); } finally { pendingSend = false; }
      // 上传期间可能切换了会话或已开始另一轮，不能把附件送到新目标。
      if (owner !== thread || (busy && thread.turns.at(-1) !== run)) return;
    }
    const body = text.trim();
    const atts = readyAtts();
    if (atts.length !== draft.atts.length) { localErr = t('上传失败'); return; }
    if (!body && !atts.length) return;
    if (busy) {
      const choice = kind === 'queue' ? 'queue' : delivery;
      if (choice !== 'queue') sendKey?.steerFly();
      pendingSend = true;
      try {
        const ok = await enqueue(body, { attachments: sendShape(atts), delivery: choice });
        if (!ok) {
          if (owner === thread && !thread.error) localErr = t('排队失败');
          return;
        }
        // 回执到达时，用户可能已经开始写下一条。
        if (owner === thread) {
          if (text.trim() === body) clearText();
          delivery = 'step';
        }
        for (const a of atts) removeAtt(a.id);
      } finally { pendingSend = false; }
      return;
    }
    const isNew = !codex.sessionId;
    if (isNew) dispatch('cx-launch', { from: sendKey?.rect?.() || null });
    sendKey?.launch();
    const ok = send(body, { attachments: sendShape(atts) });
    if (!ok) return;
    clearText();
    clearAtts();
  }

  function restoreQueued(q) {
    text = [text, q.text].filter(Boolean).join('\n');
    addAttachments(q.attachments);
    delivery = q.delivery === 'step' ? 'step' : 'queue';
    tick().then(() => { autosize(); focusInput(); });
  }

  function onKey(e) {
    if (!cxPop.id && !e.isComposing && !e.altKey && !e.ctrlKey && !e.metaKey && thread.queue?.length) {
      if (busy && e.shiftKey && e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation();
        queueStack?.forceLast();
        return;
      }
      if (!hasDraft && !e.shiftKey && (e.key === 'ArrowUp' || e.key === 'Escape')) {
        e.preventDefault(); e.stopPropagation();
        queueStack?.recallLast();
        return;
      }
    }
    if (cxPop.id === 'slash' && slashItems.length && !e.isComposing) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = slashItems.length;
        slashIdx = (slashIdx + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
        return;
      }
      if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey)) { e.preventDefault(); runSlash(slashIdx); return; }
    }
    const a = keyAction(e, { busy, draft: hasDraft, touch, suggestion });
    if (!a) return;
    e.preventDefault();
    if (a === 'noop') return;
    if (a === 'accept') { e.stopPropagation(); acceptSuggestion(); return; }
    if (a === 'dismiss') { e.stopPropagation(); dismissSuggestion(); return; }
    if (a === 'plan') { togglePlan(); return; }
    // 键盘发的也按一下键：先收，再推出去
    sendKey ? sendKey.press(() => submit(a)) : submit(a);
  }

  function onSendKey(state) {
    if (recOn || state === 'voice') return;             // 语音键不认点按（按住才录，松开才发；点一下的提示由键自己出）
    if (state === 'busy') { stop(); return; }
    submit(state === 'steer' ? 'steer' : 'send');
  }

  /* ---------------- 粘贴 / 拖进来的文件 ---------------- */
  function onPaste(e) {
    const files = [...(e.clipboardData?.files || [])];
    if (!files.length) return;
    // 同时带字的（从网页、文档里复制）按字粘；只有文件 / 截图时才当附件
    if (e.clipboardData.getData('text/plain')) return;
    e.preventDefault();
    addFiles(files);
  }
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  // 侧栏拖来的线程、任何一家的会话（工作组块里别家的行、别的分页 / 窗口）= 引用那段对话（同 Claude 输入栏）；系统文件 = 上传成附件
  const threadDrag = (e) => mouseRefOver(e);
  // 侧栏拖来的项目 = 引用这个文件夹
  const projDrag = (e) => { const r = dtHasCxProj(e) && rawCxProjDrag(); return r && canRefCxFolder(r.path) ? r : null; };
  function onDragOver(e) {
    if (mode === 'input' && (threadDrag(e) || projDrag(e))) {
      e.preventDefault(); e.stopPropagation();
      try { e.dataTransfer.dropEffect = 'copy'; } catch {}
      dropHot = true;
      return;
    }
    if (!hasFiles(e) || mode !== 'input') return;
    e.preventDefault();
    e.stopPropagation();
    try { e.dataTransfer.dropEffect = 'copy'; } catch {}
    dropHot = true;
  }
  function onDragLeave(e) { if (!comp?.contains(e.relatedTarget)) dropHot = false; }
  function onDrop(e) {
    dropHot = false;
    const rec = mode === 'input' && threadDrag(e) ? mouseRefDrop(e) : null;
    if (rec) { e.preventDefault(); e.stopPropagation(); endAnyMouseDrag(); quoteRef(rec); return; }
    const proj = mode === 'input' ? projDrag(e) : null;
    if (proj) { e.preventDefault(); e.stopPropagation(); endCxMouseDrag(); refCxFolder({ path: proj.path, name: proj.title }); return; }
    if (!hasFiles(e) || mode !== 'input') return;
    e.preventDefault();
    e.stopPropagation();
    addFiles(e.dataTransfer.files);
    focusInput();
  }

  /* ---------------- 审批 / 提问：输入栏原地变成决定面板 ---------------- */
  let lastPicked = -1;
  let ghosts = [];

  $effect(() => {
    const a = thread.ask;
    const qid = a?.qid || '';
    untrack(() => {
      if (qid === (shownAsk?.qid || '')) { if (a) shownAsk = a; return; }
      morphAsk(a || null);
    });
  });

  function dropGhosts() {
    ghosts.forEach((g) => g.remove());
    ghosts = [];
  }

  async function morphAsk(next) {
    const picked = lastPicked;
    lastPicked = -1;
    const toAsk = !!next;
    const fromAsk = mode === 'ask';
    if (cxPop.id) closePop();
    if (!comp || !face || reduced()) {
      shownAsk = next;
      mode = wrapMode = toAsk ? 'ask' : 'input';
      if (toAsk) { await tick(); askPanel?.focusFirst?.(); }
      return;
    }
    // 先记下此刻的高度（正弹着就是弹到一半的高度），再取消还在跑的变形，从这里接着走
    const h0 = comp.offsetHeight;
    comp.getAnimations().forEach((a) => a.cancel());
    dropGhosts();
    const src = fromAsk ? askEl : face;
    const ghost = src.cloneNode(true);
    ghost.removeAttribute('id');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.inert = true;
    ghost.style.cssText = `position:absolute;left:0;right:0;top:0;pointer-events:none;${fromAsk ? 'display:block;' : ''}`;
    const ta = ghost.querySelector('textarea');
    if (ta && input) ta.value = input.value;

    shownAsk = next;
    mode = toAsk ? 'ask' : 'input';
    if (toAsk) wrapMode = 'ask';
    await tick();
    const h1 = comp.offsetHeight;
    comp.appendChild(ghost);
    ghosts.push(ghost);
    const rm = () => { ghost.remove(); ghosts = ghosts.filter((g) => g !== ghost); };

    if (toAsk) {
      anim(comp, [{ height: h0 + 'px' }, { height: h1 + 'px' }], { dur: 520, ease: EASE.soft });
      anim(ghost, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-4px) scale(.99)' }], { dur: 130, ease: EASE.in })?.finished.then(rm, rm);
      [...(askEl?.children || [])].forEach((el, i) => anim(el, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { dur: 340, delay: 90 + i * 45 }));
      setTimeout(() => { if (mode === 'ask') askPanel?.focusFirst?.(); }, 140);
      return;
    }
    // 收回：按下的那项先收再弹，其余退场；面板停一拍再收回成输入栏，正文淡回来
    ghost.querySelectorAll('.aopt').forEach((o, i) => {
      if (i === picked) anim(o, [{ transform: 'scale(.985)' }, { transform: 'scale(1.01)', offset: 0.5 }, { transform: 'scale(1)' }], { dur: 260, ease: EASE.out });
      else anim(o, [{ opacity: 1 }, { opacity: 0 }], { dur: 140, ease: EASE.in });
    });
    anim(ghost, [{ opacity: 1 }, { opacity: 0 }], { dur: 150, ease: EASE.in, delay: picked >= 0 ? 200 : 0 })?.finished.then(rm, rm);
    anim(comp, [{ height: h0 + 'px' }, { height: h0 + 'px', offset: picked >= 0 ? 0.32 : 0.12 }, { height: h1 + 'px' }], { dur: picked >= 0 ? 640 : 480, ease: EASE.soft });
    anim(face, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { dur: 300, delay: picked >= 0 ? 260 : 120 });
    setTimeout(() => { if (mode === 'input') wrapMode = 'input'; }, 300);
    if (!touch) setTimeout(focusInput, 300);
  }

  async function onAnswer(payload, idx, extra = {}) {
    const th = thread;
    lastPicked = idx;
    const e = await answerAsk(th, payload);
    if (e) { lastPicked = -1; return e; }
    // 拒绝时写了理由：拒绝之后把这句当插话送进这一轮（这一轮已经停了就当一句新话发）
    if (extra.steer) {
      if (th.running) await steer(extra.steer);
      else send(extra.steer);
    }
    return '';
  }

  /* ---------------- 上沿：排队的卡叠起来时，吉祥物蹲到最上面 ---------------- */
  let aboveH = $state(0);
  $effect(() => {
    if (!aboveEl) return;
    const ro = new ResizeObserver(() => {
      const h = aboveEl.offsetHeight;
      aboveH = h > 12 ? h - 6 : 0;
    });
    ro.observe(aboveEl);
    return () => ro.disconnect();
  });

  /* ---------------- 挂载 ---------------- */
  onMount(() => {
    const off = registerComposer({ focus: focusInput, insert: insertText });
    const root = dock?.closest('.cx') || dock?.parentElement;
    let ro = null;
    if (root && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => { narrow = root.clientWidth <= 640; });
      ro.observe(root);
    }
    return () => { off(); ro?.disconnect(); recSeq++; recorder?.cancel(); };
  });

  // 换线程 / 选了项目：出错行与操作行是之前的，清掉；桌面上光标回到输入框
  $effect(() => {
    void codex.sessionId;
    void codex.projectId;
    untrack(() => {
      localErr = '';
      opLine = '';
      delivery = 'step';
      if (recOn) voiceCancel();
      if (!touch) tick().then(focusInput);
    });
  });

  $effect(() => {
    if (!busy || !hasDraft) delivery = 'step';
  });

  function dismissErr() {
    localErr = '';
    const th = thread;
    if (th.error) th.error = '';
  }

  function onPlus(e) {
    e.stopPropagation();
    if (recOn) { voiceCancel(); return; }     // 录着时「+」转成了「×」：取消
    togglePop('plus', e.currentTarget);
  }
  function onModel(e) { e.stopPropagation(); togglePop('picker', e.currentTarget); }
  function onSlashFromPlus() {
    text = '/';
    tick().then(() => { input?.focus({ preventScroll: true }); autosize(); });
  }
</script>

<div class="comp-dock" bind:this={dock} style="--sp-snap:{EASE.snap}">
  <div class="comp-wrap" data-mode={wrapMode} bind:this={wrap}>
    <Pet host={wrap} {input} lift={aboveH} mode={wrapMode} />

    <div class="above" bind:this={aboveEl}>
      {#if opLine}
        <div class="st-line" in:riseIn={{ dy: 8 }} out:lineOut>
          <svg class="spin" viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="5.2" /></svg><span>{opLine}</span>
        </div>
      {/if}
      {#if errLine}
        <div class="st-line err" role="alert" in:riseIn={{ dy: 8 }} out:lineOut>
          <Icon name="warn" size={15} /><span class="tx sel-text">{errLine}</span>
          <button type="button" class="ibtn sm" title={t('知道了')} aria-label={t('知道了')} onclick={dismissErr}><Icon name="x" /></button>
        </div>
      {/if}
      {#if noAcct}
        <div class="st-line guide" role="status" in:riseIn={{ dy: 8 }} out:lineOut>
          <span class="tx">{noAcct.title}{#if noAcct.message}<span class="sub">{noAcct.message}</span>{/if}</span>
          {#each noAcct.acts as a (a.label)}<button type="button" class="tbtn" onclick={a.run}>{a.label}</button>{/each}
        </div>
      {/if}
      <QueueStack bind:this={queueStack} {busy} onrecall={restoreQueued} onerror={(m) => { localErr = m; }} />
    </div>

    <Tray bind:ring space={collabSpace} bind:collabChip />

    <div
      class="comp sq"
      class:drop={dropHot}
      data-mode={mode}
      data-plan={planVis ? 'on' : 'off'}
      data-rec={recOn ? recVia : undefined}
      bind:this={comp}
      ondragover={onDragOver}
      ondragleave={onDragLeave}
      ondrop={onDrop}
      role="group"
      aria-label={t('输入栏')}
    >
      <div class="comp-face" bind:this={face} inert={mode === 'ask'}>
        {#if st === 'steer'}
          <div class="delivery" role="group" aria-label={t('发送时机')} in:riseIn={{ dy: 3 }}>
            <button type="button" disabled={pendingSend} aria-pressed={delivery === 'queue'} onclick={() => delivery = 'queue'}>{t('完成后发送')}</button>
            <button type="button" disabled={pendingSend} aria-pressed={delivery === 'step'} onclick={() => delivery = 'step'}>{t('择机插入')}</button>
            <button type="button" disabled={pendingSend} aria-pressed={delivery === 'interrupt'} onclick={() => delivery = 'interrupt'}>{t('立即中断')}</button>
          </div>
        {/if}
        <ComposerAtts onremove={focusInput} />
        <div class="comp-field" class:vx={stripOn} class:predicting={!!suggestion}>
          <textarea
            bind:this={input}
            bind:value={text}
            class="comp-input"
            data-sel-composer
            rows="1"
            placeholder={suggestion ? '' : placeholder}
            oncompositionstart={() => { composing = true; }}
            oncompositionend={() => { composing = false; }}
            oninput={() => { if (latest?.predictable) dismissSuggestion(); }}
            aria-label={t('发送给 Codex 的消息')}
            enterkeyhint={touch ? 'enter' : 'send'}
            onkeydown={onKey}
            onpaste={onPaste}
            onfocus={prewarm}
            readonly={recOn}
          ></textarea>
          {#if suggestion}
            <span class="comp-input hint-copy" aria-hidden="true">{suggestion}</span>
            <button class="hint-accept" type="button" tabindex="-1" title={t('填入建议（Tab）· 收起（Esc）')}
              aria-label={t('填入建议：{text}', { text: suggestion })}
              onmousedown={(e) => e.preventDefault()} onclick={acceptSuggestion}>
              <span>{touch ? t('填入') : 'Tab'}</span>
            </button>
          {/if}
          {#if stripOn}
            <VoiceStrip bind:this={strip} {recorder} hint={recVia === 'touch' ? t('左滑取消') : recVia === 'key' ? t('Esc 取消') : t('左移取消')} armed={recArmed} pull={recPull} onlevel={(v) => sendKey?.level(v)} />
          {/if}
        </div>
        <div class="comp-bar">
          <button
            type="button"
            class="cbtn round"
            class:vx-x={recOn}
            class:vx-hot={recOn && recArmed}
            title={recOn ? t('取消录音') : t('添加文件、计划模式、命令')}
            aria-label={recOn ? t('取消录音') : t('添加文件、计划模式、命令')}
            aria-expanded={cxPop.id === 'plus' ? 'true' : 'false'}
            onclick={onPlus}
          ><Icon name="plus" /></button>
          <button
            bind:this={planEl}
            type="button"
            class="cbtn planind"
            title={touch ? t('关闭计划模式') : t('关闭计划模式（Shift+Tab）')}
            onclick={() => { codex.plan = false; }}
          ><Icon name="plan" /><span>{t('计划')}</span><Icon name="x" class="x" /></button>
          <div class="hint" class:on={st === 'steer'} aria-hidden="true"><kbd>⏎</kbd> {deliveryLabel}<span class="sep">·</span><kbd>{modKey}</kbd> {t('稍后发送')}</div>
          <button
            bind:this={mbtn}
            type="button"
            class="cbtn mbtn"
            class:vx-dim={recOn}
            inert={recOn}
            class:fast={speedTier !== 'standard'}
            title={power.checked ? `${t('模型与强度')} · ${effortName} + Ultra` : t('模型与强度')}
            aria-label={power.checked ? `${modelName} · ${effortName} + Ultra` : undefined}
            aria-expanded={cxPop.id === 'picker' ? 'true' : 'false'}
            onclick={onModel}
          ><span class="fast" aria-hidden="true">{#if speedTier !== 'standard'}{@html speedSvg(speedTier)}{/if}</span><span class="nm-mq" use:chipMarquee><span class="roll" bind:this={nameEl}></span></span><span class="eff roll" data-effort={power.checked ? 'ultra' : power.effort || undefined} bind:this={effEl}></span><Icon name="chev" class="cv" /></button>
          <SendKey bind:this={sendKey} {st} {deliveryLabel} touch={touch || narrow} rec={recOn} armed={recArmed} onpress={onSendKey} onqueue={() => submit('queue')}
            onholdstart={onHoldStart} onholdmove={onHoldMove} onholdend={onHoldEnd} />
        </div>
      </div>
      <div class="comp-ask" bind:this={askEl}>
        {#if shownAsk}
          <AskPanel bind:this={askPanel} ask={shownAsk} active={mode === 'ask'} admin={isAdmin()} root={thread.workspacePath || proj?.path || ''} onanswer={onAnswer} />
        {/if}
      </div>
    </div>

    {#if collabOpen && collabSpace && mode === 'input'}
      <CollabPop anchor={collabChip} agent="codex" sessionId={codex.sessionId} space={collabSpace} dark={ui.theme !== 'light'}
        onopen={openOwn} onclose={() => closePop('collab')} />
    {/if}
  </div>
</div>

<PlusMenu touch={touch || narrow} onfiles={(files) => { addFiles(files); focusInput(); }} onslash={onSlashFromPlus} />
{#if cxPop.id === 'memories' && isAdmin()}
  {#key codex.sessionId}<MemoryMenu session={codex.sessionId} {thread} />{/key}
{/if}
<SlashMenu items={slashItems} idx={slashIdx} onpick={runSlash} onhover={(i) => { slashIdx = i; }} />

<style>
  .delivery { display: flex; gap: 2px; width: fit-content; max-width: calc(100% - 20px); margin: 10px 10px 0; padding: 3px; border-radius: 14px; background: var(--fill2); }
  .delivery button { min-width: 0; flex: 1 1 auto; min-height: 32px; padding: 0 clamp(6px, 3cqw, 14px); border-radius: 11px; color: var(--fg2); font-size: 12.5px; font-weight: 500; transition: background var(--d-2), color var(--d-2); }
  .delivery button:hover { color: var(--fg); }
  .delivery button[aria-pressed="true"] { background: var(--elev); box-shadow: 0 1px 4px #0002; color: var(--fg); }

  .comp-field { position: relative; }
  /* 让建议按输入框原有字号自然换行，点文字仍可直接编辑空白草稿。 */
  .comp-field.predicting { display: grid; grid-template-columns: minmax(0, 1fr) auto; }
  .predicting textarea { grid-area: 1 / 1 / 2 / 3; min-width: 0; }
  .comp-field .hint-copy {
    grid-area: 1 / 1; min-width: 0; padding-right: 0; pointer-events: none; user-select: none;
    overflow-wrap: anywhere; color: var(--fg3);
  }
  .comp-field .hint-accept {
    grid-area: 1 / 2; align-self: start; position: relative; padding: 13px 15px 5px 9px;
    color: var(--fg2); font: 500 12px/20px var(--font);
  }
  .hint-accept span {
    display: block; padding: 0 6px; border-radius: 6px; background: var(--fill1);
    border: 1px solid var(--line3); box-shadow: 0 1px 0 var(--line2);
  }
  .hint-accept:is(:hover, :active) span { background: var(--fill3); color: var(--fg); }
  @media (pointer: coarse) {
    .comp-field .hint-accept { padding: 10px 12px 7px 9px; font-size: 13px; line-height: 26px; }
  }
  /* 系统文件拖到输入栏上方：描边提亮一档（不加颜色） */
  .comp.drop { border-color: var(--fg3); }
  .st-line .tx { min-width: 0; overflow-wrap: anywhere; }
  .st-line.err, .st-line.guide { height: auto; min-height: 28px; padding: 4px 4px 4px 12px; color: var(--fg); }
  .st-line.guide { gap: 4px; border-radius: 17px; }
  .st-line.guide .tx { margin-right: 4px; }
  .st-line.guide .sub { display: block; color: var(--fg2); }
  .st-line.guide .tbtn { flex: none; border-radius: 13px; background: var(--fill2); }
  .st-line.err > :global(svg) { flex: none; color: var(--warn); }
  .st-line .ibtn { flex: none; }
  /* 模型名太长时（自定义服务的长型号名）：整颗按钮可收窄、只让名字收——右缘渐隐 + 循环滚动播放
     （lib/chipMarquee.js），强度与 chevron 永远显示全；+、计划、发送键不让 */
  .mbtn { flex: 0 1 auto; min-width: 0; }
  .mbtn .nm-mq { flex: 0 1 auto; min-width: 2.5em; }
  .mbtn .eff, .mbtn :global(.cv), .mbtn :global(.fast) { flex: none; }
  .mbtn .eff:empty { display: none; }
  .mbtn .fast :global(svg) { display: block; width: 13px; height: 13px; }
  .planind { flex: none; }

  /* ---------------- 语音 ---------------- */
  /* 开始录：占位字往下沉一点淡掉，波形盖在它的位置上——输入框还在原处占着高度，输入栏一像素不动 */
  /* 占位字等波形退完（那一条拿掉）才回来：它的淡入走合成线程，波形在主线程画，两样叠在同一处同时动的话，主线程一卡就错开 */
  .comp-field .comp-input { transition: opacity calc(var(--k) * 220ms) var(--ease-out), transform calc(var(--k) * 320ms) var(--ease-out); }
  .comp-field.vx .comp-input { opacity: 0; transform: translateY(3px); pointer-events: none; transition: opacity calc(var(--k) * 110ms) var(--ease-in), transform calc(var(--k) * 110ms) var(--ease-in); }
  /* 「+」转成「×」：同一个图标转 45°（和点开菜单时是同一下）；拖过取消线时它亮起来接着（只换底色，不放大：放大走合成线程，和这时主线程画的波形错开） */
  .cbtn.round.vx-x :global(svg) { transform: rotate(45deg); }
  .cbtn.round.vx-hot { background: var(--fill4); color: var(--fg); }
  /* 录着时模型不能换：按钮留在原处、淡下去 */
  .mbtn { transition: opacity var(--d-3); }
  .mbtn.vx-dim { opacity: .38; }
</style>
