// i18n-ignore-file（拼音表、分词与句式规则里的中文是数据，不是界面文字）
// 一句话 → 操作。只做认得准的几类，认出来的先列成计划给人看，回车才执行：
//   ① 找一条会话再对它做事：「把昨天讲壁纸的会话分屏打开」「归档上周那个财报的对话」
//   ② 建定时任务：「每天早上九点让 claude 跑一遍测试」
//   ③ 改设置：「切到深色」「关掉通知」
//   ④ 批量停：「把正在跑的都停掉」
// 认不出来的不硬猜：面板把这句话交给 agent（它手里是同一张操作表，写操作会走审批、回到面板的「待处理」）。
// 输出 { steps: [{ name, args: [[键, 值]…], result?, agent? }], focus?（那条会话）, danger?, empty?, run() → 同命令的 run 的返回 }
// 纯函数：数据和执行都经 m（面板的模型）拿，node:test 直接测。
import { parseSchedule } from './schedule.js';

const DAY = 86400_000;
const WHEN = [
  [/今天|今日|刚才|刚刚/, 'today', 0, DAY],
  [/昨天|昨日|昨晚/, 'yesterday', DAY, 2 * DAY],
  [/前天/, 'daybefore', 2 * DAY, 3 * DAY],
  [/上周|上星期|前几天/, 'lastweek', DAY, 14 * DAY],
];
const AGENTS = [[/claude|\bcc\b/i, 'claude'], [/codex|gpt/i, 'codex'], [/agy|antigravity|gemini/i, 'agy'], [/dimensio|harness/i, 'dimensio']];
const agentIn = (q) => (AGENTS.find(([re]) => re.test(q)) || [])[1] || '';

/** 这句话像不像一句指令（而不是在搜一个名字）：够长，并且带动词或虚词。 */
export function looksLikeSentence(q) {
  const s = String(q || '').trim();
  if (Array.from(s).length < 4) return false;
  return /把|让|帮我|给我|每天|每周|每小时|工作日|切到|切换到|换成|改成|关掉|关闭|开启|都停|停掉|打开.+(会话|对话)|的(会话|对话)/.test(s);
}

function findSession(q, m, now) {
  const topic = /(?:讲|关于|说|聊|提到|有关)\s*(.+?)\s*的?(?:那个|那条|那次)?(?:会话|对话)/.exec(q);
  if (!topic) return null;
  const kw = topic[1].replace(/^(了|过)/, '').trim();
  if (!kw) return null;
  const when = WHEN.find(([re]) => re.test(q));
  const ag = agentIn(q.replace(topic[0], ''));
  const age = (s) => now - (s.mtime || 0);
  const pool = m.sessions.filter((s) => (!when || (age(s) >= when[2] && age(s) < when[3])) && (!ag || s.agent === ag));
  const low = kw.toLowerCase();
  const hits = pool.filter((s) => String(s.title || '').toLowerCase().includes(low)).sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
  return { kw, when: when ? when[1] : '', agent: ag, hits };
}

/** m 要提供：sessions、settingDefs、NL（文案：L.when[id]、L.agent(id)、L.name[步骤]、L.arg[键]）与几个执行口。 */
export function parseNL(q, m, now = Date.now()) {
  const s = String(q || '').trim();
  const L = m.NL;

  if (/(都|全部|全都|所有).*(停|中断)|停掉.*(正在|运行|在跑)/.test(s)) {
    const run = m.sessions.filter((x) => x.st === 'run');
    if (!run.length) return { steps: [{ name: L.name.stopAll, args: [], result: L.none.running }], empty: true, run: () => ({}) };
    return { danger: true, steps: [{ name: L.name.stopAll, args: [[L.arg.count, String(run.length)]], result: run.map((x) => x.title).join(L.sep) }], run: () => m.stopAll() };
  }

  const every = /(每天|每周[一二三四五六日天]|每星期[一二三四五六日天]|工作日|每小时)/.exec(s);
  if (every && m.canRoutine) {
    const schedule = parseSchedule(s) || (every[0] === '每小时' ? { type: 'hourly', minute: 0 } : parseSchedule(every[0] + ' 9:00'));
    // 定时任务只有这两家能执行；点了别家的名字就不替用户换人，整句交给 agent
    const named = agentIn(s);
    if (named && !['claude', 'dimensio'].includes(named)) return null;
    const ag = named || 'claude';
    let prompt = s.replace(every[0], '').replace(/(凌晨|早上|上午|中午|下午|晚上)?\s*[\d一二两三四五六七八九十]{1,3}\s*[点:：]\s*(半|\d{1,2}分?)?/, '');
    prompt = prompt.replace(/^[\s，,]*(让|叫|给|用)?\s*(claude|codex|agy|antigravity|dimensio|cc)?\s*(来|去|帮我)?/i, '').trim();
    if (!prompt || !schedule) return null;
    return { steps: [{ name: L.name.routine, args: [[L.arg.when, m.scheduleText(schedule)], [L.arg.agent, L.agent(ag)], [L.arg.prompt, prompt]] }], run: () => m.createRoutine({ schedule, agent: ag, prompt }) };
  }

  const found = findSession(s, m, now);
  if (found) {
    const args = [[L.arg.keyword, found.kw]];
    if (found.when) args.push([L.arg.time, L.when[found.when]]);
    if (found.agent) args.push([L.arg.agent, L.agent(found.agent)]);
    if (!found.hits.length) return { steps: [{ name: L.name.find, args, result: L.none.session }], empty: true, run: () => ({}) };
    const hit = found.hits[0];
    let act = 'open';
    if (/分屏|并排|右边|右侧/.test(s) && m.canSplit(hit)) act = 'split';
    else if (/新窗口|单独.*窗口/.test(s) && m.canWindow(hit)) act = 'window';
    else if (/归档|收起来/.test(s) && m.canArchive(hit)) act = 'archive';
    else if (/停|中断/.test(s)) act = 'stop';
    return {
      focus: hit,
      steps: [{ name: L.name.find, args, result: hit.title + (found.hits.length > 1 ? L.more(found.hits.length) : ''), agent: hit.agent }, { name: L.name[act], args: [[L.arg.session, hit.title]] }],
      run: (sig) => m.sessionAct(hit, act, sig),
    };
  }

  const verb = /(切到|切换到|切换成|换成|改成|改为|设成|设为)|(打开|开启|启用)|(关掉|关闭|停用|禁用)/.exec(s);
  if (verb) {
    const low = s.toLowerCase();
    const defs = m.settingDefs.filter((d) => d.ctl !== 'go');
    // 说的是关掉、停用：别去选项里找名字，「关掉跟随系统」会变成选中「跟随系统」
    for (const d of verb[3] ? [] : defs) {
      for (const [id, label] of d.options || []) {
        const names = [String(label).toLowerCase(), ...String(label).toLowerCase().split(/[\s·]+/)].filter((x) => Array.from(x).length >= 2);
        if (names.some((n) => low.includes(n))) return { steps: [{ name: L.name.setting, args: [[d.sec + ' › ' + d.label, label]] }], run: () => m.changeSetting(d, id) };
      }
    }
    if (verb[2] || verb[3]) {
      const on = !!verb[2];
      const toggles = defs.filter((x) => x.ctl === 'toggle'), said = (n) => Array.from(n).length >= 2 && low.includes(n.toLowerCase());
      // 说了名字的先认，名字长的更准（「通知声音」里既有「通知」也有「声音」）；没说全名再看搜索词
      const d = toggles.filter((x) => said(x.label)).sort((a, b) => b.label.length - a.label.length)[0]
        || toggles.find((x) => String(x.keys || '').split(/\s+/).some(said));
      if (d) return { steps: [{ name: L.name.setting, args: [[d.sec + ' › ' + d.label, on ? L.on : L.off]] }], run: () => m.changeSetting(d, on) };
    }
  }
  return null;
}
