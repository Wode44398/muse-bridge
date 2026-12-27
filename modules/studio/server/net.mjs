// 替谁、用哪个服务去连上游 → undici dispatcher（undefined = 服务进程自己的出口，不加限制）。规则见 src/runtime/public-net.mjs：
//   · 成员自己填的服务：只连公网；
//   · 成员在用管理员共享的服务：管理员配的那个地址照常（本机、局域网里的都算），上游另外回的地址不许落在内网；
//   · 管理员自己用：不加限制。
import { lentDispatcher, publicDispatcher } from '@bridge/core/runtime/public-net.mjs';
import { isMemberOwner } from './providers.mjs';

export const dispatcherFor = (provider, owner) => (isMemberOwner(provider.owner) ? publicDispatcher()
  : isMemberOwner(owner) ? lentDispatcher([provider.baseUrl]) : undefined);
