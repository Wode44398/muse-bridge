// 哪些 Claude 进程的环境变量里拿着成员自己的令牌。服主收回「登录自己的账号」时要当场停掉：令牌直连官方，
// 没有哪道门能中途拦下，进程活着就还在用。
const running = new Set();
/** 起来时登记，回注销函数。 */
export function trackOwnProcess(kill) { running.add(kill); return () => { running.delete(kill); }; }
export function killOwnProcesses() { const all = [...running]; for (const kill of all) { try { kill(); } catch {} } return all.length; }
