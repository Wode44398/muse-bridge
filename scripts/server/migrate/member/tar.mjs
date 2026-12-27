// 边读边写的 tar 打包：源文件只读，不在磁盘上另存一份。长路径、中文名走 pax 扩展头，容器里的 GNU tar 直接认。
// 只写普通文件和目录：链接、设备这些一律不进包。
const BLOCK = 512, ZERO = Buffer.alloc(BLOCK * 2);

function header({ name, size, mode, mtime, type }) {
  const b = Buffer.alloc(BLOCK), put = (s, at, len) => b.write(s, at, len, 'latin1'), oct = (n, at, len) => put(Math.floor(n).toString(8).padStart(len - 1, '0'), at, len - 1);
  put(name, 0, 100); oct(mode, 100, 8); oct(1000, 108, 8); oct(1000, 116, 8);
  oct(size < 8 ** 11 ? size : 0, 124, 12); oct(Math.max(0, mtime), 136, 12);
  b.fill(' ', 148, 156); put(type, 156, 1); put('ustar\0' + '00', 257, 8);
  oct(b.reduce((n, v) => n + v, 0), 148, 7); b[155] = 32;
  return b;
}
// 每条记录写着自己有多长，长度的位数也算在里面
function pax(fields) {
  return Buffer.concat(Object.entries(fields).map(([k, v]) => {
    const body = Buffer.from(' ' + k + '=' + v + '\n');
    let n = body.length + 1;
    while (String(n).length + body.length !== n) n = String(n).length + body.length;
    return Buffer.concat([Buffer.from(String(n)), body]);
  }));
}
const pad = n => ZERO.subarray(0, (BLOCK - (n % BLOCK)) % BLOCK);

/** 一个条目的头。name 用 / 分隔，目录以 / 结尾 */
export function entryHead({ name, size = 0, mode = name.endsWith('/') ? 0o755 : 0o644, mtime = 0 }) {
  const type = name.endsWith('/') ? '5' : '0', at = Math.floor(mtime / 1000), out = [];
  const plain = /^[\x20-\x7e]*$/.test(name) && name.length <= 100;
  if (!plain || size >= 8 ** 11) {
    const x = pax({ ...(plain ? {} : { path: name }), ...(size >= 8 ** 11 ? { size } : {}) });
    out.push(header({ name: 'pax', size: x.length, mode: 0o644, mtime: at, type: 'x' }), x, pad(x.length));
  }
  out.push(header({ name: plain ? name : 'entry', size, mode, mtime: at, type }));
  return Buffer.concat(out);
}
export const entryTail = size => pad(size);
export const archiveEnd = () => ZERO;
