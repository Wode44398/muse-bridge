// 手机性能监控：看有哪些记录、把记录汇总成报告。采集在安卓 App 里（设置 › 通用 › 性能监控），见手册「安卓 app」一章。
import { defineGroup, defineOp, OpError } from '../registry.mjs';
import { perfStore } from '../../runtime/perf/store.mjs';
import { pickDays, runReport } from '../../runtime/perf/worker.mjs';

defineGroup('perf', '手机性能监控', '安卓 app 平时使用中记下的耗电、帧率与卡顿：查有哪些记录，分析是哪个画面、动画、线程或脚本造成的。');

const HOW = '记录由用户在手机上打开 设置 › 通用 › 性能监控 后产生，app 退到后台时上传。';

defineOp({
  name: 'perf.status', title: '有哪些性能记录',
  desc: `列出你名下每台手机哪几天有记录、多大。${HOW}`,
  handler: async (ctx) => {
    const devices = perfStore().list(ctx.key);
    return { devices: devices.map((d) => ({ device: d.device, lastUpload: new Date(d.at).toISOString(), days: d.days, ...(ctx.kind === 'admin' ? { dir: d.dir } : {}) })), ...(devices.length ? {} : { note: '还没有记录。' + HOW }) };
  },
});

defineOp({
  name: 'perf.report', title: '分析手机耗电与卡顿',
  desc: [
    '把手机上记下的数据汇总成报告，用来回答「bridge 在手机上是谁在耗电、谁造成卡顿」。',
    'scenes 按画面列（claude+run 是 Claude 正在回复，home 是主页，dock: / preview: / settings 是当时开着的面板）：mA 是整机电流，mAhWhileUnplugged 是这个画面拔电期间大约耗掉多少，',
    'idleFps 是没碰屏幕时每秒出多少帧（静止画面还在几十上百帧就是在白费电），threads / appCpuPct 是占一个核的百分比，rendererCpuPct 是网页渲染进程的；',
    'touch.latePct / badPct 是手指操作时超时、明显顿挫的帧占比。',
    'suspects.compared 是同一种画面、相近亮度、同一版 App 里「有它」和「没它」的差（电流、帧率、CPU），alwaysOn 是一直都在、没法这样比的，tooFewSamples 是样本不够没列出来的有几项；动画名后面跟着它挂在哪个元素上，mainThreadProps 是它逼着主线程逐帧算的属性；',
    'stutters.scripts 是长帧里占时间最多的脚本，code 是那一处的产物代码片段，拿里面的字符串去源码里搜就能定位。',
    '下结论前先看 notes：样本够不够、亮度是否相近、有没有插着电。',
  ].join(''),
  slow: true,
  params: {
    device: { type: 'string', desc: '哪台手机（perf.status 里的 device）；不写就是最近有上传的那台' },
    days: { type: 'integer', min: 1, max: 30, default: 3, desc: '最近几天（按手机上的日期，只数有记录的）；写了 from 或 to 时不看它' },
    from: { type: 'string', desc: '起始时刻（ISO），只看某一段时间时用' },
    to: { type: 'string', desc: '结束时刻（ISO）' },
    scene: { type: 'string', max: 120, desc: '只看名字以它开头的画面，例如 claude+run' },
    limit: { type: 'integer', min: 3, max: 40, default: 12, desc: '每张表最多几行' },
  },
  example: { days: 3 },
  handler: async (ctx, args) => {
    const store = perfStore(), devices = store.list(ctx.key);
    const d = args.device ? devices.find((x) => x.device === args.device) : devices[0];
    if (!d) throw new OpError('not_found', args.device ? '没有这台手机的记录' : '还没有记录', { hint: HOW });
    const time = (s, name) => { if (!s) return undefined; const v = Date.parse(s); if (!Number.isFinite(v)) throw new OpError('bad_args', `${name} 不是有效的时刻`); return v; };
    const options = { from: time(args.from, 'from'), to: time(args.to, 'to'), scene: args.scene || '', limit: args.limit };
    const days = pickDays(d.days.map((x) => x.day), { days: args.days, from: options.from, to: options.to });
    if (!days.length) throw new OpError('not_found', '这个范围里没有记录');
    let r;
    try { r = await runReport(store.filesOf(ctx.key, d.device, days), options); } catch (e) { throw new OpError('failed', '分析没有完成：' + (e?.message || e)); }
    return { deviceId: d.device, days: days.slice(r.skipped), ...(r.skipped ? { skippedDays: days.slice(0, r.skipped), skippedWhy: '记录太多，只看了范围里靠后的几天；要看前面的用 from / to 分段查' } : {}), ...r.report };
  },
});
