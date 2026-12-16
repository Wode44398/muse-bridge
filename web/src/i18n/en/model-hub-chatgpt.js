// 英文界面文案 · model-hub-chatgpt（模型中心的「ChatGPT 订阅」服务：添加页的登录面板 HsChatgptLogin、账号面板 HsChatgptConn、
// chatgptKit 的状态与报错、首页行上的提醒）（键 = 中文原文，见 lib/i18n.js）
// 套餐额度 = Plan usage（GLOSSARY「订阅额度 / 账号额度」）；「Continue with ChatGPT」是官方规范的按钮文案，源码里直接写英文
export default {
  // —— 入口与登录面板 ——
  'ChatGPT 订阅': 'ChatGPT plan',
  '登录即用，无需 Key': 'Sign in, no key needed',
  // 添加页快捷选择里同排的「Vertex AI」卡（整台服务器一份 Google 云凭据）
  '已接入': 'Connected',
  '套餐额度与 ChatGPT、Codex 共享。需要 Plus、Pro 等付费套餐。': 'Plan usage is shared with ChatGPT and Codex. Requires a paid plan such as Plus or Pro.',
  '使用 {email} 重新登录后即可继续使用额度。': 'Sign in again as {email} to keep using its plan usage.',
  '改用 API Key 接入': 'Use an API key instead',
  '正在打开登录页…': 'Opening the sign-in page…',
  '请在新打开的页面中登录并授权': 'Sign in and allow access on the page that opened',
  '正在完成登录…': 'Finishing sign-in…',
  '{n} 分钟内有效': { one: 'Expires in {n} minute', other: 'Expires in {n} minutes' },
  '请使用 {email} 登录。': 'Sign in as {email}.',
  '登录后若浏览器停留在无法打开的 127.0.0.1 页面，请将其完整地址粘贴到此处':
    'If the browser stays on a 127.0.0.1 page that won’t load after sign-in, paste its full address here',
  '登录已过期，请重新开始': 'Sign-in expired. Start again.',
  '你正在使用 ChatGPT 套餐额度': 'You’re using your ChatGPT plan usage',
  '在 ChatGPT 设置中管理用量': 'Manage usage in ChatGPT settings',
  '这个账号没有能用的模型': 'This account has no models available',
  '此账号暂无可用模型': 'This account has no models available',

  // —— 登录报错（chatgptKit.loginErrText / pasteProblem）——
  '已在登录页拒绝授权': 'You declined access on the sign-in page',
  '该账号未授权使用套餐额度': 'This account hasn’t granted access to its plan usage',
  '该账号无法使用套餐额度，需要付费套餐': 'This account can’t use plan usage. A paid plan is required.',
  '登录已过期': 'Sign-in expired',
  '登录未完成': 'Sign-in didn’t finish',
  '请先粘贴地址': 'Paste the address first',
  '地址格式不正确。请从地址栏复制以 http://127.0.0.1 开头的完整地址。':
    'Invalid address. Copy the full address that starts with http://127.0.0.1 from the address bar.',

  // —— 账号面板（HsChatgptConn）与账号状态 ——
  'ChatGPT 账号': 'ChatGPT account',
  '多账号使用策略': 'Account rotation',
  '重新登录': 'Sign in again',
  '启用此账号': 'Enable this account',
  '至少需保留一个账号。如需移除，请删除此服务。': 'Keep at least one account. To remove it, delete this provider.',
  '添加 ChatGPT 账号': 'Add ChatGPT account',
  '管理用量': 'Manage usage',
  '移除账号「{name}」？': 'Remove account “{name}”?',
  '该账号的登录凭据将一并失效，再次使用需重新登录。': 'Its sign-in will be revoked. You’ll need to sign in again to use it.',
  '已移除账号': 'Account removed',
  '已添加 {email}': 'Added {email}',
  '{email} 已重新登录': '{email} signed in again',
  '需要重新登录': 'Needs to sign in again',
  '凭据缺失，需要重新登录': 'Credentials missing. Sign in again.',
  '未授权套餐额度': 'Plan usage not granted',
  '{email} 等 {n} 个账号': { one: '{email}', other: '{n} accounts, including {email}' },

  // —— 首页行上的提醒 ——
  '要重新登录': 'Needs to sign in again',
  '{n} 个账号需要重新登录': { one: '{n} account needs to sign in again', other: '{n} accounts need to sign in again' },
  '{n} 个账号未授权套餐额度': { one: '{n} account hasn’t granted plan usage', other: '{n} accounts haven’t granted plan usage' },
  '账号已全部停用': 'All accounts disabled',
  '{n} 个账号冷却中': { one: '{n} account cooling down', other: '{n} accounts cooling down' },

  // —— 服务端发来、经 tr() 显示的（runtime/model-hub/chatgpt 的账号状态与登录报错）——
  '这个账号的登录凭据不见了，请重新登录': 'This account’s sign-in credentials are missing. Sign in again.',
  '此账号的登录凭据缺失，请重新登录': 'This account’s sign-in credentials are missing. Sign in again.',
  '这个账号没有授权使用 ChatGPT 套餐额度，请重新登录并同意': 'This account hasn’t granted access to its ChatGPT plan usage. Sign in again and allow it.',
  '此账号未授权使用 ChatGPT 套餐额度，请重新登录并授权': 'This account hasn’t granted access to its ChatGPT plan usage. Sign in again and allow it.',
  '没有这次登录（可能已过期），请重新开始': 'This sign-in doesn’t exist or has expired. Start again.',
  '此次登录不存在或已过期，请重新开始': 'This sign-in doesn’t exist or has expired. Start again.',
  '这个 ChatGPT 订阅服务已经被删掉了': 'This ChatGPT plan provider has been deleted',
  '该 ChatGPT 订阅服务已删除': 'This ChatGPT plan provider has been deleted',
  '没有这个 ChatGPT 订阅服务': 'ChatGPT plan provider not found',
  '未找到该 ChatGPT 订阅服务': 'ChatGPT plan provider not found',
  '这个账号已经从服务里删掉了': 'This account has been removed from the provider',
  '该账号已从服务中移除': 'This account has been removed from the provider',
  '这个服务里没有这个账号': 'Account not found in this provider',
  '该服务中未找到此账号': 'Account not found in this provider',
  '这次登录是给已有服务加账号的，不能用来新建服务': 'This sign-in is for adding an account to an existing provider and can’t create a new one',
  '此次登录用于向已有服务添加账号，无法用于新建服务': 'This sign-in is for adding an account to an existing provider and can’t create a new one',
  '这次登录失败了': 'Sign-in failed',
  '登录失败': 'Sign-in failed',
  '还没登录完成': 'Sign-in isn’t finished yet',
  '尚未完成登录': 'Sign-in isn’t finished yet',
};
