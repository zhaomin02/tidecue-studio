[CmdletBinding()]
param(
    [Parameter(Mandatory)] [ValidateSet('10', '11')] [string] $Windows,
    [Parameter(Mandatory)] [string] $Zip
)

$ErrorActionPreference = 'Stop'
$system = Get-CimInstance -ClassName Win32_OperatingSystem
$processor = Get-CimInstance -ClassName Win32_Processor | Select-Object -First 1
$version = [version] $system.Version
$expectedBuild = if ($Windows -eq '10') { $version.Build -eq 19045 } else { $version.Build -ge 22000 }
if ($system.ProductType -ne 1 -or ![Environment]::Is64BitOperatingSystem -or $processor.Architecture -ne 9 -or $version.Major -ne 10 -or !$expectedBuild) {
    $target = if ($Windows -eq '10') { 'Windows 10 22H2 x64 (build 19045)' } else { 'Windows 11 x64' }
    throw "Expected $target client; found $($system.Caption) ($version)."
}

$archive = Get-Item -LiteralPath $Zip
if ($archive.PSIsContainer -or $archive.Extension -ne '.zip') {
    throw 'Select the portable ZIP. Use its original release filename.'
}
$manifest = Join-Path $archive.DirectoryName 'SHA256SUMS.txt'
$pattern = '^(?<hash>[0-9a-f]{64})\s+' + [regex]::Escape($archive.Name) + '$'
$entries = @(Select-String -LiteralPath $manifest -Pattern $pattern -Encoding ASCII)
if ($entries.Count -ne 1) {
    throw "Expected exactly one checksum for $($archive.Name) in SHA256SUMS.txt."
}
$hash = (Get-FileHash -LiteralPath $archive.FullName -Algorithm SHA256).Hash
if ($hash -ne $entries[0].Matches[0].Groups['hash'].Value) {
    throw "SHA-256 mismatch for $($archive.Name)."
}

$unicodePrefix = -join [char[]](0x6F6E, 0x6C50, 0x9A8C, 0x6536)
$destination = Join-Path ([IO.Path]::GetTempPath()) "$unicodePrefix $([guid]::NewGuid().ToString('N'))"
Expand-Archive -LiteralPath $archive.FullName -DestinationPath $destination
$portable = Join-Path $destination $archive.BaseName
foreach ($required in 'TideCueStudio.exe', 'resources\python\python.exe', 'resources\python\vcruntime140.dll', 'resources\python\vcruntime140_1.dll') {
    if (!(Test-Path -LiteralPath (Join-Path $portable $required) -PathType Leaf)) {
        throw "Portable package is missing $required."
    }
}

$revision = (Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -Name UBR).UBR
[pscustomobject]@{
    Windows   = "Windows $Windows x64"
    Build     = "$version.$revision"
    ZipSha256 = $hash
    OpenNext  = Join-Path $portable 'TideCueStudio.exe'
    Result    = 'Ready for interactive checks; not a desktop test pass.'
}
