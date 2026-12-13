$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ace = Join-Path $repo ".local\acestep"
$uv = Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Packages\astral-sh.uv_Microsoft.Winget.Source_8wekyb3d8bbwe\uv.exe"
if (-not (Test-Path $uv)) { $uv = (Get-Command uv -ErrorAction Stop).Source }

if (-not (Test-Path (Join-Path $ace "pyproject.toml"))) {
  New-Item -ItemType Directory -Force -Path (Split-Path $ace) | Out-Null
  git clone --depth 1 https://github.com/ACE-Music/ACE-Step-1.5.git $ace
  if ($LASTEXITCODE -ne 0) { throw "Could not download ACE-Step." }
}

# This PC uses CPU inference. The upstream Windows lock selects CUDA PyTorch
# plus optional Triton/FlashAttention wheels even when no CUDA GPU is present.
# Keep this CPU-only profile inside the ignored local ACE-Step clone.
$aceTomlPath = Join-Path $ace "pyproject.toml"
$aceToml = Get-Content -LiteralPath $aceTomlPath -Raw
$aceToml = $aceToml.Replace('"torch==2.7.1+cu128; sys_platform == ''win32''"', '"torch==2.7.1+cpu; sys_platform == ''win32''"')
$aceToml = $aceToml.Replace('"torchvision==0.22.1+cu128; sys_platform == ''win32''"', '"torchvision==0.22.1+cpu; sys_platform == ''win32''"')
$aceToml = $aceToml.Replace('"torchaudio==2.7.1+cu128; sys_platform == ''win32''"', '"torchaudio==2.7.1+cpu; sys_platform == ''win32''"')
$aceToml = $aceToml -replace '(?m)^\s*"torchao[^\r\n]*\r?\n', ""
if (-not $aceToml.Contains('name = "pytorch-cpu"')) {
  $cpuIndexBlock = @'
[[tool.uv.index]]
name = "pytorch-cpu"
url = "https://download.pytorch.org/whl/cpu"
explicit = true

[[tool.uv.index]]
name = "pytorch-cu128"
'@
  $aceToml = $aceToml -replace '(?m)^\[\[tool\.uv\.index\]\]\r?\nname = "pytorch-cu128"', ($cpuIndexBlock.TrimEnd())
}
$oldSource = '{ index = "pytorch-cu128", marker = "sys_platform == ''win32'' or (sys_platform == ''linux'' and platform_machine == ''x86_64'')" }'
$newSource = '{ index = "pytorch-cpu", marker = "sys_platform == ''win32''" },' + "`r`n    " + '{ index = "pytorch-cu128", marker = "sys_platform == ''linux'' and platform_machine == ''x86_64''" }'
$aceToml = $aceToml.Replace($oldSource, $newSource)
[IO.File]::WriteAllText($aceTomlPath, $aceToml, (New-Object System.Text.UTF8Encoding($false)))

$nanoTomlPath = Join-Path $ace "acestep\third_parts\nano-vllm\pyproject.toml"
$nanoToml = Get-Content -LiteralPath $nanoTomlPath -Raw
$nanoToml = $nanoToml -replace '(?m)^\s*"(?:triton-windows|triton|flash-attn)\b[^\r\n]*\r?\n', ""
[IO.File]::WriteAllText($nanoTomlPath, $nanoToml, (New-Object System.Text.UTF8Encoding($false)))

# The API uses DiT-only mode on this CPU PC. Do not download the optional
# 1.7B language model when ACE-Step snapshots its unified model repository.
$downloadHelperPath = Join-Path $ace "acestep\api\model_download.py"
$downloadHelper = [IO.File]::ReadAllText($downloadHelperPath)
if (-not $downloadHelper.Contains('ignore_patterns=["acestep-5Hz-lm-1.7B/**"]')) {
  $downloadHelper = [regex]::Replace(
    $downloadHelper,
    '(?m)^(\s*)local_dir_use_symlinks=False,\r?$',
    ('$1local_dir_use_symlinks=False,' + "`r`n" + '$1ignore_patterns=["acestep-5Hz-lm-1.7B/**"],'),
    1
  )
  [IO.File]::WriteAllText($downloadHelperPath, $downloadHelper, (New-Object System.Text.UTF8Encoding($false)))
}
$mainDownloaderPath = Join-Path $ace "acestep\model_downloader.py"
$mainDownloader = [IO.File]::ReadAllText($mainDownloaderPath)
if (-not $mainDownloader.Contains('ignore_patterns=["acestep-5Hz-lm-1.7B/**"]')) {
  $mainDownloader = $mainDownloader.Replace(
    '        local_dir_use_symlinks="auto",',
    '        local_dir_use_symlinks="auto",' + "`r`n" + '        ignore_patterns=["acestep-5Hz-lm-1.7B/**"],'
  )
  [IO.File]::WriteAllText($mainDownloaderPath, $mainDownloader, (New-Object System.Text.UTF8Encoding($false)))
}

$env:UV_PYTHON = "3.11"
& $uv python install 3.11
if ($LASTEXITCODE -ne 0) { throw "Could not install the supported Python runtime." }
& $uv sync --project $ace --python 3.11
if ($LASTEXITCODE -ne 0) { throw "ACE-Step dependencies could not be installed." }
# ACE-Step weights are stored on Hugging Face Xet. Use its native transfer
# client instead of the much slower legacy HTTP fallback on this PC.
$acePython = Join-Path $ace ".venv\Scripts\python.exe"
& $uv pip install --python $acePython hf_xet
if ($LASTEXITCODE -ne 0) { throw "Hugging Face Xet transfer support could not be installed." }
Write-Host "ACE-Step dependencies are ready. Run scripts/start-local-music.ps1 to start the local API and download its music models on first launch."
