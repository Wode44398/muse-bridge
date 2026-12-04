// 一天里天色走到哪了。明暗通用的壁纸开着「跟着时间变化」时（lib/wpClock.js），主页按它定明暗，壁纸按它摆天色。
// 纯函数，没有依赖。index.html / quick.html / solo.html 开头那段早绑定脚本里抄了一份「过没过半」的判断（h<6.25||h>=18.3），
// 改时间表两边一起改（dayClock.test.js 有一条用例盯着这两处对不对得上）。
//
// 时间表（本机时间）：清晨 5:00 起天慢慢亮，7:30 亮透；傍晚 17:00 起慢慢暗，19:36 黑透。两头各两个多小时，
// 过半（明暗在这一刻换）分别落在 6:15 和 18:18。
export const DAWN = [5, 7.5];
export const DUSK = [17, 19.6];

const smooth = (x) => x * x * (3 - 2 * x);

/**
 * @param {Date} [date]
 * @returns {{ t: number, up: boolean, dark: boolean }}
 *   t：0 白天 … 1 夜里；up：这一程是入夜（傍晚到后半夜）还是天亮（清晨）；dark：天色过了一半，该用深色
 */
export function skyAt(date = new Date()) {
  const h = date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600;
  let t, up = true;
  if (h >= DAWN[1] && h < DUSK[0]) t = 0;
  else if (h >= DUSK[0] && h < DUSK[1]) t = smooth((h - DUSK[0]) / (DUSK[1] - DUSK[0]));
  else if (h >= DUSK[1] || h < DAWN[0]) t = 1;
  else { t = 1 - smooth((h - DAWN[0]) / (DAWN[1] - DAWN[0])); up = false; }
  return { t, up, dark: t > 0.5 };
}

const hm = (h) => `${Math.floor(h)}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`;
/** 时间表的四个钟点，设置页的说明里用：{ dawn0, dawn1, dusk0, dusk1 }，形如 '5:00' */
export const CLOCK_TIMES = { dawn0: hm(DAWN[0]), dawn1: hm(DAWN[1]), dusk0: hm(DUSK[0]), dusk1: hm(DUSK[1]) };
