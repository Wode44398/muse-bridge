// 英文界面文案 · 扫码配对（开源路线 S1-2：电脑出码、手机扫码换自己的会话）
// 来源：lib/connectPair.js、components/PairScan.svelte（配对码那一半）、components/ServerConfig.svelte（App 首屏）、
// components/pairing/*（出示卡、控制台卡）、两套设置页与登录框里的入口；以及服务端 routes/pair.mjs、runtime/pair-connect.mjs
// 回到界面的报错（tr() 运行时匹配）。
export default {
  // ——— App 首屏（ServerConfig）———
  '连接你的 bridge 服务器': 'Connect to your bridge server',
  '在已经登录 bridge 的电脑上出示配对二维码，用这台手机扫一下就连上了：':
    'Show a pairing QR code on a computer that’s signed in to bridge, then scan it with this phone to connect:',
  '桌面客户端：「设置 › 连接与更新 › 手机扫码连接」，本机服务端的托盘「访问信息」里也有':
    'Desktop app: Settings → Connection & updates → Connect a phone, or Access details in the local server’s tray menu',
  '网页版：「设置 › 关于 › 让另一台设备扫码连接」': 'Web version: Settings → About → Let another device scan to connect',
  '装在 Linux 上的服务器：在服务器终端运行 bridgectl pair': 'Server installed on Linux: run bridgectl pair in a terminal on the server',
  '扫码登录': 'Sign in with QR code',
  '手动填写地址（有账号密码 / 配对码）': 'Enter the address manually (with a username and password, or a pairing code)',
  '或者手动填写': 'Or enter it manually',
  '服务器地址，例如：192.168.1.5:8787': 'Server address, e.g. 192.168.1.5:8787',
  '8 位配对码或访问令牌': '8-digit pairing code or access token',
  '配对码和地址显示在电脑上的二维码旁边，3 分钟内有效。不填配对码也能先连上，进去再登录。':
    'The pairing code and address are shown next to the QR code on your computer and are valid for 3 minutes. You can also leave the code blank, connect first and sign in afterwards.',

  // ——— 扫码层（PairScan）———
  '正在打开相机…': 'Opening the camera…',
  '开启手电筒': 'Turn on flashlight',
  '关闭手电筒': 'Turn off flashlight',
  '镜头': 'Lens',
  '无法打开相机。请重试，或从相册选择二维码截图。': 'Couldn’t open the camera. Try again, or choose a screenshot of the QR code from your gallery.',
  '对准电脑上显示的配对二维码': 'Point at the pairing QR code on your computer',
  '对准网页登录页或电脑上的二维码': 'Point at the QR code on the web sign-in page or on your computer',
  '此二维码不是 The Bridge 配对二维码': 'This isn’t a pairing QR code for The Bridge',
  '此二维码用于网页登录，请先连接服务器并登录，再扫描': 'This is a web sign-in QR code. Connect to the server and sign in first, then scan it.',
  '连接此手机': 'Connect this phone',
  '此手机将连接到下方服务器，并以出示二维码的账号登录；当前登录将被替换。':
    'This phone will connect to the server below and sign in as the account that showed the QR code. Your current sign-in will be replaced.',
  '此手机将连接到下方服务器，并以出示二维码的账号登录。':
    'This phone will connect to the server below and sign in as the account that showed the QR code.',
  '请仅扫描本人电脑上显示的二维码。': 'Only scan QR codes shown on your own computer.',
  '使用配对码登录': 'Sign in with a pairing code',
  '此浏览器将以出示二维码的账号登录。': 'This browser will sign in as the account that showed the QR code.',
  '此浏览器将改为以出示二维码的账号登录；当前账号（{ident}）将退出登录。':
    'This browser will switch to the account that showed the QR code. The current account ({ident}) will be signed out.',
  '仅在你刚用此设备扫描本人电脑上的二维码时点击「连接」；如果是他人发来的链接，请点击「取消」。':
    'Tap “Connect” only if you just scanned a QR code on your own computer with this device. If someone sent you this link, tap “Cancel”.',
  '正在连接…': 'Connecting…',
  '已连接': 'Connected',
  '已以管理员身份登录 {host}。': 'Signed in to {host} as admin.',
  '已以 {user} 的身份登录 {host}。': 'Signed in to {host} as {user}.',

  // ——— 兑换失败 / 网页落地（lib/connectPair.js）———
  '无法连接二维码中的地址。请确认手机与电脑已连接到同一 Wi-Fi，且电脑上的 Bridge 正在运行。':
    'Can’t reach the address in the QR code. Make sure your phone and computer are on the same Wi-Fi and The Bridge is running on the computer.',
  '该地址上的服务器与生成配对码的服务器不一致，配对码未发送。局域网中可能有其他 Bridge 服务器。':
    'The server at this address isn’t the one that generated the pairing code, so the code wasn’t sent. Another Bridge server may be running on your network.',
  '配对码已过期或已使用，请在电脑上刷新后重试': 'The pairing code has expired or was already used. Refresh it on your computer and try again.',
  '尝试次数过多，请稍后重试': 'Too many attempts. Try again later.',
  '服务器版本过旧，不支持扫码配对': 'This server is too old for QR pairing',
  '访问令牌无效。如需使用配对码，请输入电脑上二维码旁的 8 位数字。':
    'Invalid access token. To use a pairing code instead, enter the 8-digit number next to the QR code on your computer.',
  '配对码是 8 位数字，请对照电脑上显示的配对码重新输入': 'The pairing code has 8 digits. Check the code on your computer and enter it again.',

  // ——— 出示卡（ConnectQr）与入口 ———
  '添加设备': 'Add a device',
  '扫码切换服务器': 'Switch servers with QR code',
  '收起二维码': 'Hide QR code',
  '手机 App 首屏「扫码连接」扫一下就连上这台服务器，并以你现在的身份登录；不用抄地址和令牌。':
    'Tap Scan to connect on the phone app’s first screen to connect to this server and sign in as you, without copying addresses or tokens.',
  '以管理员身份登录': 'Signs in as admin',
  '以 {user} 的身份登录': 'Signs in as {user}',
  '撤销失败': 'Couldn’t revoke',
  '已撤销': 'Revoked',
  '已连接：{device}': 'Connected: {device}',
  '再连一台': 'Connect another',
  '连接其他设备': 'Connect another',
  '不是你？撤销': 'Revoke connection',
  '撤销连接': 'Revoke connection',
  '已撤销这次连接': 'Connection revoked',
  '已撤销此连接': 'Connection revoked',
  '该设备的登录已失效。': 'That device’s sign-in is no longer valid.',
  '要收回那台设备的登录：去控制台「管理员登录」或「设备」里单独吊销。':
    'To revoke that device’s sign-in, go to “Admin sign-in” or “Devices” in Server admin.',
  '如需撤销该设备的登录，请在「服务器管理」的「管理员登录」或「全部成员设备」中吊销。': 'To revoke that device’s sign-in, go to “Admin sign-in” or “All members’ devices” in Server admin.',
  '如需撤销该设备的登录，请在「设置 › 账户」中修改密码。修改后，其他设备将全部退出登录。':
    'To revoke that device’s sign-in, change your password in Settings → Account. This signs out all your other devices.',
  '重新生成': 'Regenerate',
  '没出成二维码': 'Couldn’t generate QR code',
  '生成二维码失败': 'Couldn’t generate QR code',
  '{t} 后换新码': 'Refreshes in {t}',
  '{t} 后刷新': 'Refreshes in {t}',
  '这台服务器只允许本机访问，手机连不上：先打开公网访问，或允许局域网连接，再出码。':
    'This server only accepts connections from this computer, so phones can’t reach it. Turn on public access or allow LAN connections, then show the code again.',
  '此服务器仅允许本机访问，手机无法连接。请开启公网访问或允许局域网连接后，再生成二维码。': 'This server only accepts connections from this computer, so phones can’t reach it. Turn on public access or allow LAN connections, then show the code again.',
  '手机会连到 {host}': 'The phone will connect to {host}',
  '手机将连接到 {host}': 'The phone will connect to {host}',
  '在手机 The Bridge App 首屏点击「扫码登录」扫描。未安装 App 时，用相机扫码可打开网页版；也可在 App 中输入地址和配对码。': 'Tap “Sign in with QR code” on the first screen of The Bridge app on your phone. Without the app, scan with your camera to open the web version. You can also enter the address and pairing code in the app.',
  '请仅使用本人设备扫码，扫码者将以你的身份登录。': 'Only scan with your own devices. Anyone who scans it signs in as you.',
  '仅限本人设备扫描，扫码的设备将以你的身份登录。3 分钟内有效，仅可使用一次。':
    'Scan only with your own devices. The device that scans it signs in as you. Valid for 3 minutes, one-time use.',
  '显示二维码': 'Show QR code',
  '二维码 配对码 手机 扫码连接 扫码登录 连接 App': 'QR code pairing code phone scan connect sign in app',

  // ——— 控制台「接入新手机」（SaPairCard）———
  '接入新手机': 'Connect a new phone',
  '配对失败': 'Pairing failed',
  '触发限流': 'Rate limited',
  '配对码错误': 'Incorrect pairing code',
  '二维码无效': 'Invalid QR code',
  '生成二维码的登录已失效': 'The sign-in that generated the code is no longer valid',
  '同一来源失败次数过多，已封禁 15 分钟': 'Too many failures from one source, blocked for 15 minutes',
  '数字配对码错误次数过多，已暂停 10 分钟': 'Too many incorrect pairing codes, code entry paused for 10 minutes',
  '另有 {n} 次失败未逐条记录': { one: '{n} more failed attempt not logged individually', other: '{n} more failed attempts not logged individually' },

  // ——— 服务端报错（routes/pair.mjs、runtime/pair-connect.mjs，tr() 运行时匹配）———
  '只有登录的账号能出配对码': 'Only signed-in accounts can create pairing codes',
  '仅已登录账号可生成配对码': 'Only signed-in accounts can create pairing codes',
  '配对码领得太频繁，请稍后再试': 'Pairing codes are being created too often. Try again later.',
  '配对码生成过于频繁，请稍后重试': 'Pairing codes are being created too often. Try again later.',
  '尝试次数过多，请 15 分钟后再试': 'Too many attempts. Try again in 15 minutes.',
  '尝试次数过多，请 15 分钟后重试': 'Too many attempts. Try again in 15 minutes.',
  '数字配对码暂时停用（失败太多），请改用扫码，或 10 分钟后再试': 'Pairing codes are paused after too many failures. Scan the QR code instead, or try again in 10 minutes.',
  '失败次数过多，数字配对码已暂停使用。请改用扫码，或 10 分钟后重试。': 'Pairing codes are paused after too many failures. Scan the QR code instead, or try again in 10 minutes.',
  '配对码不对或已过期，请看电脑上显示的最新配对码': 'Wrong or expired pairing code. Check the latest code on your computer.',
  '配对码错误或已过期，请查看电脑上显示的最新配对码': 'Wrong or expired pairing code. Check the latest code on your computer.',
  '配对二维码无效，请在电脑上刷新后重扫': 'This pairing QR code is invalid. Refresh it on your computer and scan again.',
  '配对二维码无效，请在电脑上刷新后重新扫描': 'This pairing QR code is invalid. Refresh it on your computer and scan again.',
  '配对码已过期，请在电脑上刷新后重试': 'The pairing code has expired. Refresh it on your computer and try again.',
  '这个配对码已经用过或被作废了，请在电脑上刷新后重试': 'This pairing code has already been used or revoked. Refresh it on your computer and try again.',
  '该配对码已使用或已作废，请在电脑上刷新后重试': 'This pairing code has already been used or revoked. Refresh it on your computer and try again.',
  '出示这个配对码的登录已失效，请在电脑上重新登录后再出码': 'The sign-in that created this pairing code is no longer valid. Sign in again on your computer and create a new code.',
  '生成该配对码的登录已失效，请在电脑上重新登录后生成新的配对码': 'The sign-in that created this pairing code is no longer valid. Sign in again on your computer and create a new code.',
  '发放登录失败：{reason}': 'Couldn’t issue sign-in credentials: {reason}',
  '登录凭据签发失败：{reason}': 'Couldn’t issue sign-in credentials: {reason}',
  '发放登录失败': 'Couldn’t issue sign-in credentials',
  '登录凭据签发失败': 'Couldn’t issue sign-in credentials',
  '这个实例只允许本机访问，用不着配对': 'This instance only accepts connections from this computer, so it doesn’t need pairing',
  '此实例仅允许本机访问，无需配对': 'This instance only accepts connections from this computer, so it doesn’t need pairing',
  '这次配对已经撤销不了了：去「管理员登录」或「设备」里单独吊销那台设备': 'This pairing can no longer be revoked. Revoke that device in “Admin sign-in” or “Devices”.',
  '本次配对已无法撤销。请在「服务器管理」的「管理员登录」或「全部成员设备」中吊销该设备。': 'This pairing can no longer be revoked. Revoke that device under Admin sign-ins or All members’ devices in Server admin.',
  '本次配对已无法撤销。请在「管理员登录」或「设备」中吊销该设备。': 'This pairing can no longer be revoked. Revoke that device in “Admin sign-in” or “Devices”.',
  '这次配对已经撤销不了了：在「设置 › 账户」改一次密码，别的设备上的登录会全部下线':
    'This pairing can no longer be revoked. Change your password in Settings → Account to sign out all your other devices.',
  '本次配对已无法撤销。请在「设置 › 账户」中修改密码，其他设备上的登录将全部失效。': 'This pairing can no longer be revoked. Change your password in Settings → Account to sign out all your other devices.',
  '{label}（扫码配对）': '{label} (QR pairing)',
  '本次配对已无法撤销。请在「设置 › 账户 › 已登录的设备（旧版为『服务器管理 › 用户 › 管理员登录』）」或「全部成员设备」中吊销该设备。': 'This pairing can no longer be revoked. Revoke that device in Settings → Account → Signed-in devices (“Server admin → Users → Admin sign-ins” in the old settings) or under All members’ devices.',
};
