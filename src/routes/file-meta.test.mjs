// /api/files/meta 的文件夹补充信息：项目数，以及「里面有 .git」的代码仓库标记（文件夹图标据此压印）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { handleFilesMeta } from './file-meta.mjs';

const ADMIN = () => ({ kind: 'admin' });

function fakeRes() {
  const res = { status: 0, headers: {}, body: '', headersSent: false, writableEnded: false };
  res.writeHead = (code, headers) => { res.status = code; res.headers = headers || {}; res.headersSent = true; return res; };
  res.end = (chunk) => { res.body += chunk ?? ''; res.writableEnded = true; };
  res.json = () => JSON.parse(res.body);
  return res;
}

test('文件夹：数子项；里面有 .git 的标成代码仓库，没有的不带这个字段', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-meta-'));
  try {
    fs.mkdirSync(path.join(root, 'repo', '.git'), { recursive: true });
    fs.writeFileSync(path.join(root, 'repo', 'a.js'), 'x');
    fs.mkdirSync(path.join(root, 'plain'));
    fs.writeFileSync(path.join(root, 'plain', 'a.txt'), 'x');
    fs.writeFileSync(path.join(root, 'plain', 'b.txt'), 'x');
    // worktree 里 .git 是一个指针文件，同样算仓库
    fs.mkdirSync(path.join(root, 'wt'));
    fs.writeFileSync(path.join(root, 'wt', '.git'), 'gitdir: elsewhere');

    let data;
    for (let i = 0; i < 20; i++) {
      const res = fakeRes();
      await handleFilesMeta({ headers: {} }, res, new URL('http://x/api/files/meta?path=&ws=' + encodeURIComponent(root)), ADMIN);
      assert.equal(res.status, 200);
      data = res.json();
      if (!data.pending) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(data.pending, 0);
    assert.deepEqual(data.items.repo, { n: 2, repo: true });
    assert.deepEqual(data.items.plain, { n: 2 });
    assert.deepEqual(data.items.wt, { n: 1, repo: true });
  } finally {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
  }
});
