// i18n-ignore-file（拼音表、分词与句式规则里的中文是数据，不是界面文字）
// 定时任务的时间：一句话 → schedule（src/routine-schedule.mjs 认的那种形状；weekly 的 days 按 0 = 周日）。
// 认这几种写法：「每天 09:00」「每天早上九点」「工作日 9 点半」「每周三下午 3 点」「每小时」，以及英文的
// daily 09:00 / weekdays 9:30 / every monday 3pm / hourly。认不出回 null。
const WD = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };
const EN = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const CN = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
function cnNum(s) {
  if (s.length === 1) return CN[s];
  if (s[0] === '十') return 10 + (CN[s[1]] ?? 0);
  if (s[1] === '十') return CN[s[0]] * 10 + (CN[s[2]] ?? 0);
  return NaN;
}

export function parseSchedule(s) {
  const str = String(s || '').trim();
  if (/每小时|hourly/i.test(str)) return { type: 'hourly', minute: 0 };
  // 「点」前面的中文数字换成阿拉伯数字（星期几的那个字不在「点」前面，不会被换掉）
  const norm = str.replace(/([零一二两三四五六七八九十]{1,3})\s*点/g, (all, n) => { const v = cnNum(n); return Number.isFinite(v) ? v + '点' : all; });
  const m = /(\d{1,2})\s*[:：点]\s*(\d{1,2})?/.exec(norm);
  if (!m) return null;
  let hour = +m[1];
  const minute = m[2] ? +m[2] : /点\s*半/.test(norm) ? 30 : 0;
  if (/下午|晚上|pm/i.test(norm) && hour < 12) hour += 12;
  if (hour > 23 || minute > 59) return null;
  const wk = /每?(?:周|星期)([一二三四五六日天])/.exec(str);
  if (wk) return { type: 'weekly', days: [WD[wk[1]]], hour, minute };
  const en = /(?:^|[^a-z])(sun|mon|tue|wed|thu|fri|sat)[a-z]*/i.exec(str);
  if (en) return { type: 'weekly', days: [EN.indexOf(en[1].toLowerCase())], hour, minute };
  if (/工作日|weekday/i.test(str)) return { type: 'weekdays', hour, minute };
  return { type: 'daily', hour, minute };
}
