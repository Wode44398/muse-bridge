// 官方正文的缓存（各产品共用）：正文随程序版本与模型变，按「版本 + 模型」存，内存一份、数据目录下一份。
// 怎么取到它是各产品自己的事（read）；这里管并发只取一次、失败后歇一会儿、留几份旧的供对照。
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, promises as fsp } from 'node:fs';
import { readJson, writeJson } from '../../jsonfile.mjs';

const COOL_MS = 5 * 60_000;   // 取失败后多久内不再自动试：不然每发一条消息都要白等一次
const KEEP = 24;              // 留几份：一版程序乘常用的几个模型，再留上一版供对照

/**
 * @param {{ label:string, version:()=>string, read:(o:object)=>Promise<{text:string}|null>, modelKey?:(m:any)=>string }} o
 *   read 收 { model, version, ...调用方传的 }，回要存的字段（至少 text），取不到回 null
 */
export function createOfficialCache({ label, version: versionNow, read, modelKey = (m) => String(m || '') }) {
  const mem = new Map();      // file -> items
  const running = new Map();  // key -> Promise
  const failed = new Map();   // key -> 上次失败的时刻
  const load = (file) => {
    if (!mem.has(file)) { const raw = readJson(file, {}); mem.set(file, Array.isArray(raw.items) ? raw.items.filter((x) => x && x.version && x.model && x.text) : []); }
    return mem.get(file);
  };

  /** 已经有的那份（不去取）：{ version, model, text, at, … } | null */
  const cachedOfficial = (file, model, version = versionNow()) => load(file).find((x) => x.version === version && x.model === modelKey(model)) || null;
  /** 手上随便哪一份：先同一个模型的，再最近取的。等不到这一版时用它顶上。 */
  const anyOfficial = (file, model) => load(file).find((x) => x.model === modelKey(model)) || load(file)[0] || null;

  /** 这一版程序给这个模型的官方正文；没有就取一次。取不到给 null（调用方退回手上有的那份），
   * 之后几分钟内直接给 null；retry = 用户点了重试，不管这段冷却。 */
  async function officialFor(file, asked, { version = versionNow(), retry = false, ...opts } = {}) {
    const model = modelKey(asked);
    const hit = cachedOfficial(file, model, version);
    if (hit) return hit;
    const key = file + '|' + version + '|' + model;
    if (!running.has(key)) {
      if (!retry && Date.now() - (failed.get(key) || -Infinity) < COOL_MS) return null;
      running.set(key, (async () => {
        try {
          const got = await read({ model, version, ...opts });
          if (!got?.text) { failed.set(key, Date.now()); return null; }
          failed.delete(key);
          const item = { version, model, ...got, at: Date.now() };
          const items = [item, ...load(file).filter((x) => !(x.version === version && x.model === model))].slice(0, KEEP);
          mem.set(file, items);
          writeJson(file, { items });
          return item;
        } catch (e) {
          console.error(`[${label}] 取官方系统提示词失败：`, e?.message || e);
          failed.set(key, Date.now());
          return null;
        } finally { running.delete(key); }
      })());
    }
    return running.get(key);
  }
  return { cachedOfficial, anyOfficial, officialFor };
}

/** 取官方正文时用的一次性目录。程序收到中止后还要几秒才退、期间占着目录，所以删要分几次试。 */
export function captureDirs(prefix) {
  let swept = false;
  // 上次没删成的（服务中途重启）：每个进程第一次用时清一遍一天以前的
  async function sweep() {
    if (swept) return;
    swept = true;
    const root = os.tmpdir();
    for (const name of await fsp.readdir(root).catch(() => [])) {
      if (!name.startsWith(prefix)) continue;
      const dir = path.join(root, name);
      try { const st = await fsp.stat(dir); if (st.isDirectory() && Date.now() - st.mtimeMs > 86_400_000) await fsp.rm(dir, { recursive: true, force: true }); } catch {}
    }
  }
  return {
    make() { sweep(); return mkdtempSync(path.join(os.tmpdir(), prefix)); },
    async drop(dir) {
      for (let i = 0; i < 12; i++) {
        await new Promise((r) => { setTimeout(r, 3000).unref?.(); });
        try { await fsp.rm(dir, { recursive: true, force: true }); return; } catch {}
      }
    },
  };
}
