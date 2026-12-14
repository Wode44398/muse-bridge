// 连做多步、等条件、拖动、双指缩放、元素自带动作：这几样只有新 apk 认（run 带 minApi:3，旧 apk 直接报「版本太旧」，不下发）。

import { z } from 'zod';
import { fmtBatchSteps } from './format.mjs';

export const BATCH_OPS = Object.freeze(['tap', 'long_press', 'swipe', 'scroll', 'input', 'key', 'drag', 'pinch', 'element_action', 'wait_for', 'wait', 'open_app']);
const BATCH_MAX = 20;
const WAIT_FOR_DEFAULT = 8000;
const WAIT_MAX = 15_000;
const EXPECT_DEFAULT = 5000;
// agy 的工具中枢单次调用夹在 150 秒内：批量的总超时别超过它
const BATCH_TIMEOUT_MAX = 140_000;

const clampMs = (v, def, max = WAIT_MAX) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(Math.round(n), max) : def; };

/** expect 参数：只留认识的字段，超时夹到 15 秒内；什么条件都没给就当没传。 */
export function normExpect(e) {
  if (!e || typeof e !== 'object') return undefined;
  const out = {};
  for (const k of ['text', 'gone', 'package']) if (typeof e[k] === 'string' && e[k].trim()) out[k] = e[k];
  if (!Object.keys(out).length) return undefined;
  if (e.timeoutMs != null) out.timeoutMs = clampMs(e.timeoutMs, EXPECT_DEFAULT);
  return out;
}

/**
 * 把模型写的一步整理成手机认的 args：缺省的 by 按给了什么补上（通道按 by 判断是不是按编号，补准了编号归属才算得对），
 * 与单步工具同样的缺省值，element_action 接受 perform 作为 action 的别名。不合法抛错，写明第几步。
 */
export function normStep(s, i) {
  const at = '第 ' + (i + 1) + ' 步';
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error(at + '不是对象');
  const op = String(s.op || '');
  if (!BATCH_OPS.includes(op)) throw new Error(at + '的 op「' + op + '」不能放进 phone_batch，可用：' + BATCH_OPS.join(' / '));
  const { observe: _o, device: _d, perform, ...rest } = s;
  const st = { ...rest, op };
  const ex = normExpect(s.expect);
  if (ex) st.expect = ex; else delete st.expect;
  if (op === 'tap') st.by = s.by || (s.index != null ? 'index' : s.text ? 'text' : 'coord');
  else if (op === 'long_press') st.by = s.by || (s.index != null ? 'index' : 'coord');
  else if (op === 'input') { st.by = s.by || (s.index != null ? 'index' : 'focused'); st.clear = s.clear !== false; st.submit = s.submit || ''; }
  else if (op === 'scroll') st.amount = s.amount ?? 0.6;
  else if (op === 'swipe') st.durationMs = s.durationMs || 350;
  else if (op === 'drag') {
    st.by = s.by || (s.from != null || s.index != null ? 'index' : 'coord');
    if (st.from == null && s.index != null) st.from = s.index;
    if (st.to == null && s.toIndex != null) st.to = s.toIndex;
    delete st.index; delete st.toIndex;
  } else if (op === 'element_action') {
    st.action = s.action || perform;
    if (st.index == null || !st.action) throw new Error(at + '（element_action）要给 index 和 action');
  } else if (op === 'wait_for') {
    if (!['text', 'gone', 'package'].some((k) => typeof s[k] === 'string' && s[k])) throw new Error(at + '（wait_for）至少给 text / gone / package 之一');
    st.timeoutMs = clampMs(s.timeoutMs, WAIT_FOR_DEFAULT);
  } else if (op === 'wait') st.ms = Math.min(Math.max(Number(s.ms ?? 800) || 0, 0), 10_000);
  return st;
}
function batchTimeout(steps) {
  let ms = 30_000;
  for (const s of steps) {
    ms += 2000;
    if (s.op === 'wait_for') ms += s.timeoutMs || WAIT_FOR_DEFAULT;
    else if (s.op === 'wait') ms += s.ms || 0;
    if (s.expect) ms += s.expect.timeoutMs || EXPECT_DEFAULT;
  }
  return Math.min(ms, BATCH_TIMEOUT_MAX);
}
const condText = (a) => [a.text ? '出现「' + a.text + '」' : '', a.gone ? '「' + a.gone + '」消失' : '', a.package ? '前台切到 ' + a.package : ''].filter(Boolean).join('、');

/**
 * @param {object} k 入口给的共用件：run / actionResult / obsArgs / errText / txt / device / observe / expect（zod）
 */
export function moreActionTools(k) {
  const { run, actionResult, obsArgs, errText, txt, device, observe, expect } = k;
  const v3 = { minApi: 3 };
  return [
    {
      name: 'phone_batch',
      description: '一次发出几步连续操作（最多 20 步），手机逐步执行、每步之间等界面静一下，最后带回一次画面——画面在这几步之间不会变的场合用它（计算器连按几个键、填表的几个框、连按几次返回），省掉每步一个来回。'
        + 'steps 每项 {op, …该动作的参数}，op 可用：tap / long_press / swipe / scroll / input / key / drag / pinch / element_action / wait_for / wait / open_app，参数同对应的单步工具（drag 按编号用 from/to，element_action 用 index + action）。'
        + '按编号的步骤用的是这次之前最后一次画面的编号；画面会变的后续步骤改用 by:"text" / by:"coord"，或先插一步 wait_for。某一步失败就停下，结果里写明停在第几步。',
      schema: {
        steps: z.array(z.object({ op: z.string() }).passthrough()).min(1).max(BATCH_MAX).describe('依次执行的步骤：[{op:"tap", index:3}, {op:"input", text:"123"}, {op:"key", key:"enter"}]'),
        device, observe,
      },
      handler: async (a) => {
        try {
          const steps = (Array.isArray(a.steps) ? a.steps : []).slice(0, BATCH_MAX).map(normStep);
          if (!steps.length) return txt('steps 是空的，没有可执行的步骤。');
          const pack = await run('batch', { steps, ...obsArgs(a) }, batchTimeout(steps), a.device, v3);
          return actionResult(fmtBatchSteps(pack.r, steps), pack);
        } catch (e) { return errText(e); }
      },
    },
    {
      name: 'phone_wait_for',
      description: '等到画面满足条件再带回画面：text = 出现这段文字（子串，不分大小写）、gone = 这段文字消失、package = 前台包名含它；至少给一个。timeoutMs 缺省 8000、最多 15000。等加载、等弹窗出现或消失、等切到某个 app 时用它，别用 phone_wait 干等再反复看。动作本身也能带 expect 做同样的事。',
      schema: {
        text: z.string().optional(), gone: z.string().optional(), package: z.string().optional(),
        timeoutMs: z.number().optional().describe('缺省 8000，最多 15000'),
        device, observe,
      },
      handler: async (a) => {
        try {
          const cond = {};
          for (const key of ['text', 'gone', 'package']) if (typeof a[key] === 'string' && a[key]) cond[key] = a[key];
          if (!Object.keys(cond).length) return txt('phone_wait_for 至少要给 text / gone / package 之一。');
          const timeoutMs = clampMs(a.timeoutMs, WAIT_FOR_DEFAULT);
          const pack = await run('wait_for', { ...cond, timeoutMs, ...obsArgs(a) }, timeoutMs + 15_000, a.device, v3);
          const r = pack.r || {};
          const s = Math.round((Number(r.waitedMs) || 0) / 100) / 10;
          return actionResult(r.met ? '已等到' + condText(cond) + '（' + s + ' 秒）' : '⚠ 等了 ' + s + ' 秒没等到' + condText(cond) + '，看画面判断', pack);
        } catch (e) { return errText(e); }
      },
    },
    {
      name: 'phone_drag',
      description: '按住再拖（排序、拖进文件夹、拖动滑块或地图）。by=coord：x1,y1 → x2,y2（0~1 比例，也接受像素）；by=index：index 拖到 toIndex（清单编号）。holdMs = 按住多久再挪（缺省 450），durationMs = 挪动用时（缺省 600）。单纯翻页滚动用 phone_scroll。',
      schema: {
        by: z.enum(['coord', 'index']).optional(),
        x1: z.number().optional(), y1: z.number().optional(), x2: z.number().optional(), y2: z.number().optional(),
        index: z.number().optional().describe('by=index：从哪个元素拖'), toIndex: z.number().optional().describe('by=index：拖到哪个元素'),
        holdMs: z.number().optional(), durationMs: z.number().optional(),
        device, observe, expect,
      },
      handler: async (a) => {
        try {
          const by = a.by || (a.index != null ? 'index' : 'coord');
          const args = by === 'index'
            ? { by, from: a.index, to: a.toIndex }
            : { by, x1: a.x1, y1: a.y1, x2: a.x2, y2: a.y2 };
          const pack = await run('drag', { ...args, holdMs: a.holdMs, durationMs: a.durationMs, ...obsArgs(a) }, 30_000, a.device, v3);
          return actionResult(pack.r?.target ? '拖动了 ' + pack.r.target : '已拖动', pack);
        } catch (e) { return errText(e); }
      },
    },
    {
      name: 'phone_pinch',
      description: '双指缩放（地图、图片、网页）。scale > 1 放大、< 1 缩小；中心用 x,y（0~1 比例，缺省屏幕正中）或 index（清单编号）。durationMs 缺省 400。',
      schema: {
        scale: z.number().describe('缩放倍数：2 = 放大一倍，0.5 = 缩小一半'),
        x: z.number().optional(), y: z.number().optional(), index: z.number().optional(),
        durationMs: z.number().optional(),
        device, observe, expect,
      },
      handler: async (a) => {
        try {
          const pack = await run('pinch', { scale: a.scale, x: a.x, y: a.y, index: a.index, durationMs: a.durationMs, ...obsArgs(a) }, 30_000, a.device, v3);
          return actionResult(a.scale >= 1 ? '已放大 ×' + a.scale : '已缩小 ×' + a.scale, pack);
        } catch (e) { return errText(e); }
      },
    },
    {
      name: 'phone_element_action',
      description: '让元素自己执行一个动作（不靠点坐标，比找按钮、拖滑块更准）：perform 填清单里该元素「可用动作」列出的名字（expand / collapse / dismiss / scroll_forward / scroll_backward / set_progress / set_selection，或 app 自定义动作的原名如「删除」），或通用的 click / long_click / focus。'
        + 'set_progress 用 value 给目标值（参照清单里的数值范围）；set_selection 用 start / end 选中文字（都不给 = 全选）。',
      schema: {
        index: z.number().describe('清单里的元素编号'),
        perform: z.string().describe('动作名'),
        value: z.number().optional(), start: z.number().optional(), end: z.number().optional(),
        device, observe, expect,
      },
      handler: async (a) => {
        try {
          const pack = await run('element_action', { index: a.index, action: a.perform, value: a.value, start: a.start, end: a.end, ...obsArgs(a) }, 30_000, a.device, v3);
          const r = pack.r || {};
          return actionResult((r.target ? '对 ' + r.target + ' ' : '') + '执行了 ' + a.perform + (r.performed === false ? '（⚠ 元素没有接受这个动作）' : ''), pack);
        } catch (e) { return errText(e); }
      },
    },
  ];
}
