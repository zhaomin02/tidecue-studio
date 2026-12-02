param([switch] $UsePreparedRuntime)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$target = 'x86_64-pc-windows-msvc'
$targetDir = Join-Path $root 'src-tauri/target'
$previousTargetDir = $env:CARGO_TARGET_DIR
$encodedRustFlags = $env:CARGO_ENCODED_RUSTFLAGS
Push-Location -LiteralPath $root
try {
    if (!$UsePreparedRuntime) {
        & "$PSScriptRoot/prepare-python.ps1"
    }
    $python = Join-Path $root '.build/python'
    if (!(Test-Path -LiteralPath "$python/python.exe" -PathType Leaf)) {
        throw 'Run scripts/prepare-python.ps1 before building with -UsePreparedRuntime'
    }
    $rustFlags = @()
    if ($encodedRustFlags) {
        $rustFlags += $encodedRustFlags -split [char]31
    } elseif ($env:RUSTFLAGS) {
        $rustFlags += $env:RUSTFLAGS -split '\s+'
    }
    $rustFlags += "--remap-path-prefix=$root=/tidecue-studio"
    if ($env:USERPROFILE) {
        $rustFlags += "--remap-path-prefix=$env:USERPROFILE=/build-user"
    }
    $env:CARGO_ENCODED_RUSTFLAGS = $rustFlags -join [char]31
    $env:CARGO_TARGET_DIR = $targetDir
    npm run tauri -- build --no-bundle --ci --target $target -- --locked
    if ($LASTEXITCODE -ne 0) { throw 'Tauri build failed' }
    & "$python/python.exe" scripts/package_release.py --exe "$targetDir/$target/release/TideCueStudio.exe" --python $python --target $target
    if ($LASTEXITCODE -ne 0) { throw 'Windows release packaging failed' }
} finally {
    $env:CARGO_TARGET_DIR = $previousTargetDir
    $env:CARGO_ENCODED_RUSTFLAGS = $encodedRustFlags
    Pop-Location
}
