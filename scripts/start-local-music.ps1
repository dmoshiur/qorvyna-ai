$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ace = Join-Path $repo ".local\acestep"
$localEnv = Join-Path $repo ".env.local"
$env:UV_PROJECT_ENVIRONMENT = Join-Path $ace ".venv-torch210"

if (-not (Test-Path (Join-Path $ace "pyproject.toml"))) {
  throw "ACE-Step is not installed. Run scripts/setup-local-music.ps1 first."
}
if (-not (Test-Path $localEnv)) { New-Item -ItemType File -Path $localEnv | Out-Null }

$lines = Get-Content -LiteralPath $localEnv
$keyLine = $lines | Where-Object { $_ -match '^ACESTEP_API_KEY=' } | Select-Object -First 1
if (-not $keyLine) {
  $random = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $bytes = New-Object byte[] 32
  $random.GetBytes($bytes)
  $key = [BitConverter]::ToString($bytes).Replace("-", "").ToLowerInvariant()
  Add-Content -LiteralPath $localEnv -Value "ACESTEP_API_KEY=$key"
  $keyLine = "ACESTEP_API_KEY=$key"
  $random.Dispose()
}
$env:ACESTEP_API_KEY = $keyLine.Substring("ACESTEP_API_KEY=".Length).Trim().Trim('"').Trim("'")
$env:ACESTEP_API_URL = "http://127.0.0.1:8001"
$env:ACESTEP_API_HOST = "127.0.0.1"
$env:ACESTEP_API_PORT = "8001"
$env:ACESTEP_API_WORKERS = "1"
$env:ACESTEP_DEVICE = "cpu"
$env:ACESTEP_INIT_LLM = "false"
$env:ACESTEP_NO_INIT = "false"
$env:ACESTEP_CONFIG_PATH = "acestep-v15-turbo"
$env:ACESTEP_CHECKPOINTS_DIR = Join-Path $env:LOCALAPPDATA "Qorvyna\acestep-models"
# Let the first-time Xet model download use the PC's available network capacity.
$env:HF_XET_HIGH_PERFORMANCE = "1"
$env:OMP_NUM_THREADS = "6"
$env:MKL_NUM_THREADS = "6"
$env:UV_PYTHON = "3.11"

$uv = Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Packages\astral-sh.uv_Microsoft.Winget.Source_8wekyb3d8bbwe\uv.exe"
if (-not (Test-Path $uv)) { $uv = (Get-Command uv -ErrorAction Stop).Source }
& $uv run --project $ace --python 3.11 acestep-api
exit $LASTEXITCODE
