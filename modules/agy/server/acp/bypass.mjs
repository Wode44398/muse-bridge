// 「完全放行」模式：bridge 自己加的虚拟运行模式，agy 本身没有（它的 --dangerously-skip-permissions
// 只能整个常驻进程一起开）。做法：由 ACP 客户端替用户自动点「允许」所有审批请求；对外（前端、会话元数据）
// 一律显示成 bypass。按会话生效，换回别的模式即恢复审批。
//
// 放行不依赖 agy 的 auto 模式（12-01）：auto 是按账号灰度的（没开的号 set 会报
// "Auto mode is not available ... may not be rolled out to you yet"，模式列表里也没有这一项），多号池切到
// 这种号、或建会话时上游抖了一下，原先「对 agy 设 auto」就落不了地，放行被静默丢掉、界面跳回默认档。
// 现在 agy 那头垫哪个模式只是尽力而为：有 auto 用 auto，没有就退到 accept-edits / default，审批照样全放。
// 只有 agy 自己进了计划模式才算退出放行（计划模式不动手，不是审批档位）。

export const BYPASS_MODE = 'bypass';
export const BYPASS_BASE_MODE = 'auto';
// agy 那头垫底模式的优先顺序
const BYPASS_BASE_ORDER = Object.freeze(['auto', 'accept-edits', 'default']);
// 放行中的会话，agy 报出这些模式才算真的离开了放行
const BYPASS_EXIT_MODES = new Set(['plan']);

const BYPASS_OPTION = Object.freeze({
  value: BYPASS_MODE,
  name: 'Bypass permissions',
  description: 'Every permission request approved automatically',
});

function isModeOption(c) {
  return !!c && (c.id === 'mode' || c.category === 'mode');
}

function modeValues(configOptions) {
  const opt = (Array.isArray(configOptions) ? configOptions : []).find(isModeOption);
  return (Array.isArray(opt?.options) ? opt.options : [])
    .map((o) => String(o?.value ?? ''))
    .filter((v) => v && v !== BYPASS_MODE);
}

// 这个会话能试的垫底模式，按优先顺序；模式列表拿不到时整份顺序都试（落不了地由调用方兜）
export function bypassBaseCandidates(configOptions) {
  const values = modeValues(configOptions);
  if (!values.length) return [...BYPASS_BASE_ORDER];
  return BYPASS_BASE_ORDER.filter((m) => values.includes(m));
}

export function bypassBaseMode(configOptions) {
  return bypassBaseCandidates(configOptions)[0] || BYPASS_BASE_MODE;
}

// bridge 侧模式 → 发给 agy 的真实模式（configOptions 给了就按它实际有的模式挑垫底）
export function toAcpMode(mode, configOptions = null) {
  if (String(mode || '') !== BYPASS_MODE) return mode;
  return configOptions ? bypassBaseMode(configOptions) : BYPASS_BASE_MODE;
}

// 放行中的会话收到 agy 报的模式：是不是意味着它自己离开了放行
export function isBypassExitMode(mode) {
  return BYPASS_EXIT_MODES.has(String(mode || ''));
}

function shownMode(cur, bypassOn) {
  const v = String(cur ?? '');
  if (bypassOn) return v && !isBypassExitMode(v) ? BYPASS_MODE : v;
  return v === BYPASS_MODE ? BYPASS_BASE_MODE : v;
}

// 给 mode 下拉补一项 bypass，并按当前会话是否放行改写 currentValue。幂等，可反复调用。
export function decorateModeOptions(configOptions, bypassOn = false) {
  if (!Array.isArray(configOptions)) return configOptions;
  return configOptions.map((c) => {
    if (!isModeOption(c)) return c;
    const opts = Array.isArray(c.options) ? c.options : [];
    const hasBypass = opts.some((o) => o && String(o.value) === BYPASS_MODE);
    const cur = String(c.currentValue ?? '');
    let nextCur = shownMode(cur, bypassOn);
    // 关掉放行时原值若是 bypass：还原成这个会话实际有的垫底模式
    if (!bypassOn && cur === BYPASS_MODE) nextCur = bypassBaseMode([c]);
    if (hasBypass && nextCur === cur) return c;
    return {
      ...c,
      options: hasBypass ? opts : [...opts, { ...BYPASS_OPTION }],
      currentValue: nextCur,
    };
  });
}

export function decorateModes(modes, bypassOn = false) {
  if (!modes || typeof modes !== 'object') return modes;
  const cur = String(modes.currentModeId ?? '');
  const next = shownMode(cur, bypassOn);
  return next === cur ? modes : { ...modes, currentModeId: next };
}

// 从审批选项里挑「允许」：优先 allow_once（只放这一次，语义最小），其次 allow_always，再按 id 猜
export function pickAllowOption(options = []) {
  const list = Array.isArray(options) ? options.filter((o) => o && o.optionId) : [];
  return list.find((o) => String(o.kind) === 'allow_once')
    || list.find((o) => String(o.kind).startsWith('allow'))
    || list.find((o) => /^(allow|approve|proceed|accept|yes)/i.test(String(o.optionId)))
    || null;
}
