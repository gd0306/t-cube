[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$InstallDirectory,
    [ValidateSet('community', 'official')][string]$Channel = 'community',
    [scriptblock]$CheckPayload
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$source = Split-Path $PSScriptRoot -Parent
$destination = [IO.Path]::GetFullPath($InstallDirectory)
if (Test-Path $destination) { throw 'Installer verification requires a new isolated destination.' }
$isOfficial = $Channel -eq 'official'
$exeName = if ($isOfficial) { 'T-Cube.exe' } else { 'T-Cube-Community.exe' }
$prefix = if ($isOfficial) { 'T-Cube' } else { 'T-Cube-Community' }
$releaseSubdir = if ($isOfficial) { 'release/official' } else { 'release/community' }
$version = (Get-Content (Join-Path $source 'package.json') -Raw | ConvertFrom-Json).version
$installer = Join-Path $source "$releaseSubdir/$prefix-$version-windows-x64-setup.exe"
if (-not (Test-Path $installer)) { throw "Missing installer: $installer" }
$upgradeDestination = "$destination Upgrade Check"
if (Test-Path $upgradeDestination) { throw 'Use a fresh upgrade destination.' }
$process = Start-Process -FilePath $installer -ArgumentList @('/S', "/D=$destination") -Wait -PassThru
if ($process.ExitCode -ne 0) { throw "Installer failed: $($process.ExitCode)" }
$executable = Join-Path $destination $exeName
if (-not (Test-Path $executable)) { throw "Installed $exeName executable is missing." }
if (-not (Test-Path (Join-Path $destination 'resources/app/dist/main.cjs'))) { throw 'Bundled application is missing.' }
$buildMetaPath = Join-Path $destination 'resources/app/dist/build-meta.json'
if (-not (Test-Path $buildMetaPath)) { throw 'Bundled build-meta.json channel stamp is missing.' }
$buildMeta = Get-Content $buildMetaPath -Raw | ConvertFrom-Json
if ($buildMeta.distribution -ne $Channel) { throw "Bundled channel mismatch: expected '$Channel', got '$($buildMeta.distribution)'." }
if ($isOfficial) {
    if ($buildMeta.sourcemap -ne $false) { throw 'Official bundle must not include sourcemaps.' }
    foreach ($req in @('collectibles', 'mascots')) {
        if (-not ($buildMeta.features -contains $req)) { throw "Official bundle missing required feature '$req'." }
    }
}
if ($null -eq $buildMeta.fileDigests) { throw 'Bundled build-meta.json is missing fileDigests.' }
foreach ($prop in $buildMeta.fileDigests.PSObject.Properties) {
    $artifactPath = Join-Path (Join-Path $destination 'resources/app/dist') $prop.Name
    if (-not (Test-Path $artifactPath)) { throw "Bundled artifact listed in fileDigests is missing: $($prop.Name)" }
    $actualHash = (Get-FileHash $artifactPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualHash -ne $prop.Value) { throw "Bundled artifact digest mismatch for $($prop.Name): expected $($prop.Value), got $actualHash" }
}
if (-not (Test-Path (Join-Path $destination 'resources/app/node_modules/koffi'))) { throw 'Native dependency is missing.' }
if ($CheckPayload) { & $CheckPayload $destination }
Push-Location $source
try {
    $env:TCUBE_SMOKE_EXECUTABLE = $executable
    & node.exe --import tsx --test --test-name-pattern 'installed Windows display worker' tests/display-input-native.test.ts
    if ($LASTEXITCODE -ne 0) { throw 'Installed native display worker verification failed.' }
    & npm.cmd run smoke
    if ($LASTEXITCODE -ne 0) { throw 'Installed runtime smoke checks failed.' }
    # Verify Node.js direct NSIS silent upgrade spawn (verbatim /D= with spaces, zero cmd/PowerShell wrappers)
    $upgradeExe = Join-Path $upgradeDestination $exeName
    $env:TCUBE_VERIFY_INSTALLER = $installer
    $env:TCUBE_VERIFY_TARGET_EXE = $upgradeExe
    & node.exe --import tsx scripts/verify-direct-upgrade.ts
    if ($LASTEXITCODE -ne 0) { throw 'Direct NSIS silent upgrade verification failed.' }
    if (-not (Test-Path $upgradeExe)) { throw 'T-Cube executable missing in spaced /D= destination after silent upgrade.' }
    if ($CheckPayload) { & $CheckPayload $upgradeDestination }
    $checksum = (Get-FileHash $installer -Algorithm SHA256).Hash.ToLowerInvariant()
    "$checksum  $([IO.Path]::GetFileName($installer))" | Set-Content -Encoding ascii "$installer.sha256"
} finally {
    Remove-Item Env:TCUBE_SMOKE_EXECUTABLE -ErrorAction SilentlyContinue
    Remove-Item Env:TCUBE_VERIFY_INSTALLER -ErrorAction SilentlyContinue
    Remove-Item Env:TCUBE_VERIFY_TARGET_EXE -ErrorAction SilentlyContinue
    Pop-Location
}
