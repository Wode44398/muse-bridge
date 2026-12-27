// 公网线路：同一台服务器的主地址之外，还可以登记几条已经能通的公网地址（自己的 VPS 反向代理、固定隧道等）。
// 设备自己会选快的、断了换另一条（web/src/lib/server.js raceLines）；这里管登记、检查、实测状态，不搭建任何线路。
//
//   public-lines/store.mjs    清单写进 config.json（形状见 config/line-config.mjs）
//   public-lines/check.mjs    从公网地址回访自己：身份、Host、来源头、证书
//   public-lines/monitor.mjs  每分钟探一次、近 24 小时通断
//   public-lines/traffic.mjs  真实流量按 Host 归到线路
//   public-lines/service.mjs  把上面几块合成业务；接口见 routes/public-lines.mjs
import { createPublicLines } from './public-lines/service.mjs';

let singleton = null;
export function publicLines() { return (singleton ||= createPublicLines()); }
/** 只给测试：换成注入了假解析 / 假时钟的实例。 */
export function _setPublicLinesForTest(x) { singleton = x; }
