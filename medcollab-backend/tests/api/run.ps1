# Runs API suites, each against its own fresh local backend (in-memory
# MongoDB, OTP bypass). Never touches production.
#   powershell -File tests/api/run.ps1                       # all suites
#   powershell -File tests/api/run.ps1 -Suites privacy-views
param([string[]]$Suites = @(), [string]$Node = 'node', [int]$Port = 5001)
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
# `-File` passes "a,b" as one string.
$Suites = @($Suites | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
if ($Suites.Count -eq 0) {
  $Suites = Get-ChildItem $here -Filter *.test.mjs | ForEach-Object { $_.Name -replace '\.test\.mjs$', '' }
}
$env:VOCLE_PORT = "$Port"
$env:VOCLE_API = "http://127.0.0.1:$Port"
# calls.test.mjs waits for "no answer": ring 3 s instead of 45 s locally.
if (-not $env:CALL_RING_MS) { $env:CALL_RING_MS = '3000' }
# ...and a 1 s (not 20 s) reconnect grace before a dropped call is ended.
if (-not $env:CALL_DISCONNECT_GRACE_MS) { $env:CALL_DISCONNECT_GRACE_MS = '1000' }
$failed = 0
foreach ($s in $Suites) {
  $log = Join-Path ([IO.Path]::GetTempPath()) "vocle-api-$s.log"
  $proc = Start-Process -FilePath $Node -ArgumentList (Join-Path $here 'dev-backend.js') -PassThru -WindowStyle Hidden -RedirectStandardOutput $log -RedirectStandardError "$log.err"
  $t = 0
  while ($t -lt 90) { try { Invoke-WebRequest "http://127.0.0.1:$Port/health" -UseBasicParsing -TimeoutSec 2 | Out-Null; break } catch { Start-Sleep 2; $t += 2 } }
  "== $s"
  # The backend's (local, in-memory) database, for suites that change data
  # from outside the API process (live-user-state: VOCLE-811 shape).
  $m = Select-String -Path $log -Pattern '\[e2e\] mongo (\S+)' -ErrorAction SilentlyContinue | Select-Object -First 1
  $env:VOCLE_MONGO_URI = if ($m) { $m.Matches[0].Groups[1].Value } else { '' }
  & $Node (Join-Path $here "$s.test.mjs")
  if ($LASTEXITCODE -ne 0) { $failed++ }
  Stop-Process -Id $proc.Id -Force
  Start-Sleep 1
  Remove-Item $log, "$log.err" -ErrorAction SilentlyContinue
}
if ($failed) { "FAILED suites: $failed"; exit 1 } else { "ALL SUITES PASSED" }
