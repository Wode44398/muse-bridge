# Idle restart for the maintainer host (admin.ps1 deployment). Replaces the ad-hoc
# %TEMP%\bridge-idle-restart\restart-<tag>.ps1 copies that sessions used to clone.
#
# Busy signal = <root>\live-runs.json (src/runtime/live-runs-file.mjs): every running turn of
# every agent (Claude, Codex, Antigravity, dimensio). The old copies only read inflight-runs.json,
# which tracks Claude turns only -- they restarted the server in the middle of agy / dimensio runs.
#
#   Schedule (returns at once; run it from inside a bridge session, then end the turn):
#     powershell -NoProfile -ExecutionPolicy Bypass -File scripts\idle-restart.ps1 -Schedule -Tag 669
#   The task waits until nothing is running 3 checks in a row, runs admin.ps1 restart-server once,
#   logs to %TEMP%\bridge-idle-restart\log.txt and deletes its own task. It exits early when the
#   8787 server process changed since scheduling (someone else restarted) or another
#   BridgeRestart* task is already waiting (that one restarts onto the same code). 12h cap.
#
#   -SdkVersion x.y.z (Settings > Claude > runtime update, src/runtime/harness-version/claude.mjs):
#   at idle, instead of restart-server: stop-server -> npm install @anthropic-ai/claude-agent-sdk@x.y.z
#   -> node scripts/sdk-contract.mjs -> on any failure put package.json / package-lock.json back and
#   reinstall the old version -> start-server. Progress and outcome go to <root>\harness-update\claude.json
#   (phase installing | done | failed), which the new server reads. This waiter does not give way to
#   plain restart waiters (they give way to it), and keeps waiting when someone else restarts the
#   server in between: the install has not happened yet.
param(
  [string]$Tag = '',
  [switch]$Schedule,
  [int]$StartPid = 0,
  [string]$Root = 'C:\Users\you\claude-bridge',
  [string]$SdkVersion = ''
)
$ErrorActionPreference = 'Continue'
if ($SdkVersion -and $SdkVersion -notmatch '^\d+\.\d+\.\d+$') { Write-Output 'bad -SdkVersion'; exit 2 }
if (-not $Tag) { $Tag = (Get-Date -Format 'MMddHHmm') }
$Tag = ($Tag -replace '[^A-Za-z0-9_-]', '')
$task = 'BridgeRestart' + $Tag
$dir = Join-Path $env:TEMP 'bridge-idle-restart'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$log = Join-Path $dir 'log.txt'
function L($m) { Add-Content -Path $log -Value ("{0:yyyy-MM-dd HH:mm:ss} [restart-{1}] {2}" -f (Get-Date), $Tag, $m) -Encoding utf8 }
function Owner() { $l = @(Get-NetTCPConnection -State Listen -LocalPort 8787 -ErrorAction SilentlyContinue); if ($l.Count) { [int]$l[0].OwningProcess } else { 0 } }
function Waiting() {
  @(Get-ScheduledTask -TaskName 'BridgeRestart*' -ErrorAction SilentlyContinue | Where-Object { $_.TaskName -ne $task -and $_.State -eq 'Running' })
}

if ($Schedule) {
  # @(): a single task comes back unrolled as one CimInstance, whose .Count is empty, so the check used to
  # let a second waiter in whenever exactly one was already waiting.
  $other = @(Waiting)
  if ($other.Count -and -not $SdkVersion) {
    L ("not scheduled: {0} is already waiting and will restart onto the same code" -f $other[0].TaskName)
    Write-Output ("already waiting: {0}" -f $other[0].TaskName)
    exit 0
  }
  $pidNow = Owner
  $self = $MyInvocation.MyCommand.Path
  # conhost --headless: the waiter must own a console that nothing else hosts. With Windows Terminal as
  # the default terminal, a plain "powershell -WindowStyle Hidden" console is handed off to a background
  # "WindowsTerminal.exe -Embedding" process that other console programs share; when that process exits
  # (another console program finishing is enough) every client is closed with it. The waiter then died
  # silently: LastTaskResult 0xC000013A, no "done" line, task left in Ready -- 9 of the 22 schedules
  # between 2026-12-06 and 12-08, some within a minute of starting.
  $tr = "conhost.exe --headless powershell -NoProfile -ExecutionPolicy Bypass -File `"$self`" -Tag $Tag -StartPid $pidNow -Root `"$Root`""
  if ($SdkVersion) { $tr += " -SdkVersion $SdkVersion" }
  schtasks /create /tn $task /sc once /sd 2099/01/01 /st 23:59 /f /tr $tr | Out-Null
  schtasks /run /tn $task | Out-Null
  L ("scheduled; server pid={0}{1}" -f $pidNow, $(if ($SdkVersion) { "; install sdk $SdkVersion" } else { '' }))
  Write-Output ("scheduled {0} (server pid {1}); log: {2}" -f $task, $pidNow, $log)
  exit 0
}

# Number of running turns, or -1 when unknown (treated as busy).
function Busy($serverPid) {
  $n = -1
  # Server older than live-runs.json (first restart onto this code): only the Claude ledger is available.
  if (-not (Test-Path (Join-Path $Root 'live-runs.json'))) { $n = 0 }
  else { try {
    $j = Get-Content (Join-Path $Root 'live-runs.json') -Raw -Encoding utf8 -ErrorAction Stop | ConvertFrom-Json
    $age = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - [double]$j.at
    # Fresh and written by the process that owns 8787 now; otherwise the numbers are stale.
    if ($age -ge 0 -and $age -lt 90000 -and [int]$j.pid -eq $serverPid) { $n = [int]$j.total }
  } catch {} }
  if ($n -lt 0) { return -1 }
  # Claude ledger only for servers without live-runs.json. live-runs counts every unfinished turn (Claude
  # included), while the ledger can hold a leaked entry (a turn that started under a short session id and
  # ended under the full one) that never clears until restart -- it kept the 2026-12-04 restart waiting 4h.
  if (-not (Test-Path (Join-Path $Root 'live-runs.json'))) { try {
    $r = (Get-Content (Join-Path $Root 'inflight-runs.json') -Raw -Encoding utf8 -ErrorAction Stop).Trim()
    if ($r -ne '[]') { $c = ([regex]::Matches($r, '"sessionId"')).Count; if ($c -gt $n) { $n = $c } }
  } catch {} }
  # Antigravity sessions whose turn is over but whose background work is still going (a command moved
  # to the background, a subagent team). A restart kills them with the agy process, and servers older
  # than v8.78 do not count them in live-runs.json. Read agy's own data on disk (scripts/agy-bg-busy.mjs).
  if ($n -eq 0) {
    try {
      $reg = 'file:///' + ((Join-Path $Root 'src\modules\register.mjs') -replace '\\', '/')
      $bg = & node --import $reg (Join-Path $Root 'scripts\agy-bg-busy.mjs') 2>$null | Select-Object -Last 1
      if ("$bg" -match '^\d+$' -and [int]"$bg" -gt 0) { $n = [int]"$bg" }
    } catch {}
  }
  return $n
}

$resultFile = Join-Path $Root 'harness-update\claude.json'
# Progress record for Settings > Claude (keeps "from" written by the server when it scheduled this).
function Result($phase, $msg, $step = '') {
  $prev = $null
  try { $prev = [IO.File]::ReadAllText($resultFile) | ConvertFrom-Json } catch {}
  $o = [ordered]@{ phase = $phase; version = $SdkVersion; from = ''; task = $task; at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); message = "$msg"; step = $step }
  if ($prev -and $prev.from) { $o.from = [string]$prev.from }
  try { New-Item -ItemType Directory -Force -Path (Split-Path $resultFile) | Out-Null; [IO.File]::WriteAllText($resultFile, ($o | ConvertTo-Json -Compress)) } catch {}
}
function SdkNow() {
  try { [string]([IO.File]::ReadAllText((Join-Path $Root 'node_modules\@anthropic-ai\claude-agent-sdk\package.json')) | ConvertFrom-Json).version } catch { '' }
}
function Tail($s) { $t = (("$s" -split "`r?`n") | Where-Object { $_.Trim() } | Select-Object -Last 4) -join ' | '; if ($t.Length -gt 500) { $t.Substring($t.Length - 500) } else { $t } }
# Installing a new version must ask the registry again (--prefer-online). npm caches one version list per
# package, and only the main package's list gets refreshed by the update check: with --prefer-offline the
# stale list of claude-agent-sdk-win32-x64 does not contain the new version yet, and npm drops an optional
# dependency it cannot resolve without an error -- exit 0, no claude.exe. Running it again does not help while the list is stale.
# The server is down meanwhile, so an unresponsive registry must give up quickly (npm waits 5 min x 3 by default).
# Rolling back resolves from the restored lock file, so that one stays on the cache.
function NpmInstall($spec) {
  Remove-Item (Join-Path $Root 'node_modules\.package-lock.json') -Force -ErrorAction SilentlyContinue
  $prefer = if ($spec) { '--prefer-online --fetch-timeout=60000 --fetch-retries=1' } else { '--prefer-offline' }
  $out = & cmd.exe /d /c ("npm install {0} {1} --no-audit --no-fund 2>&1" -f $spec, $prefer) | Out-String
  return @{ code = $LASTEXITCODE; out = $out }
}
function InstallSdk($serverPid) {
  $from = SdkNow
  Result 'installing' ''
  L ("idle, install sdk {0} (now {1}, pid {2})" -f $SdkVersion, $from, $serverPid)
  $bak = Join-Path $dir ('sdk-backup-' + $Tag)
  New-Item -ItemType Directory -Force -Path $bak | Out-Null
  Copy-Item (Join-Path $Root 'package.json') $bak -Force
  Copy-Item (Join-Path $Root 'package-lock.json') $bak -Force
  $out = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Root 'admin.ps1') -Action stop-server 2>&1 | Out-String
  L ("stop-server: {0}" -f $out.Trim())
  for ($i = 0; $i -lt 30 -and (Owner) -ne 0; $i++) { Start-Sleep -Seconds 1 }
  # CLI processes left over from node_modules keep claude.exe locked and npm cannot replace it.
  $nm = (Join-Path $Root 'node_modules').ToLower()
  Get-Process -Name claude -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.ToLower().StartsWith($nm) } | ForEach-Object { try { $_.Kill() } catch {} }
  Start-Sleep -Seconds 1
  Push-Location $Root
  $ok = $false; $why = ''; $step = ''
  try {
    $r = NpmInstall ("@anthropic-ai/claude-agent-sdk@{0}" -f $SdkVersion)
    L ("npm install exit={0} {1}" -f $r.code, (Tail $r.out))
    if ($r.code -ne 0 -or (SdkNow) -ne $SdkVersion) { $why = Tail $r.out; $step = 'npm' }
    else {
      $c = & node (Join-Path $Root 'scripts\sdk-contract.mjs') 2>&1 | Out-String
      $cc = $LASTEXITCODE
      L ("contract exit={0} {1}" -f $cc, (Tail $c))
      if ($cc -eq 0) { $ok = $true }
      else { $why = ((("$c" -split "`r?`n") | Where-Object { $_ -match '^\s*FAIL' } | Select-Object -First 3) -join ' | '); $step = 'contract' }
    }
    if (-not $ok) {
      L 'rolling back package.json / package-lock.json'
      Copy-Item (Join-Path $bak 'package.json') $Root -Force
      Copy-Item (Join-Path $bak 'package-lock.json') $Root -Force
      $r2 = NpmInstall ''
      L ("rollback npm exit={0}, sdk now {1}" -f $r2.code, (SdkNow))
    }
  } finally { Pop-Location }
  $out = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Root 'admin.ps1') -Action start-server 2>&1 | Out-String
  L ("start-server: {0}" -f $out.Trim())
  $n = 0
  for ($i = 0; $i -lt 60; $i++) { Start-Sleep -Seconds 3; $n = Owner; if ($n -ne 0) { break } }
  L ("after install: pid {0} -> {1}, sdk {2}" -f $serverPid, $n, (SdkNow))
  if ($ok) { Result 'done' '' } else { Result 'failed' $why $step }
}

try {
  if (-not $StartPid) { $StartPid = Owner }
  L ("started; server pid={0}" -f $StartPid)
  Start-Sleep -Seconds 60
  $deadline = (Get-Date).AddHours(12)
  $idle = 0
  $lastBusy = -2
  $installed = $false
  while ((Get-Date) -lt $deadline) {
    if (-not $SdkVersion -and (Waiting).Count) { $idle = 0; Start-Sleep -Seconds 15; continue }
    $o = Owner
    if ($o -eq 0) { $idle = 0; Start-Sleep -Seconds 20; continue }
    if ($o -ne $StartPid) {
      if ($SdkVersion) { L ("server restarted by someone else (pid {0} -> {1}); sdk {2} still to install" -f $StartPid, $o, $SdkVersion); $StartPid = $o; $idle = 0; Start-Sleep -Seconds 10; continue }
      L ("server already restarted by someone else (pid {0} -> {1}), nothing to do" -f $StartPid, $o); break
    }
    $b = Busy $o
    if ($b -ne $lastBusy) { L ("busy={0}" -f $b); $lastBusy = $b }
    if ($b -eq 0) { $idle++ } else { $idle = 0 }
    if ($idle -ge 3 -and $SdkVersion) { InstallSdk $o; $installed = $true; break }
    if ($idle -ge 3) {
      L ("idle, restart-server (pid before={0})" -f $o)
      $out = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Root 'admin.ps1') -Action restart-server 2>&1 | Out-String
      L ("admin exit={0} output={1}" -f $LASTEXITCODE, $out.Trim())
      $n = 0
      for ($i = 0; $i -lt 60; $i++) { Start-Sleep -Seconds 3; $n = Owner; if ($n -ne 0 -and $n -ne $o) { break } }
      $code = 0
      try { $code = (Invoke-RestMethod -TimeoutSec 5 -Uri 'http://127.0.0.1:8787/api/app/version').code } catch {}
      L ("after restart: pid {0} -> {1}, code={2}" -f $o, $n, $code)
      if ($n -ne 0 -and $n -ne $o) { break }
      $idle = 0
    }
    Start-Sleep -Seconds 10
  }
  if ((Get-Date) -ge $deadline) { L 'gave up: never idle within 12h' }
  if ($SdkVersion -and -not $installed) { Result 'failed' 'never idle within 12h' 'idle' }
} finally {
  L 'done'
  schtasks /delete /tn $task /f | Out-Null
}
