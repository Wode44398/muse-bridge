// 附件分段上传（upload-chunks.ts，能力位 upload-chunks）：手机外网经 Cloudflare 隧道时单个请求体超过 100MB 会被拒，
// 前端把大文件切成约 32MB 一段、同一个上传 id 按偏移量顺序发，服务端追加写暂存、最后一段到齐才按单发的规则落成正式文件。
// 这里守：拼接正确且与单发同规则（会话附件目录同名加序号、返回工作区相对路径）、偏移量连续、413 上限、id / 路径守卫、
// 中途失败与过期暂存的清理，以及不带分段参数的老请求行为不变。
import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test, { after } from "node:test";
import express from "express";
import { MAX_UPLOAD_BYTES } from "./files.ts";
import { uploadStagingDir } from "./paths.ts";
import { registerFileRoutes } from "./routes/files.ts";
import { receiveChunk, sweepStaleParts } from "./upload-chunks.ts";

const roots: string[] = [];
after(() => {
  for (const root of roots) {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* windows 句柄 */ }
  }
});
function workspace(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dimensio-chunks-"));
  roots.push(root);
  return root;
}
const stagedParts = (): string[] => (fs.existsSync(uploadStagingDir()) ? fs.readdirSync(uploadStagingDir()) : []).filter((n) => n.endsWith(".part"));
const chunk = (root: string, rel: string, uploadId: string, offset: number, body: Buffer | Readable, last = false) =>
  receiveChunk({ root, rel, uploadId, offset: String(offset), last, body, contentLength: Buffer.isBuffer(body) ? body.length : undefined });

test("分段上传：三段按偏移量拼成一个文件，落点规则同单发（会话附件目录同名加序号），暂存不留", async () => {
  const root = workspace();
  const rel = ".dimensio/uploads/sess-chunk01/clip.mp4";
  const parts = [Buffer.alloc(1000, 1), Buffer.alloc(1000, 2), Buffer.from("tail")];
  const send = async (id: string) => {
    let off = 0;
    let out;
    for (let i = 0; i < parts.length; i++) {
      out = await chunk(root, rel, id, off, parts[i], i === parts.length - 1);
      assert.equal(out.status, 200, JSON.stringify(out.body));
      off += parts[i].length;
      if (i < parts.length - 1) assert.equal(out.body.received, off);
    }
    return out!;
  };
  const first = await send("upChunkA01");
  assert.equal(String(first.body.path).replace(/\\/g, "/"), rel);
  assert.equal(first.body.size, 2004);
  assert.deepEqual(fs.readFileSync(path.join(root, rel)), Buffer.concat(parts));
  const second = await send("upChunkA02");
  assert.equal(String(second.body.path).replace(/\\/g, "/"), ".dimensio/uploads/sess-chunk01/clip-1.mp4", "同名不覆盖");
  assert.equal(fs.readFileSync(path.join(root, ".dimensio", "uploads", ".gitignore"), "utf8").trim().split("\n").at(-1), "*");
  assert.deepEqual(stagedParts().filter((n) => n.startsWith("upChunkA")), [], "落成正式文件后暂存删掉");

  // 老路径 uploads/…：同名覆盖（同单发语义）
  await chunk(root, "uploads/a.bin", "upChunkA03", 0, Buffer.from("old"), true);
  const again = await chunk(root, "uploads/a.bin", "upChunkA04", 0, Buffer.from("new"), true);
  assert.equal(String(again.body.path).replace(/\\/g, "/"), "uploads/a.bin");
  assert.equal(fs.readFileSync(path.join(root, "uploads", "a.bin"), "utf8"), "new");
});

test("分段上传：偏移量必须连续（不连续 409 带 expected），offset=0 从头重来", async () => {
  const root = workspace();
  const rel = ".dimensio/uploads/sess-chunk02/a.bin";
  assert.equal((await chunk(root, rel, "upChunkB01", 0, Buffer.from("abc"))).status, 200);
  const gap = await chunk(root, rel, "upChunkB01", 10, Buffer.from("x"));
  assert.equal(gap.status, 409);
  assert.equal(gap.body.expected, 3);
  const dup = await chunk(root, rel, "upChunkB01", 0 + 1, Buffer.from("x"));
  assert.equal(dup.status, 409, "重复 / 错位的段不收");
  const none = await chunk(root, rel, "upChunkNone", 5, Buffer.from("x"));
  assert.equal(none.status, 409);
  assert.equal(none.body.expected, 0, "没有暂存 = 服务端手里 0 字节");
  // 从头重来：旧暂存被清掉，不是接在后面
  assert.equal((await chunk(root, rel, "upChunkB01", 0, Buffer.from("XY"))).status, 200);
  const done = await chunk(root, rel, "upChunkB01", 2, Buffer.from("Z"), true);
  assert.equal(done.status, 200);
  assert.equal(fs.readFileSync(path.join(root, rel), "utf8"), "XYZ");
});

test("分段上传：总大小超过 MAX_UPLOAD_BYTES 回 413 并丢掉暂存", async () => {
  const root = workspace();
  const rel = ".dimensio/uploads/sess-chunk03/big.bin";
  assert.equal((await chunk(root, rel, "upChunkC01", 0, Buffer.from("abc"))).status, 200);
  const over = await receiveChunk({ root, rel, uploadId: "upChunkC01", offset: "3", last: false, body: Buffer.from("x"), contentLength: MAX_UPLOAD_BYTES });
  assert.equal(over.status, 413);
  assert.ok(!stagedParts().includes("upChunkC01.part"), "超限的暂存删掉");
});

test("分段上传：id 只认安全字符、偏移量只认非负整数、路径守卫第一段就拦，都写不出暂存目录 / 工作区", async () => {
  const root = workspace();
  const rel = ".dimensio/uploads/sess-chunk04/a.bin";
  for (const bad of ["../../evil", "..\\evil0000", "short", "a/b/cdefgh", "x".repeat(81), "up chunk 01", ""]) {
    const out = await chunk(root, rel, bad, 0, Buffer.from("x"), true);
    assert.equal(out.status, 400, `id ${JSON.stringify(bad)} 应被拒`);
  }
  for (const bad of ["-1", "1.5", "abc", "", "1e3"]) {
    const out = await receiveChunk({ root, rel, uploadId: "upChunkD01", offset: bad, last: true, body: Buffer.from("x") });
    assert.equal(out.status, 400, `offset ${JSON.stringify(bad)} 应被拒`);
  }
  for (const bad of ["../outside.bin", path.join(os.tmpdir(), "abs-outside.bin"), ".env"]) {
    const out = await chunk(root, bad, "upChunkD02", 0, Buffer.from("x"), true);
    assert.equal(out.status, 400, `路径 ${bad} 应被拒`);
  }
  assert.ok(!fs.existsSync(path.join(path.dirname(root), "outside.bin")));
  assert.ok(!stagedParts().includes("upChunkD02.part"), "路径不合法时什么都不暂存");
  assert.equal(fs.readdirSync(path.dirname(uploadStagingDir())).filter((n) => n.includes("evil")).length, 0);
});

test("分段上传：一段中途断了就删掉暂存（不续传）；过期暂存按修改时间清理，新的不动", async () => {
  const root = workspace();
  const rel = ".dimensio/uploads/sess-chunk05/a.bin";
  assert.equal((await chunk(root, rel, "upChunkE01", 0, Buffer.from("abc"))).status, 200);
  const broken = new Readable({
    read() {
      this.push(Buffer.from("half"));
      this.destroy(new Error("client aborted"));
    },
  });
  const out = await chunk(root, rel, "upChunkE01", 3, broken);
  assert.equal(out.status, 400);
  assert.ok(!stagedParts().includes("upChunkE01.part"));

  fs.mkdirSync(uploadStagingDir(), { recursive: true });
  const stale = path.join(uploadStagingDir(), "upStaleOld01.part");
  const fresh = path.join(uploadStagingDir(), "upStaleNew01.part");
  fs.writeFileSync(stale, "x");
  fs.writeFileSync(fresh, "y");
  const old = new Date(Date.now() - 3 * 60 * 60 * 1000);
  fs.utimesSync(stale, old, old);
  const removed = await sweepStaleParts({ force: true });
  assert.ok(removed >= 1);
  assert.ok(!fs.existsSync(stale), "两小时以上没续上的删掉");
  assert.ok(fs.existsSync(fresh), "刚写过的不动");
  fs.rmSync(fresh, { force: true });
});

test("路由：/api/files/upload 带 uploadId 走分段；不带的老请求行为不变", async () => {
  const ws = process.env.WORKSPACE_DIR!;
  const app = express();
  registerFileRoutes(app);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const post = (q: Record<string, string>, body: string) =>
      fetch(`${base}/api/files/upload?${new URLSearchParams(q)}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body });

    // 老请求：一次发完，原样落盘
    const legacy = await post({ path: "chunk-route/legacy.txt" }, "hello\n");
    assert.equal(legacy.status, 200);
    assert.deepEqual(await legacy.json(), { path: "chunk-route/legacy.txt", size: 6 });
    assert.equal(fs.readFileSync(path.join(ws, "chunk-route", "legacy.txt"), "utf8"), "hello\n");

    // 分段：两段
    const rel = ".dimensio/uploads/route-chunk01/v.txt";
    const a = await post({ path: rel, uploadId: "upRoute001", offset: "0" }, "part1-");
    assert.equal(a.status, 200);
    assert.deepEqual(await a.json(), { ok: true, received: 6 });
    const bad = await post({ path: rel, uploadId: "upRoute001", offset: "99" }, "x");
    assert.equal(bad.status, 409);
    const b = await post({ path: rel, uploadId: "upRoute001", offset: "6", last: "1" }, "part2");
    assert.equal(b.status, 200);
    const body = (await b.json()) as { path: string; size: number };
    assert.equal(body.path.replace(/\\/g, "/"), rel);
    assert.equal(body.size, 11);
    assert.equal(fs.readFileSync(path.join(ws, rel), "utf8"), "part1-part2");

    const badId = await post({ path: rel, uploadId: "../../x", offset: "0", last: "1" }, "x");
    assert.equal(badId.status, 400);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
