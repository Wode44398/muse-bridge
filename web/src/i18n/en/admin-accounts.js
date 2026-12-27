// 英文界面文案 · 服务端控制台「用户」页：给别人用（多用户开关）、隔离等级、完全信任档、账号生命周期（开源路线 S2-2 / S2-3 / S2-4）
// 键 = 中文原文（见 lib/i18n.js）。后半段是这几项功能的服务端报错（tr() 显示在这几页的 toast 里）。
// 档位译名：普通 = Standard（沿用），完全信任 = Full trust（2026-10-22 起取代 Pro）。
export default {
  // —— 给别人用 / 隔离等级（SaAccess.svelte）——
  '共享': 'Sharing',
  '多用户模式': 'Multi-user mode',
  '启用多用户模式？': 'Enable multi-user mode?',
  '启用后，可发放邀请码供其他用户注册，每位用户拥有独立的目录与对话。此服务器仅支持逻辑隔离：普通档用户（无命令行）之间互不可见；完全信任档用户可读取服务器上所有用户的数据与全部凭据，等同管理员。邀请码默认为普通档。重启服务器后生效。': 'Once enabled, you can create invite codes so others can sign up. Each user gets their own folder and chats. This server only provides logical isolation: Standard users (no shell) can’t see each other, while Full trust users can read every user’s data and all credentials on the server, the same as an admin. Invite codes are Standard by default. Takes effect after the server restarts.',
  '启用': 'Enable',
  '停用多用户模式？': 'Disable multi-user mode?',
  '停用后，除服务账号外，其他用户将无法登录；已有账号与数据将保留，重新启用后即可恢复。重启服务器后生效。': 'Other users won’t be able to sign in, but service accounts still can. Existing accounts and data are kept and come back when you enable it again. Takes effect after the server restarts.',
  '已保存，重启服务器后生效': 'Saved. Takes effect after the server restarts.',
  '已启用，重启服务器后生效': 'Enabled. Takes effect after the server restarts.',
  '已停用，重启服务器后生效': 'Disabled. Takes effect after the server restarts.',
  '重启服务器': 'Restart the server',
  '此服务器未由守护进程托管，请在服务器所在电脑的托盘菜单「本机服务端」中重启，或在服务器上手动重启。': 'No supervisor manages this server. Restart this computer’s server from the system tray, or restart it manually on the server.',
  '空闲时重启': 'Restart when idle',
  '隔离等级：{level}': 'Isolation level: {level}',
  '逻辑隔离': 'Logical isolation',
  '进程隔离': 'Process isolation',
  '容器隔离': 'Container isolation',
  '完全信任档：可使用命令行、终端与浏览器，与服务器运行于同一系统账户，可读取服务器上所有用户的对话、文件与全部凭据（账号池令牌、各服务商 API Key），等同管理员。仅授予你完全信任的人。': 'Full trust: shell, terminal, and browser, running under the same system account as the server. These users can read every user’s chats, files, and all credentials on the server (account pool tokens and API keys), the same as an admin. Grant it only to people you fully trust.',
  '原生 Windows 仅支持逻辑隔离；进程隔离与容器隔离（Linux）尚未支持，支持后完全信任档将在沙箱中运行。':
    'Native Windows can only provide logical isolation. Process and container isolation (Linux) aren’t available yet; until they are, Full trust isn’t sandboxed.',
  '进程隔离与容器隔离尚未支持：当前 Docker 镜像中所有成员使用同一系统用户，仅与宿主机隔离。':
    'Process and container isolation aren’t available yet. In the current Docker image every member runs as the same system user, so members are isolated from the host but not from each other.',
  '进程隔离与容器隔离尚未支持：所有成员与服务器运行于同一系统账户，彼此之间仅有逻辑隔离。': 'Process and container isolation aren’t available yet. Every member runs under the same system account as the server, so they’re only logically isolated from each other.',
  // 升级前发的、还没用的完全信任（Pro）码
  '旧版完全信任邀请码': 'Older Full trust invite codes',
  '{n} 个旧版完全信任邀请码尚未使用': { one: '{n} older Full trust invite code hasn’t been used', other: '{n} older Full trust invite codes haven’t been used' },
  '这些邀请码不会过期，发放时也未经过「等同管理员」的确认：任何持有者都可注册拥有命令行、可读取所有用户数据与凭据的账号。如不再需要，请作废。':
    'These codes never expire and were created without confirming that Full trust is the same as admin. Anyone who has one can sign up for an account with shell access that can read everyone’s data and credentials. Revoke them if you no longer need them.',
  '全部作废': 'Revoke all',
  '作废旧版完全信任邀请码？': 'Revoke older Full trust invite codes?',
  '作废后，这 {n} 个邀请码将无法再用于注册；已用其注册的账号不受影响。如需邀请他人，请重新生成（新邀请码 7 日内有效，默认为普通档）。':
    { one: '{n} code will stop working for sign-up. Accounts already created with it aren’t affected. To invite someone, create a new code (valid for 7 days, Standard by default).', other: '{n} codes will stop working for sign-up. Accounts already created with them aren’t affected. To invite someone, create a new code (valid for 7 days, Standard by default).' },
  '{n} 个邀请码作废失败': { one: 'Couldn’t revoke {n} code', other: 'Couldn’t revoke {n} codes' },
  '{n} 个账号确认失败': { one: 'Couldn’t confirm {n} account', other: 'Couldn’t confirm {n} accounts' },
  '待确认的完全信任账号': 'Full trust accounts to review',
  '这些账号创建于档位更名为「完全信任」之前（Pro 档或未设置档位），不会自动降级。请逐个确认保留，或在「管理」中降为普通档。':
    'These accounts were created before the tier was renamed Full trust (Pro, or no tier set). They won’t be downgraded automatically. Confirm each one, or downgrade it to Standard under “Manage”.',
  '全部确认保留完全信任？': 'Keep Full trust for all of them?',
  '{names} 将继续拥有命令行权限，可读取服务器上所有用户的数据与全部凭据。请仅确认你完全信任的人；如有疑虑，请在下方对应用户的「管理」中降为普通档。':
    '{names} will keep shell access and can read everyone’s data and every credential on the server. Only confirm people you fully trust; for anyone you’re unsure about, downgrade them to Standard under “Manage” below.',
  '全部确认': 'Confirm all',
  '已确认': 'Confirmed',
  // 「额度与注册」页（SaPolicy.svelte）多用户关着时，指向「用户」页的开关
  '此服务器未启用多用户模式，注册始终关闭；如需开放，请在「用户」页顶部启用「多用户模式」。':
    'Multi-user mode is off on this server, so sign-ups are always closed. To open sign-ups, enable “Multi-user mode” at the top of the Users page.',

  // —— 用户（SaUsers.svelte）——
  '普通': 'Standard',
  '完全信任': 'Full trust',
  '完全信任用户': 'Full trust user',   // 设置页「账户」里自己的身份（Settings.svelte / SettingsDesktop.svelte）
  '待确认': 'Pending',
  '账号 ID：{id}': 'Account ID: {id}',
  '＋ 完全信任邀请码': '＋ Full trust invite',
  '完全信任档可使用命令行、终端和浏览器，这些工具与服务器运行于同一系统账户，可读取服务器上所有用户的对话、文件以及全部凭据（包括账号池令牌与 API Key），权限等同管理员。请仅授予你完全信任的人。': 'Full trust includes a shell, terminal, and browser that run under the server’s system account. They can read every user’s chats and files and every credential on the server, including pool tokens and API keys, the same as an admin. Grant it only to people you fully trust.',
  '授予完全信任': 'Grant Full trust',
  '生成完全信任邀请码？': 'Create a Full trust invite?',
  '新建完全信任账号？': 'Create a Full trust account?',
  '将 {name} 升级为完全信任？': 'Upgrade “{name}” to Full trust?',
  '已将 {name} 升级为完全信任': 'Upgraded “{name}” to Full trust',
  '已将 {name} 降级为普通': 'Downgraded “{name}” to Standard',
  '将 {name} 降级为普通？': 'Downgrade “{name}” to Standard?',
  '命令行权限将立即收回：该用户运行中的对话将中止，侧栏终端和浏览器将关闭。账号、对话和文件均保留，之后可再次升级。':
    'Shell access is removed right away: their running chats will stop, and their side-panel terminal and browser will close. Their account, chats, and files are kept, and you can upgrade them again later.',
  '降级': 'Downgrade',
  '保留 {name} 的完全信任？': 'Keep Full trust for “{name}”?',
  '保留完全信任': 'Keep Full trust',
  '升级为完全信任（开放命令行）': 'Upgrade to Full trust (shell access)',
  '完全信任（有命令行）': 'Full trust (shell access)',
  '完全信任（有命令行）单次邀请码，注册时填入：': 'Single-use Full trust invite code (shell access). Enter it when signing up:',
  '停用 {name}？': 'Disable “{name}”?',
  '该用户将立即退出登录，运行中的对话将中止，已登记的电脑将断开连接。数据均保留，重新启用后可恢复登录与电脑连接。':
    'They’ll be signed out right away, their running chats will stop, and their registered computers will disconnect. Their data is kept, and they can sign in and use their computers again once you enable the account.',
  '停用': 'Disable',
  '修改登录名': 'Change username…',
  '修改 {name} 的登录名': 'Change the username for “{name}”',
  '仅修改登录名，该用户的对话、文件、设备与用量不受影响。下次登录时需使用新登录名。':
    'Only the username changes. This user’s chats, files, devices, and usage aren’t affected. They’ll need to use the new username the next time they sign in.',
  '新登录名（字母 / 数字 / _ -）': 'New username (letters, numbers, _ -)',
  '新登录名不能为空': 'Enter a new username',
  '改名': 'Rename',
  '重命名': 'Rename',
  '已将登录名修改为 {name}': 'Username changed to “{name}”',
  '该用户将立即退出登录，运行中的对话将中止；其登记的电脑、端口转发、已用邀请记录与用量将一并删除。该账号 ID 不再复用，同名用户重新注册无法获取其任何数据。':
    'This user will be signed out immediately and their running chats will stop. Their registered computers, port forwards, used invite records, and usage will also be deleted. This account ID is never reused, so someone who signs up later with the same name can’t access any of its data.',
  '同时删除对话、文件与媒体（不可恢复）': 'Also delete their chats, files, and media (can’t be undone)',
  '归档数据：将该用户的整个目录移至 _archive 文件夹，仅管理员可访问': 'Archive data: move this user’s whole folder to _archive, accessible only to admins',
  '删除并归档': 'Delete and archive',
  '已删除 {name}，数据已归档': 'Deleted “{name}” and archived their data',
  '已删除 {name}，但数据处理未完成：{reason}': 'Deleted “{name}”, but their data wasn’t fully handled: {reason}',
  '已删除 {name}。该用户仍有页面处于打开状态，断开连接后数据将自动归档。': 'Deleted “{name}”. They still have a page open; their data will be archived once it disconnects.',
  '已删除 {name}。该用户仍有页面处于打开状态，断开连接后数据将自动删除。': 'Deleted “{name}”. They still have a page open; their data will be deleted once it disconnects.',
  '作废': 'Revoke',
  '已作废': 'Revoked',
  '已过期': 'Expired',
  '{date} 到期': 'Expires {date}',
  '{date} 前有效': 'Valid until {date}',
  '旧版邀请码，永不过期': 'Older invite code with no expiry',
  '旧版 · 永久有效 · 等同管理员': 'Legacy · Never expires · Admin-level',
  '升级前生成的完全信任邀请码，永不过期；用其注册的账号将立即获得命令行权限，等同管理员。如不再需要，请作废。':
    'A Full trust code created before the upgrade. It never expires, and signing up with it gives shell access right away, the same as an admin. Revoke it if you no longer need it.',

  // —— 服务端报错（users.mjs / routes/admin-accounts.mjs / runtime/account-lifecycle.mjs / routes/auth.mjs）——
  '完全信任等同管理员：有命令行，能读到服务器上所有人的数据和全部凭据。确认后再给':
    'Full trust is equivalent to admin access: shell access, plus every user’s data and every credential on the server. Confirm before granting it.',
  '「完全信任」等同于管理员权限，可使用命令行，并可读取服务器上所有用户的数据与全部凭据。请确认后再授予。': 'Full trust is equivalent to admin access: shell access, plus every user’s data and every credential on the server. Confirm before granting it.',
  '该用户名已被占用': 'That username is unavailable',
  '分配账号 id 失败，请重试': 'Couldn’t assign an account ID. Try again.',
  '分配账号 ID 失败，请重试': 'Couldn’t assign an account ID. Try again.',
  '这个账号不是完全信任档': 'This account doesn’t have Full trust',
  '该账号不属于「完全信任」档位': 'This account doesn’t have Full trust',
  '没有这个邀请码': 'Invite code not found',
  '未找到该邀请码': 'Invite code not found',
  '这个邀请码已经用过了': 'This invite code has already been used',
  '该邀请码已被使用': 'This invite code has already been used',
  '邀请码无效、已过期或已被使用': 'The invite code is invalid, expired, or already used',
  '缺少 multiUser（true / false）': 'multiUser is missing (true / false)',
  '「给别人用」由部署方管理，这里改不了：{hint}': 'Multi-user settings are managed by the deployment and can’t be changed here: {hint}',
  '多用户设置由部署方管理，此处无法修改：{hint}': 'Multi-user settings are managed by the deployment and can’t be changed here: {hint}',
  '读不了 config.json，没有改：{reason}': 'Couldn’t read config.json, so nothing was changed: {reason}',
  '无法读取 config.json，未作任何更改：{reason}': 'Couldn’t read config.json, so nothing was changed: {reason}',
  '写 config.json 失败：{reason}': 'Couldn’t write config.json: {reason}',
  '写入 config.json 失败：{reason}': 'Couldn’t write config.json: {reason}',
  '账号目录不在用户根下，没有动它': 'The account folder isn’t inside the users folder and was kept',
  '账号目录不在用户根目录下，已保留': 'The account folder isn’t inside the users folder and was kept',
  '归档失败（目录被占用？）：{reason}': 'Couldn’t archive the folder (it may be in use): {reason}',
  '归档失败，目录可能被占用：{reason}': 'Couldn’t archive the folder (it may be in use): {reason}',
  '没删干净（文件被占用？），剩下的在 {path}': 'Some files couldn’t be deleted (they may be in use) and remain in {path}',
  '部分文件删除失败，可能被占用，剩余文件位于 {path}': 'Some files couldn’t be deleted (they may be in use) and remain in {path}',
  '这台电脑已被吊销：重新登录后才能再登记': 'This computer was revoked. Sign in again to register it.',
  '此电脑已被吊销，请重新登录后再登记': 'This computer was revoked. Sign in again to register it.',
};
