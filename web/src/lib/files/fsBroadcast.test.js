import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createFsSyncHub,
  shouldRefreshCloudFilesOnVisible,
} from './fsBroadcast.js';

function createFakeHubFactory() {
  const channels = new Map();
  return (name) => {
    let set = channels.get(name);
    if (!set) { set = new Set(); channels.set(name, set); }
    const inst = {
      onmessage: null,
      closed: false,
      postMessage(data) {
        if (inst.closed) return;
        for (const peer of [...set]) {
          if (peer !== inst && !peer.closed && typeof peer.onmessage === 'function') {
            peer.onmessage({ data: structuredClone(data) });
          }
        }
      },
      close() {
        inst.closed = true;
        set.delete(inst);
      },
    };
    set.add(inst);
    return inst;
  };
}

test('createFsSyncHub：主窗写文件/收到 agent fs 后同源镜像窗收到通知且无回环，短时重复合并', () => {
  const createChannel = createFakeHubFactory();
  let t = 1000;
  const hubMain = createFsSyncHub({ createChannel, now: () => t, minPostGapMs: 150 });
  const hubMirror = createFsSyncHub({ createChannel, now: () => t, minPostGapMs: 150 });

  const gotMain = [];
  const gotMirror = [];
  hubMain.subscribe((ev) => gotMain.push(ev));
  hubMirror.subscribe((ev) => gotMirror.push(ev));

  assert.equal(hubMain.notify({ rel: 'src/a.js', ws: '/ws', source: 'agent' }), true);
  assert.equal(gotMain.length, 0, '不回传给自己，无回环');
  assert.equal(gotMirror.length, 1);
  assert.equal(gotMirror[0].rel, 'src/a.js');
  assert.equal(gotMirror[0].ws, '/ws');
  assert.equal(gotMirror[0].source, 'agent');

  // 150ms 内相同 ws+rel 防抖合并
  t = 1100;
  assert.equal(hubMain.notify({ rel: 'src/a.js', ws: '/ws', source: 'agent' }), false);
  assert.equal(gotMirror.length, 1);

  // 不同路径或超过防抖窗口正常送达
  assert.equal(hubMain.notify({ rel: 'src/b.js', ws: '/ws', source: 'user' }), true);
  assert.equal(gotMirror.length, 2);

  t = 1300;
  assert.equal(hubMain.notify({ rel: 'src/b.js', ws: '/ws', source: 'user' }), true);
  assert.equal(gotMirror.length, 3);

  hubMain.close();
  hubMirror.close();
});

test('createFsSyncHub：无 BroadcastChannel 时静默空操作不抛错', () => {
  const hub = createFsSyncHub({ createChannel: null });
  const off = hub.subscribe(() => {});
  assert.equal(hub.notify({ rel: 'a.txt' }), false);
  off();
  hub.close();
});

test('shouldRefreshCloudFilesOnVisible：隐藏/加载中不刷；上次失败立刻补刷；正常间隔 ≥3s 切回前台补刷', () => {
  assert.equal(shouldRefreshCloudFilesOnVisible({ hidden: true, lastLoadedAt: 1000, now: 9000 }), false);
  assert.equal(shouldRefreshCloudFilesOnVisible({ hidden: false, loading: true, lastLoadedAt: 1000, now: 9000 }), false);
  assert.equal(shouldRefreshCloudFilesOnVisible({ hidden: false, loading: false, lastLoadFailed: true, lastLoadedAt: 0, now: 1200 }), true);
  assert.equal(shouldRefreshCloudFilesOnVisible({ hidden: false, loading: false, lastLoadedAt: 5000, now: 7000 }), false);
  assert.equal(shouldRefreshCloudFilesOnVisible({ hidden: false, loading: false, lastLoadedAt: 5000, now: 8000 }), true);
});
