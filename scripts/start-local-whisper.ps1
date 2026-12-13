$ErrorActionPreference = "Stop"

$baseUrl = "http://127.0.0.1:8081"
$root = Join-Path $env:LOCALAPPDATA "QORVYNA\whisper"
$binDirectory = Join-Path $root "bin\Release"
$serverPath = Join-Path $binDirectory "whisper-server.exe"
$modelDirectory = Join-Path $root "models"
$modelPath = Join-Path $modelDirectory "ggml-base-q5_1.bin"
$logDirectory = Join-Path $env:LOCALAPPDATA "QORVYNA\logs"
$logPath = Join-Path $logDirectory "whisper-startup.log"
$serverLogPath = Join-Path $logDirectory "whisper-server.log"
$zipPath = Join-Path $root "bin\whisper-bin-x64.zip"
$serverPidPath = Join-Path $root "whisper-server.pid"

New-Item -ItemType Directory -Path $modelDirectory -Force | Out-Null
New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
function Write-WhisperLog([string]$message) {
  "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $message" | Add-Content -LiteralPath $logPath -Encoding utf8
}

try {
  if (-not (Get-Command ffmpeg.exe -ErrorAction SilentlyContinue)) {
    throw "ffmpeg is required to transcribe browser audio formats. Install ffmpeg and restart QORVYNA."
  }
  if (-not (Test-Path -LiteralPath $serverPath)) {
    if (-not (Test-Path -LiteralPath $zipPath)) { throw "The official whisper.cpp Windows runtime is missing." }
    Expand-Archive -LiteralPath $zipPath -DestinationPath (Join-Path $root "bin") -Force
  }
  if (-not (Test-Path -LiteralPath $modelPath)) {
    $modelUrl = "https://huggingface.co/ggerganov/whisper.cpp/resolve/c521a4b02f422512d734391fdf08bb08c0862f68/ggml-base-q5_1.bin"
    $curl = (Get-Command curl.exe -ErrorAction Stop).Source
    Write-WhisperLog "Downloading multilingual Whisper base-q5_1 model; this is a one-time ~60 MB download."
    & $curl --location --fail --retry 4 --retry-delay 2 --continue-at - --output $modelPath $modelUrl >> $logPath 2>&1
    if ($LASTEXITCODE -ne 0 -or (Get-Item -LiteralPath $modelPath).Length -lt 50MB) {
      throw "Whisper model download failed or is incomplete. It can resume on the next start."
    }
  }

  try {
    $health = Invoke-WebRequest -Uri $baseUrl -UseBasicParsing -TimeoutSec 2
    if ([int]$health.StatusCode -lt 500) { Write-WhisperLog "Local Whisper is already ready at $baseUrl."; exit 0 }
  } catch { }

  if (Test-Path -LiteralPath $serverPidPath) {
    $oldPid = 0
    [void][int]::TryParse((Get-Content -LiteralPath $serverPidPath -Raw), [ref]$oldPid)
    if ($oldPid -gt 0 -and (Get-Process -Id $oldPid -ErrorAction SilentlyContinue)) {
      Stop-Process -Id $oldPid -Force -ErrorAction SilentlyContinue
    }
    Remove-Item -LiteralPath $serverPidPath -Force -ErrorAction SilentlyContinue
  }

  $arguments = @("--host", "127.0.0.1", "--port", "8081", "--threads", "6", "--model", $modelPath, "--convert", "--no-gpu")
$process = Start-Process -FilePath $serverPath -ArgumentList $arguments -WorkingDirectory $binDirectory `
    -WindowStyle Hidden -RedirectStandardOutput $serverLogPath -RedirectStandardError (Join-Path $logDirectory "whisper-server-error.log") -PassThru
  Set-Content -LiteralPath $serverPidPath -Value $process.Id -Encoding ascii

  for ($attempt = 0; $attempt -lt 120; $attempt += 1) {
    try {
      $health = Invoke-WebRequest -Uri $baseUrl -UseBasicParsing -TimeoutSec 2
      if ([int]$health.StatusCode -lt 500) {
        Write-WhisperLog "Local Whisper is ready at $baseUrl (PID $($process.Id))."
        exit 0
      }
    } catch { }
    if ($process.HasExited) { throw "whisper-server.exe exited. See $serverLogPath." }
    Start-Sleep -Seconds 1
  }
  throw "Whisper server did not become healthy. See $serverLogPath."
} catch {
  Write-WhisperLog "Whisper startup failed: $($_.Exception.Message)"
  exit 1
}
