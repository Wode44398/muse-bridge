// 只读的极简 asar 解析：桌面版的 app.asar 有几百 MB，只读文件头和要用的那几段字节，不整包读。
// 格式：[0..16) 四个 UInt32LE —— 4 处是头部 pickle 大小，12 处是 JSON 长度；JSON 从 16 开始；
// 文件数据从 8 + 头部大小开始，每个文件条目的 offset（字符串）相对于这个起点。

import { open } from 'node:fs/promises';

/**
 * 读 asar 的目录。
 * @returns {Promise<{ base:number, files:Map<string,{offset:number,size:number}> }>}
 *   files 的键是正斜杠路径；unpacked 的条目（数据不在包里）跳过。
 */
export async function readAsarIndex(file) {
  const fh = await open(file, 'r');
  try {
    const pre = Buffer.alloc(16);
    await fh.read(pre, 0, 16, 0);
    const headerSize = pre.readUInt32LE(4);
    const jsonLen = pre.readUInt32LE(12);
    if (!jsonLen || jsonLen > headerSize) throw new Error('不是 asar 文件');
    const json = Buffer.alloc(jsonLen);
    await fh.read(json, 0, jsonLen, 16);
    const header = JSON.parse(json.toString('utf8'));
    const files = new Map();
    const walk = (node, prefix) => {
      for (const [name, entry] of Object.entries(node?.files || {})) {
        const at = prefix ? `${prefix}/${name}` : name;
        if (entry && entry.files) { walk(entry, at); continue; }
        if (!entry || entry.unpacked || entry.link || entry.offset == null) continue;
        const offset = Number(entry.offset);
        const size = Number(entry.size);
        if (Number.isFinite(offset) && Number.isFinite(size)) files.set(at, { offset, size });
      }
    };
    walk(header, '');
    return { base: 8 + headerSize, files };
  } finally {
    await fh.close().catch(() => {});
  }
}

/** 读一个条目的字节；fh 可复用（批量读时传进来），不传就临时开。 */
export async function readAsarEntry(file, base, entry, fh = null) {
  const own = !fh;
  const handle = fh || await open(file, 'r');
  try {
    const buf = Buffer.alloc(entry.size);
    let got = 0;
    while (got < entry.size) {
      const { bytesRead } = await handle.read(buf, got, entry.size - got, base + entry.offset + got);
      if (!bytesRead) throw new Error('asar 条目被截断');
      got += bytesRead;
    }
    return buf;
  } finally {
    if (own) await handle.close().catch(() => {});
  }
}
