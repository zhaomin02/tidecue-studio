param([switch] $UsePreparedRuntime)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$encodedRustFlags = $env:CARGO_ENCODED_RUSTFLAGS
Push-Location -LiteralPath $root
try {
    if (!$UsePreparedRuntime) {
        & "$PSScriptRoot/prepare-python.ps1"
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
    npm run tauri -- build --no-bundle --ci -- --locked
    if ($LASTEXITCODE -ne 0) { throw 'Tauri build failed' }
    $python = Join-Path $root '.build/python'
    & "$python/python.exe" scripts/package_release.py --exe src-tauri/target/release/tidecue-studio.exe --python $python
    if ($LASTEXITCODE -ne 0) { throw 'Portable packaging failed' }
} finally {
    $env:CARGO_ENCODED_RUSTFLAGS = $encodedRustFlags
    Pop-Location
}
