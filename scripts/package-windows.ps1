$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
Set-Location -LiteralPath $root

function Invoke-Step {
    param([string]$Program, [string[]]$Arguments)
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program failed ($LASTEXITCODE)." }
}

$package = Get-Content -Raw -LiteralPath 'package.json' | ConvertFrom-Json
$configuration = Get-Content -Raw -LiteralPath 'src-tauri/tauri.conf.json' | ConvertFrom-Json
if ($configuration.version -ne $package.version -or $package.version -notmatch '^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$') { throw 'Package versions do not match.' }
$name = "TideCueStudio-v$($package.version)"
$target = 'x86_64-pc-windows-msvc'
$scratch = Join-Path $root ('.build/package-' + [guid]::NewGuid().ToString('N'))
$out = Join-Path $root "release/$name"
$portable = Join-Path $scratch 'portable'
$source = Join-Path $scratch 'source'
$notices = Join-Path $scratch 'notices'
New-Item -ItemType Directory -Force -Path $out,$portable,$source,$notices | Out-Null

Invoke-Step npm @('ci','--no-fund','--no-audit')
Invoke-Step npm @('run','icons')
Invoke-Step npm @('test')
Invoke-Step cargo @('test','--locked','--manifest-path','src-tauri/Cargo.toml')
Invoke-Step npm @('run','tauri','build','--','--ci','--target',$target,'--','--locked')

$releaseRoot = Join-Path $root "src-tauri/target/$target/release"
if ($env:CARGO_TARGET_DIR) { $releaseRoot = Join-Path $env:CARGO_TARGET_DIR "$target/release" }
$installer = Get-ChildItem -LiteralPath (Join-Path $releaseRoot 'bundle/nsis') -File -Filter '*setup.exe' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $installer) { throw 'NSIS installer not found.' }
$exe = Join-Path $releaseRoot 'TideCueStudio.exe'
if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Desktop binary not found.' }

$manifest = (& cargo metadata --locked --format-version 1 --filter-platform $target --manifest-path src-tauri/Cargo.toml) | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw 'Could not inventory Cargo dependencies.' }
$inventory = [Collections.Generic.List[string]]::new()
$inventory.Add('TideCue Studio - dependency inventory (includes build and target-specific entries)')
$inventory.Add('Cargo.lock and package-lock.json identify exact package sources. See accompanying notices.')
$inventory.Add('')
foreach ($dependency in ($manifest.packages | Sort-Object name,version)) {
    if (-not $dependency.source) { continue }
    $inventory.Add("Rust $($dependency.name) $($dependency.version): $($dependency.license)")
    $path = Split-Path -Parent $dependency.manifest_path
    $texts = @(Get-ChildItem -LiteralPath $path -File | Where-Object Name -Match '^(LICENSE|LICENCE|COPYING|NOTICE)([._-]|$)')
    if ($dependency.license_file) { $texts += Get-Item -LiteralPath (Join-Path $path $dependency.license_file) }
    if ($texts.Count) {
        $folder = Join-Path $notices ("rust-$($dependency.name)-$($dependency.version)")
        New-Item -ItemType Directory -Path $folder -Force | Out-Null
        foreach ($text in $texts) { Copy-Item -LiteralPath $text.FullName -Destination $folder -Force }
    }
}
$npmEntries = (& node -p 'JSON.stringify(Object.entries(require("./package-lock.json").packages).filter(([name]) => name.startsWith("node_modules/")).map(([name, pkg]) => ({ name, version: pkg.version, license: pkg.license || "not declared" })))') | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw 'Could not inventory npm dependencies.' }
foreach ($dependency in ($npmEntries | Sort-Object name)) {
    $inventory.Add("npm $($dependency.name) $($dependency.version): $($dependency.license)")
    $path = Join-Path $root $dependency.name
    if (-not (Test-Path -LiteralPath $path -PathType Container)) { continue }
    $texts = @(Get-ChildItem -LiteralPath $path -File | Where-Object Name -Match '^(LICENSE|LICENCE|COPYING|NOTICE)([._-]|$)')
    if ($texts.Count) {
        $folder = Join-Path $notices ('npm-' + ($dependency.name -replace '[^\w.-]', '_'))
        New-Item -ItemType Directory -Path $folder -Force | Out-Null
        foreach ($text in $texts) { Copy-Item -LiteralPath $text.FullName -Destination $folder -Force }
    }
}
$nsisRoot = Join-Path $env:LOCALAPPDATA 'tauri'
$nsis = Get-ChildItem -LiteralPath $nsisRoot -Directory -Filter 'NSIS-*' -ErrorAction SilentlyContinue | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'COPYING') } | Select-Object -First 1
if ($nsis) { Copy-Item -LiteralPath (Join-Path $nsis.FullName 'COPYING') -Destination (Join-Path $notices 'NSIS-COPYING.txt'); $inventory.Add("Installer tooling: $($nsis.Name) (see NSIS-COPYING.txt)") }
Copy-Item -LiteralPath 'src-tauri/windows/TAURI-LICENSE-MIT.txt' -Destination $notices
$inventory.Add('Installer template: Tauri CLI 2.13.0, licensed under MIT (see TAURI-LICENSE-MIT.txt)')
$inventory | Set-Content -LiteralPath (Join-Path $out 'THIRD-PARTY-LICENSES.txt') -Encoding utf8

Copy-Item -LiteralPath $exe,'LICENSE','docs/windows-package.txt',(Join-Path $out 'THIRD-PARTY-LICENSES.txt') -Destination $portable
Copy-Item -LiteralPath $notices -Destination (Join-Path $portable 'licenses') -Recurse
Copy-Item -LiteralPath $installer.FullName -Destination (Join-Path $out "$name-win-x64-setup.exe") -Force

$sourceFiles = @(
    '.github/workflows/windows-preview.yml', '.gitignore', 'AGENTS.md', 'LICENSE', 'README.md',
    'branding/moon-tide.svg', 'docs/release-gates.md', 'docs/windows-package.txt',
    'scripts/package-windows.ps1', 'tests/logic.test.mjs',
    'index.html', 'stage.html', 'package.json', 'package-lock.json', 'tsconfig.json', 'vite.config.ts',
    'src/App.tsx', 'src/avatar-view.tsx', 'src/avatar-worker.ts', 'src/logic.ts', 'src/main.tsx', 'src/models.tsx', 'src/output.css', 'src/output.tsx',
    'src/panels.tsx', 'src/scene.css', 'src/scene.tsx', 'src/styles.css', 'src/types.ts',
    'src-tauri/Cargo.toml', 'src-tauri/Cargo.lock', 'src-tauri/build.rs', 'src-tauri/tauri.conf.json',
    'src-tauri/capabilities/desktop.json', 'src-tauri/src/audio.rs', 'src-tauri/src/avatar.rs', 'src-tauri/src/main.rs',
    'src-tauri/src/network.rs', 'src-tauri/src/profiles.rs', 'src-tauri/src/providers.rs',
    'src-tauri/src/settings.rs', 'src-tauri/src/stage.rs', 'src-tauri/src/startup.html', 'src-tauri/src/startup.rs', 'src-tauri/src/studio.rs',
    'src-tauri/windows/installer.nsi', 'src-tauri/windows/TAURI-LICENSE-MIT.txt'
)
foreach ($relative in $sourceFiles) {
    $sourceFile = Join-Path $root $relative
    if (-not (Test-Path -LiteralPath $sourceFile -PathType Leaf)) { throw "Source file not found: $relative" }
    $destination = Join-Path $source $relative
    New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
    Copy-Item -LiteralPath $sourceFile -Destination $destination
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
foreach ($pair in @(@($portable,"$name-win-x64.zip"),@($source,"$name-source.zip"),@($notices,"$name-licenses.zip"))) {
    $archive = Join-Path $scratch $pair[1]
    [IO.Compression.ZipFile]::CreateFromDirectory($pair[0], $archive, [IO.Compression.CompressionLevel]::Optimal, $false)
    Copy-Item -LiteralPath $archive -Destination (Join-Path $out $pair[1]) -Force
}
$files = @("$name-win-x64.zip","$name-win-x64-setup.exe","$name-source.zip","$name-licenses.zip",'THIRD-PARTY-LICENSES.txt')
$files | ForEach-Object { '{0}  {1}' -f (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $out $_)).Hash.ToLowerInvariant(), $_ } |
    Set-Content -LiteralPath (Join-Path $out 'SHA256SUMS.txt') -Encoding ascii
Write-Output "Finished preview artifacts: $out"
