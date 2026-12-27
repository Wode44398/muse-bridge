// 登记全部操作（各文件 import 即登记），并定目录里各组的先后。
import { setGroupOrder, allOps } from '../registry.mjs';
import './core.mjs';
import './manual.mjs';
import './chat.mjs';
import './collab.mjs';
import './collab-memory.mjs';
import './settings.mjs';
import './model-hub.mjs';
import './dispatch.mjs';
import './files.mjs';
import './share.mjs';
import './routines.mjs';
import './media.mjs';
import './studio.mjs';
import './studio-config.mjs';
import './devices.mjs';
import './perf.mjs';
import './ui.mjs';
import './modules.mjs';
import './server.mjs';
import './keys.mjs';
import './plugins.mjs';
import './feedback.mjs';
import './api.mjs';

setGroupOrder(['core', 'projects', 'sessions', 'chat', 'collab', 'settings', 'hub', 'dispatch', 'files', 'routines', 'media', 'studio', 'studio_config', 'devices', 'perf', 'ui', 'modules', 'server', 'plugins', 'keys', 'feedback', 'api']);

// 属于可关的内置功能（插件）的整组操作：功能关着时一律报「这台服务器关着」，不用逐条写 need。
const GROUP_PLUGIN = { routines: 'routines', devices: 'devices', perf: 'perf-watch' };
for (const op of allOps()) {
  const pid = GROUP_PLUGIN[op.group];
  if (pid && !op.need.includes('plugin:' + pid)) op.need = [...op.need, 'plugin:' + pid];
}
