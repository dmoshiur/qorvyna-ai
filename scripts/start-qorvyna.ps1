$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$port = 3003
$distDirectory = ".next-qorvyna-release-20261220-r24"
$distPath = Join-Path $repoRoot $distDirectory
$env:QORVYNA_BUILD_DIST_DIR = $distDirectory
$baseUrl = "http://127.0.0.1:$port"
$logDirectory = Join-Path $env:LOCALAPPDATA "QORVYNA\logs"
$logPath = Join-Path $logDirectory "startup.log"

New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
function Write-StartupLog([string]$message) {
  "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $message" | Add-Content -LiteralPath $logPath -Encoding utf8
}
function Ensure-LocalVoiceTts {
  try {
    $health = Invoke-RestMethod -Uri "http://127.0.0.1:5081/health" -TimeoutSec 2
    if ($health.ok) { return }
  } catch { }
  $voiceTtsScript = Join-Path $PSScriptRoot "start-local-voice-tts.ps1"
  if (Test-Path -LiteralPath $voiceTtsScript) {
    $powershell = (Get-Command powershell.exe -ErrorAction Stop).Source
    Start-Process -FilePath $powershell `
      -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $voiceTtsScript) `
      -WorkingDirectory $repoRoot -WindowStyle Hidden `
      -RedirectStandardOutput (Join-Path $logDirectory "local-voice-tts-startup.log") `
      -RedirectStandardError (Join-Path $logDirectory "local-voice-tts-startup-error.log") | Out-Null
    Write-StartupLog "Starting local Piper Bengali/English TTS on 127.0.0.1:5081."
  }
}

try {
  if (-not (Test-Path -LiteralPath (Join-Path $distPath "BUILD_ID"))) {
    throw "Production release missing at $distPath. Build a validated release before starting QORVYNA."
  }

  Ensure-LocalVoiceTts

  $listener = Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($listener) {
    try {
      $health = Invoke-WebRequest -Uri "$baseUrl/api/ping" -UseBasicParsing -TimeoutSec 4
      if ([int]$health.StatusCode -eq 200) {
        Write-StartupLog "QORVYNA is already responding on port $port; no duplicate server started."
        exit 0
      }
    } catch { }
    throw "Port $port is occupied by another process; QORVYNA was not started."
  }

  $node = (Get-Command node.exe -ErrorAction Stop).Source
  $nextBootstrap = Join-Path $PSScriptRoot "start-next-with-env.cjs"
  if (-not (Test-Path -LiteralPath $nextBootstrap)) { throw "Next.js environment bootstrap not found at $nextBootstrap." }

  # Give published local projects a stable loopback port. Docker may reassign
  # an ephemeral host port when the engine restarts; the relay looks up the
  # running container's current port on demand while the public URL stays the same.
  $siteProxy = Join-Path $repoRoot "scripts\local-site-port-proxy.cjs"
  if (Test-Path -LiteralPath $siteProxy) {
    $proxyListener = Get-NetTCPConnection -State Listen -LocalPort 62747 -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $proxyListener) {
      $proxyStdout = Join-Path $logDirectory "local-site-proxy-output.log"
      $proxyStderr = Join-Path $logDirectory "local-site-proxy-error.log"
      Start-Process -FilePath $node `
        -ArgumentList @($siteProxy) `
        -WorkingDirectory $repoRoot -WindowStyle Hidden `
        -RedirectStandardOutput $proxyStdout -RedirectStandardError $proxyStderr | Out-Null
      Write-StartupLog "Starting the stable published-project port relay on 127.0.0.1:62747."
      Start-Sleep -Milliseconds 500
    }
  }

  $musicScript = Join-Path $repoRoot "scripts\start-local-music.ps1"
  if (Test-Path -LiteralPath $musicScript) {
    $musicListener = Get-NetTCPConnection -State Listen -LocalPort 8001 -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $musicListener) {
      $powershell = (Get-Command powershell.exe -ErrorAction Stop).Source
      Start-Process -FilePath $powershell `
        -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $musicScript) `
        -WorkingDirectory $repoRoot -WindowStyle Hidden | Out-Null
      Write-StartupLog "Starting the local ACE-Step music service on 127.0.0.1:8001."
    } else {
      Write-StartupLog "Local ACE-Step service is already listening on port 8001."
    }
  }

  $whisperScript = Join-Path $PSScriptRoot "start-local-whisper.ps1"
  if (Test-Path -LiteralPath $whisperScript) {
    $whisperPort = Get-NetTCPConnection -State Listen -LocalPort 8081 -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $whisperPort) {
      $powershell = (Get-Command powershell.exe -ErrorAction Stop).Source
      Start-Process -FilePath $powershell `
        -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $whisperScript) `
        -WorkingDirectory $repoRoot -WindowStyle Hidden | Out-Null
      Write-StartupLog "Starting the local Whisper speech service."
    } else {
      Write-StartupLog "Local Whisper service is already listening on port 8081."
    }
  }

  Write-StartupLog "Starting QORVYNA production server on 127.0.0.1:$port."
  $stdoutPath = Join-Path $logDirectory "server-output.log"
  $stderrPath = Join-Path $logDirectory "server-error.log"
  $serverProcess = Start-Process -FilePath $node `
    -ArgumentList @($nextBootstrap, "start", "--hostname", "127.0.0.1", "--port", "$port") `
    -WorkingDirectory $repoRoot -WindowStyle Hidden `
    -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath `
    -PassThru -Wait
  $serverExit = $serverProcess.ExitCode
  Write-StartupLog "QORVYNA server exited with code $serverExit."
  exit $serverExit
} catch {
  Write-StartupLog "Startup failed: $($_.Exception.Message)"
  exit 1
}
