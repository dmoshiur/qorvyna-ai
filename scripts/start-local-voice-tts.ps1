$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$runtime = Join-Path $env:LOCALAPPDATA "QORVYNA\voice-runtime\.venv\Scripts\python.exe"
$script = Join-Path $repoRoot "scripts\local-voice-tts.py"
$port = 5081
$listener = Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue | Select-Object -First 1
if ($listener) { exit 0 }
if (-not (Test-Path -LiteralPath $runtime)) { throw "Local Piper runtime missing: $runtime" }
$logDir = Join-Path $env:LOCALAPPDATA "QORVYNA\logs"
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
Start-Process -FilePath $runtime -ArgumentList @($script) -WorkingDirectory $repoRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logDir "local-voice-tts.log") -RedirectStandardError (Join-Path $logDir "local-voice-tts-error.log") | Out-Null
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 500
  try { if ((Invoke-RestMethod -Uri "http://127.0.0.1:$port/health" -TimeoutSec 2).ok) { exit 0 } } catch { }
}
throw "Local Piper TTS did not start. See $logDir\local-voice-tts-error.log"
