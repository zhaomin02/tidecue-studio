$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot
$spec = Get-Content -LiteralPath "$PSScriptRoot/python-runtime.json" -Raw | ConvertFrom-Json
$work = Join-Path $root '.build'
New-Item -ItemType Directory -Path $work -Force | Out-Null
$archive = Join-Path $work "python-$($spec.version)-win-x64.tar.gz"
if (!(Test-Path -LiteralPath $archive)) {
    Invoke-WebRequest -Uri $spec.url -OutFile $archive
}
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $spec.sha256) {
    throw 'Python runtime hash does not match the pinned upstream digest'
}
$runtime = Join-Path $work 'python'
$python = Join-Path $runtime 'python.exe'
if (!(Test-Path -LiteralPath $python)) {
    tar.exe -xzf $archive -C $work
    if ($LASTEXITCODE -ne 0) { throw 'Python extraction failed' }
}
& $python -m pip --disable-pip-version-check install --no-deps -r "$root/requirements/core.lock.txt" -r "$root/requirements/desktop.txt"
if ($LASTEXITCODE -ne 0) { throw 'Installing locked Python dependencies failed' }
& $python -m pip --disable-pip-version-check check
if ($LASTEXITCODE -ne 0) { throw 'Locked Python dependency check failed' }
& $python -c "import sys, pygame, PIL, websocket; print(sys.version.split()[0])"
if ($LASTEXITCODE -ne 0) { throw 'Embedded Python import check failed' }
