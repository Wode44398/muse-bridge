// 安装脚本用：这台机器上成员沙箱用不用得了。跑的就是服务端启动时那一套自检，免得两边判断不一。
// 在一个临时数据目录里跑（BRIDGE_DATA_ROOT 指过去，跑完由安装脚本删），不碰真的配置。用得了退出码 0；用不了 1，最后一行是原因。
import { rmSync } from 'node:fs';

// 从 shell 继承来的不算数：服务单元里没有它们，有的还会把自检带到真的目录里去
for (const k of Object.keys(process.env)) if ((k.startsWith('BRIDGE_') && k !== 'BRIDGE_DATA_ROOT') || k === 'RUNTIME_DIRECTORY') delete process.env[k];
Object.assign(process.env, { BRIDGE_AUDIENCE: 'shared', BRIDGE_MEMBER_BOX: '1' });
let code = 1;
try {
  const { checkBox } = await import('../../src/runtime/member-box.mjs');
  const { runDir } = await import('../../src/runtime/member-box/run-dir.mjs');
  const st = await checkBox();
  code = st.state === 'ready' ? 0 : 1;
  console.log(st.reason || st.state);
  try { rmSync(runDir(), { recursive: true, force: true }); } catch {}
} catch (e) { console.log(e?.message || String(e)); }
process.exit(code);
