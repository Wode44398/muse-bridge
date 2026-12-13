// i18n-ignore-file（拼音表、分词与句式规则里的中文是数据，不是界面文字）
// 汉字 → 拼音（小写、无声调）。做法同 tiny-pinyin / Android HanziToPinyin：
// 浏览器自带的中文排序（Intl.Collator 'zh-Hans-CN'）就是按拼音排的，拿每个音节的第一个字当边界，二分查这个字落在哪一段。
// 不带词库，所以多音字只有一个默认读音；界面里常见的几个多音字在 POLY 里补上全部读音，匹配时哪个读音对得上都算。
// 只依赖 Intl，浏览器和 Node 都能跑（node:test 直接测）。
import { UNIHANS, PINYINS, EXCEPTIONS } from './pinyinDict.js';

const FIRST = '阿', LAST = '鿿';
let coll = null, ok = null;
function ready() {
  if (ok === null) {
    try { coll = new Intl.Collator(['zh-Hans-CN', 'zh-CN']); ok = Intl.Collator.supportedLocalesOf(['zh-CN']).length === 1; }
    catch { ok = false; }
  }
  return ok;
}

// 界面文案里常见的多音字：第一个是默认读音
const POLY = {
  重: ['chong', 'zhong'], 行: ['xing', 'hang'], 调: ['tiao', 'diao'], 长: ['chang', 'zhang'], 还: ['hai', 'huan'],
  传: ['chuan', 'zhuan'], 藏: ['cang', 'zang'], 率: ['lv', 'shuai'], 觉: ['jue', 'jiao'], 降: ['jiang', 'xiang'],
  弹: ['tan', 'dan'], 模: ['mo', 'mu'], 校: ['jiao', 'xiao'], 卡: ['ka', 'qia'], 乐: ['le', 'yue'], 没: ['mei', 'mo'],
  了: ['le', 'liao'], 地: ['di', 'de'], 都: ['dou', 'du'], 给: ['gei', 'ji'], 单: ['dan', 'shan'], 载: ['zai'], 帧: ['zhen'],
  会: ['hui', 'kuai'], 数: ['shu'], 更: ['geng'], 切: ['qie'], 处: ['chu'], 系: ['xi'], 查: ['cha'], 空: ['kong'], 应: ['ying'],
  量: ['liang'], 相: ['xiang'], 中: ['zhong'], 转: ['zhuan'], 作: ['zuo'], 发: ['fa'], 分: ['fen'], 间: ['jian'], 看: ['kan'],
};

const cache = new Map();
const NONE = Object.freeze([]);

export const isHan = (ch) => { const c = ch.charCodeAt(0); return c >= 0x3400 && c <= 0x9fff; };

function lookup(ch) {
  if (ch in EXCEPTIONS) return EXCEPTIONS[ch].toLowerCase();
  if (!ready()) return '';
  let cmp = coll.compare(ch, FIRST);
  if (cmp < 0) return '';
  let offset = -1;
  if (cmp === 0) offset = 0;
  else {
    cmp = coll.compare(ch, LAST);
    if (cmp > 0) return '';
    if (cmp === 0) offset = UNIHANS.length - 1;
  }
  if (offset < 0) {
    let begin = 0, end = UNIHANS.length - 1;
    while (begin <= end) {
      offset = (begin + end) >> 1;
      cmp = coll.compare(ch, UNIHANS[offset]);
      if (cmp === 0) break;
      if (cmp > 0) begin = offset + 1; else end = offset - 1;
    }
    if (cmp < 0) offset--;
  }
  return (PINYINS[offset] || '').toLowerCase();
}

/** 一个字的全部读音（小写）。不是汉字、或环境没有中文排序时回空数组。 */
export function readings(ch) {
  if (!isHan(ch)) return NONE;
  let r = cache.get(ch);
  if (r) return r;
  r = POLY[ch] || [lookup(ch)].filter(Boolean);
  cache.set(ch, r);
  return r;
}

/** 整串的拼音首字母（非汉字原样小写），调试与测试用。 */
export const initials = (s) => Array.from(String(s)).map((c) => (readings(c)[0] || c.toLowerCase())[0] || '').join('');
